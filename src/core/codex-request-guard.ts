import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import * as zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentRpc } from './rpc';
import { guardHeaders, guardRequest, guardNetworkEnvironment, guardProbe } from './codex-guard-transport';
import { GuardNetworkError } from './codex-guard-trust';
import type { GuardNetworkProblem } from '../shared/guard-network';

/** Ordinary HTTP bodies must be strictly below this size. */
export const codexRequestBudget = 1_000_000;
export const codexCompactionThreshold = 800_000;
export const codexGuardCompactionRequired = 'workbench_request_guard_compaction_required';
const readLimit = 64 * 1024 * 1024;
const proxyConnectRetries = 10, proxyConnectRetryDelayMs = 10_000;
const retryableProxyConnectCodes = new Set(['PROXY_403', 'PROXY_REJECTED', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
const compress = promisify(zlib.zstdCompress);
type Encoded = { bytes: Buffer; encoding?: string };
class GuardSizeError extends Error {
  constructor(message: string, readonly canCompact: boolean) { super(message); }
}
export interface GuardRoute { port: number; secret: string }
export interface GuardOptions {
  upstream: string; compression: boolean; env?: NodeJS.ProcessEnv; budget?: number; certificateFile?: () => string;
  proxyRetryDelayMs?: number; route?: GuardRoute; requireCompactionAtThreshold?: (threadId: string) => boolean;
}
export interface GuardStats { forwarded: number; rejected: number; maxUploadBytes: number; }
export interface GuardNetworkRetry { threadId: string; attempt: number; retryLimit: number; problem: GuardNetworkProblem; }
export type GuardUploadCheck = (threadId: string, decodedBody: Buffer | undefined) => Promise<void> | 'compaction-required' | undefined;

async function readBody(source: AsyncIterable<Uint8Array>, limit: number) {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of source) { bytes += chunk.length; if (bytes > limit) throw new Error('请求内容过大，原推理请求未上传'); chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks, bytes);
}
async function decoded(body: Buffer, encoding?: string) {
  try {
    if (!encoding || encoding === 'identity') return body;
    const decompress = ({ zstd: zlib.zstdDecompress, gzip: zlib.gunzip, deflate: zlib.inflate, br: zlib.brotliDecompress } as Record<string, any>)[encoding];
    if (!decompress) throw Error();
    return await new Promise<Buffer>((resolve, reject) => decompress(body, { maxOutputLength: readLimit }, (error: Error | null, value: Buffer) => error ? reject(error) : resolve(value)));
  } catch { throw new Error('无法安全读取超限请求的压缩正文，原推理请求未上传'); }
}

/** Under-budget bodies are byte-identical; only oversized requests are re-encoded. */
export async function encodeGuardBody(body: Buffer, encoding: string | undefined, compression: boolean,
  budget = codexRequestBudget, nativeCompact = false): Promise<Encoded | undefined> {
  if (body.length < budget) return { bytes: body, encoding };
  if (compression) {
    try {
      const bytes = await compress(await decoded(body, encoding));
      if (bytes.length < budget || nativeCompact && bytes.length < body.length) return { bytes, encoding: 'zstd' };
    } catch (error) {
      if (!nativeCompact) throw error;
    }
  }
  if (nativeCompact) return { bytes: body, encoding };
}

export class CodexRequestGuard {
  readonly stats: GuardStats = { forwarded: 0, rejected: 0, maxUploadBytes: 0 };
  private server: http.Server;
  private controllers = new Set<AbortController>();
  private sockets = new Set<import('node:net').Socket>();
  private queues = new Map<string, Promise<unknown>>();
  private retryObservers = new Set<(retry: GuardNetworkRetry) => void>();
  private uploadChecks = new Set<GuardUploadCheck>();
  private readonly secret: string;
  private closed = false;
  private closeJob?: Promise<void>;
  private url = '';
  private readonly upstream: URL;
  private readonly env: NodeJS.ProcessEnv;
  private readonly budget: number;
  private readonly compactionThreshold: number;
  constructor(private options: GuardOptions) {
    this.upstream = new URL(options.upstream);
    if (!['http:', 'https:'].includes(this.upstream.protocol) || this.upstream.username || this.upstream.password || this.upstream.hash) throw new Error('请求保护不支持此上游地址');
    if (options.route && (!Number.isInteger(options.route.port) || options.route.port < 1 || options.route.port > 65535 || !/^[a-f0-9]{48}$/.test(options.route.secret))) throw new Error('请求保护入口无效');
    this.secret = options.route?.secret || randomBytes(24).toString('hex');
    this.env = { ...process.env, ...options.env };
    this.budget = options.budget ?? codexRequestBudget;
    this.compactionThreshold = options.budget === undefined ? codexCompactionThreshold : Math.floor(this.budget * 0.8);
    this.server = http.createServer((req, res) => { void this.handle(req, res); });
    this.server.on('connection', socket => { this.sockets.add(socket); socket.once('close', () => this.sockets.delete(socket)); });
    this.server.on('clientError', (_error, socket) => socket.destroy());
    this.server.requestTimeout = 120000; this.server.headersTimeout = 15000;
  }
  async start() {
    if (this.closed) throw new Error('请求保护已关闭');
    if (this.url) return this.url;
    await new Promise<void>((resolve, reject) => { this.server.once('error', reject); this.server.listen(this.options.route?.port || 0, '127.0.0.1', () => { this.server.off('error', reject); resolve(); }); });
    this.url = `http://127.0.0.1:${(this.server.address() as import('node:net').AddressInfo).port}/${this.secret}`;
    return this.url;
  }
  registration() {
    if (!this.url) throw new Error('请求保护尚未启动');
    return { upstream: this.upstream.href, compression: this.options.compression, route: { port: Number(new URL(this.url).port), secret: this.secret } };
  }
  close() {
    if (this.closeJob) return this.closeJob;
    this.closed = true; for (const controller of this.controllers) controller.abort();
    for (const socket of this.sockets) socket.destroy();
    this.retryObservers.clear(); this.uploadChecks.clear();
    return this.closeJob = new Promise<void>(resolve => this.server.close(() => resolve()));
  }
  observeNetworkRetries(listener: (retry: GuardNetworkRetry) => void) {
    this.retryObservers.add(listener);
    return () => { this.retryObservers.delete(listener); };
  }
  beforeUpload(check: GuardUploadCheck) {
    this.uploadChecks.add(check);
    return () => { this.uploadChecks.delete(check); };
  }
  async probe() {
    if (this.closed) throw new Error('连接检测已关闭');
    const controller = new AbortController(); this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 30000);
    try { return await guardProbe(this.upstream, this.env, this.options.certificateFile?.(), controller.signal); }
    finally { clearTimeout(timer); this.controllers.delete(controller); }
  }
  private async serial<T>(key: string, action: () => Promise<T>) {
    const previous = this.queues.get(key) || Promise.resolve();
    const result = previous.catch(() => {}).then(action); this.queues.set(key, result);
    try { return await result; } finally { if (this.queues.get(key) === result) this.queues.delete(key); }
  }
  private target(suffix: string, query: string) {
    const target = new URL(this.upstream); target.pathname = target.pathname.replace(/\/$/, '') + suffix;
    const params = new URLSearchParams(query); for (const [key, value] of params) target.searchParams.set(key, value);
    return target;
  }
  private async send(target: URL, headers: http.OutgoingHttpHeaders, encoded: Encoded, signal: AbortSignal,
    method: string | undefined, threadId: string | undefined, nativeCompact: boolean) {
    if (!nativeCompact && encoded.bytes.length >= this.budget) throw new Error('请求大小保护阻止了超限上传');
    if (signal.aborted || this.closed) throw new Error('请求已取消');
    this.stats.maxUploadBytes = Math.max(this.stats.maxUploadBytes, encoded.bytes.length);
    const next = { ...headers }; delete next['content-encoding'];
    if (encoded.encoding) next['content-encoding'] = encoded.encoding;
    for (let attempt = 0; ; attempt++) {
      try { return await guardRequest(target, next, encoded.bytes, this.env, signal, method, this.options.certificateFile?.()); }
      catch (error) {
        // A failed HTTPS CONNECT happens before the model request is uploaded,
        // so retrying the same bytes cannot repeat model output or tool work.
        const networkError = error instanceof GuardNetworkError ? error : undefined;
        const problem = networkError?.problem;
        if (!networkError || target.protocol !== 'https:' || !problem?.viaProxy || problem.stage !== 'proxy_connect'
          || !retryableProxyConnectCodes.has(problem.code) || signal.aborted || this.closed) throw error;
        if (attempt >= proxyConnectRetries) {
          networkError.message += `（代理隧道已自动重试 ${proxyConnectRetries} 次）`;
          throw networkError;
        }
        if (threadId) for (const observe of this.retryObservers) observe({ threadId, attempt: attempt + 1, retryLimit: proxyConnectRetries, problem });
        await delay(this.options.proxyRetryDelayMs ?? proxyConnectRetryDelayMs, undefined, { signal });
      }
    }
  }
  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const controller = new AbortController(); this.controllers.add(controller);
    const cancel = () => { if (!res.writableFinished) controller.abort(); };
    req.once('aborted', cancel); res.once('close', cancel);
    try {
      const local = new URL(req.url || '/', 'http://127.0.0.1');
      const prefix = '/' + this.secret;
      const suffix = local.pathname.slice(prefix.length);
      if (req.headers.origin || !local.pathname.startsWith(prefix + '/') || !['/responses', '/responses/compact', '/models'].includes(suffix)
        || !(req.method === 'POST' && suffix.startsWith('/responses') || req.method === 'GET' && suffix === '/models')) {
        res.writeHead(403).end(); return;
      }
      const headers = guardHeaders(req.headers), body = await readBody(req, readLimit);
      const target = this.target(suffix, local.search);
      const session = req.headers['thread-id'] || req.headers['session-id'] || req.headers.session_id || req.headers['x-codex-session-id'] || req.headers['x-session-id'];
      // Newer CLIs also stream native compaction through /responses (memento).
      // Native compaction may exceed the transport budget to let upstream decide.
      let compact = suffix === '/responses/compact';
      if (suffix === '/responses') {
        try { compact = JSON.parse(String(req.headers['x-codex-turn-metadata'] || '{}')).request_kind === 'compaction'; }
        catch { /* Not native compaction metadata. */ }
      }
      const threadId = typeof session === 'string' && session ? session : undefined;
      const ordinary = !compact && suffix === '/responses';
      const scope = createHash('sha256').update(JSON.stringify([req.headers.authorization, req.headers['chatgpt-account-id'], threadId])).digest('hex');
      const encoding = String(req.headers['content-encoding'] || '') || undefined;
      if (ordinary && threadId && body.length >= this.compactionThreshold) {
        const requireCompaction = () => new GuardSizeError(
          `Codex 请求正文已达到压缩阈值（${body.length} 字节），原请求未上传，需先执行原生 compact`, true);
        if (this.options.requireCompactionAtThreshold?.(threadId)) throw requireCompaction();
        // Decode only to inspect the preceding turn. An undecodable body
        // must still pass the ownership check at the compaction threshold.
        const raw = this.uploadChecks.size ? await decoded(body, encoding).catch(() => undefined) : undefined;
        controller.signal.throwIfAborted();
        for (const check of this.uploadChecks) {
          const pause = check(threadId, raw);
          if (pause === 'compaction-required') throw requireCompaction();
          if (!pause) continue;
          // The native compact request must not wait for the superseded
          // inference to release the upstream queue.
          await pause;
          if (controller.signal.aborted || res.destroyed) return;
          throw new Error('原请求已暂停，不能上传压缩前的上下文');
        }
      }
      await this.serial(scope, async () => {
        const prepared = await encodeGuardBody(body, encoding, this.options.compression, this.budget, compact);
        if (!prepared) {
          throw new GuardSizeError(`请求（${body.length} 字节）无法缩至 ${this.budget} 字节以下，未上传`, ordinary && !!threadId);
        }
        const upstream = await this.send(target, headers, prepared, controller.signal, req.method, threadId, compact);
        this.stats.forwarded++;
        const outgoing = guardHeaders(upstream.headers);
        if (upstream.headers['content-length']) outgoing['content-length'] = upstream.headers['content-length'];
        res.writeHead(upstream.statusCode || 502, outgoing);
        await pipeline(upstream, res);
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      this.stats.rejected++;
      const recoverable = error instanceof GuardSizeError && error.canCompact;
      const detail = error instanceof GuardNetworkError || error instanceof GuardSizeError ? error.message
        : error instanceof Error && /请求|代理/.test(error.message) ? error.message : '请求大小保护未能安全完成处理，原推理请求未上传';
      if (!res.headersSent && !res.destroyed) {
        const code = recoverable ? codexGuardCompactionRequired : 'workbench_request_guard';
        const message = recoverable ? `${codexGuardCompactionRequired}: ${detail}` : detail;
        // A local 400 stops Codex from retrying the same oversized stream.
        res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: { type: 'invalid_request_error', code, message } }));
      } else res.destroy();
    } finally { this.controllers.delete(controller); }
  }
}

/** Inspect effective configuration without writing personal config or authentication files. */
export async function createCodexRequestGuard(rpc: AgentRpc, cwd: string, env: NodeJS.ProcessEnv, certificateFile?: () => string,
  options?: { sourceConfig?: any; preserveOpenaiAlias?: true; requireCompactionAtThreshold?: GuardOptions['requireCompactionAtThreshold'] }) {
  const legacy = options?.preserveOpenaiAlias ? options : undefined;
  const { config } = legacy ? { config: legacy.sourceConfig } : await rpc.request('config/read', { includeLayers: false, cwd });
  const id = config?.model_provider || 'openai', builtin = id === 'openai';
  if (legacy && !builtin) throw new Error('原会话的请求保护通路需要 OpenAI 连接；请恢复原连接配置后重试');
  // config/read includes null optional fields; app-server's JSON-to-TOML overlay
  // cannot round-trip these (for example auth:null becomes an invalid string).
  const omitNull = (value: any): any => Array.isArray(value) ? value.map(omitNull) : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined).map(([key, item]) => [key, omitNull(item)])) : value;
  const configuredProvider = config?.model_providers?.[id];
  const original = omitNull(configuredProvider || {}) as Record<string, any>;
  if (builtin && legacy && config?.model_providers?.workbench_guard_openai) throw new Error('请求保护的临时连接名称与已有自定义配置重名，请先重命名该自定义连接');
  if (!builtin && !original.base_url || original.wire_api && original.wire_api !== 'responses') throw new Error('请求大小保护需要 Responses 模型连接，当前连接保持未启动');
  const environment = await guardNetworkEnvironment(env);
  const account = builtin ? await rpc.request('account/read', { refreshToken: false }) : undefined;
  const upstream = original.base_url || config?.openai_base_url || (account?.account?.type === 'chatgpt' ? 'https://chatgpt.com/backend-api/codex' : 'https://api.openai.com/v1');
  const guard = new CodexRequestGuard({ upstream, compression: builtin || original.supports_request_compression === true, env: environment, certificateFile,
    requireCompactionAtThreshold: options?.requireCompactionAtThreshold });
  try {
    const base = await guard.start(), providerId = builtin && legacy ? 'workbench_guard_openai' : id;
    const provider = { ...original, name: original.name || 'OpenAI', wire_api: 'responses', requires_openai_auth: original.requires_openai_auth ?? builtin,
      base_url: base, supports_websockets: false, supports_request_compression: false };
    return { guard, config: { model_provider: providerId, ...(builtin && !legacy ? { openai_base_url: base,
      ...(configuredProvider ? { 'model_providers.openai': provider } : {}) } : { [`model_providers.${providerId}`]: provider }),
      'features.responses_websockets': false, 'features.responses_websockets_v2': false } };
  } catch (error) { await guard.close(); throw error; }
}
