import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';
import type { WeLinkAuthState } from '../shared/welink';
import { createWeLinkCli, findWeLinkExecutable, weLinkCliEnvironment, weLinkCommandFailure, WeLinkCliError } from './welink-cli';

const maxLoginOutput = 128 * 1024;
const startupTimeoutMs = 20_000;
const qrTtlMs = 120_000;
const maxModules = 177;
const quietZone = 4;
const borderPattern = /^\+-{21,192}\+$/;
const rowPattern = /^\|([ ▀▄█]{21,185})\|$/;
const expiredPattern = /QR code (?:scan )?(?:timeout|timed out|(?:has )?expired)/i;

function decodeRows(rows: string[]): string[] | undefined {
  const width = rows[0]?.length;
  if (!width || rows.some(row => row.length !== width)) return;
  const pixels = rows.flatMap(row => [
    row.replace(/[▀█]/g, '1').replace(/[ ▄]/g, '0'),
    row.replace(/[▄█]/g, '1').replace(/[ ▀]/g, '0'),
  ]);
  let top = pixels.length;
  let bottom = -1;
  let left = width;
  let right = -1;
  for (const [index, row] of pixels.entries()) {
    const first = row.indexOf('1');
    if (first < 0) continue;
    top = Math.min(top, index);
    bottom = index;
    left = Math.min(left, first);
    right = Math.max(right, row.lastIndexOf('1'));
  }
  const size = bottom - top + 1;
  if (size < 21 || size > maxModules || (size - 21) % 4 !== 0 || right - left + 1 !== size) return;

  // The CLI's shell decoration and half-block padding vary by QR size. The
  // finder patterns reach the edges of the module grid, so normalize its margin.
  const margin = '0'.repeat(quietZone);
  const blank = Array<string>(quietZone).fill('0'.repeat(size + 2 * quietZone));
  return [...blank, ...pixels.slice(top, bottom + 1).map(row => margin + row.slice(left, right + 1) + margin), ...blank];
}

export function parseWeLinkQr(output: string): string[] | undefined {
  if (output.length > maxLoginOutput) return;
  let border: string | undefined;
  let rows: string[] = [];
  for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
    if (borderPattern.test(line)) {
      if (border === line && rows.length) {
        const matrix = decodeRows(rows);
        if (matrix) return matrix;
      }
      border = line;
      rows = [];
    } else if (border) {
      const row = rowPattern.exec(line)?.[1];
      if (row && rows.length < 96) rows.push(row);
      else border = undefined;
    }
  }
}

type LoginChild = ChildProcessByStdio<null, Readable, Readable>;
type LoginResult = 'completed' | 'expired';
type LoginOptions = {
  signal: AbortSignal;
  showQr: (matrix: string[]) => void;
  find: typeof findWeLinkExecutable;
  launch: (executable: string) => LoginChild;
  startupTimeoutMs: number;
};

function launchLogin(executable: string): LoginChild {
  return spawn(executable, ['auth', 'login'], {
    env: weLinkCliEnvironment(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForLogin(options: LoginOptions): Promise<LoginResult> {
  const executable = await options.find();
  if (options.signal.aborted) return 'expired';
  if (!executable) throw weLinkCommandFailure('', 'ENOENT');
  const child = options.launch(executable);
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let qrShown = false;
    let expired = false;
    let failure: WeLinkCliError | undefined;
    const stop = () => {
      try { child.kill('SIGKILL'); } catch { /* The process may have already exited. */ }
    };
    const startup = setTimeout(() => {
      failure = /WeLink QR Code Login|Please scan QR code below/i.test(stdout)
        ? new WeLinkCliError('unsupported', '当前 WeLink CLI 的二维码格式无法读取，请更新后重试')
        : weLinkCommandFailure('', 'ETIMEDOUT');
      stop();
    }, options.startupTimeoutMs);
    startup.unref();
    options.signal.addEventListener('abort', stop, { once: true });
    if (options.signal.aborted) stop();

    const receive = (chunk: string, isStdout: boolean) => {
      if (failure || options.signal.aborted) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxLoginOutput) {
        failure = weLinkCommandFailure('', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
        stop();
        return;
      }
      if (!isStdout) {
        stderr += chunk;
        return;
      }
      stdout += chunk;
      if (qrShown) return;
      const matrix = chunk.includes('+') || chunk.includes('\n') ? parseWeLinkQr(stdout) : undefined;
      if (matrix) {
        qrShown = true;
        clearTimeout(startup);
        expired = expiredPattern.test(stdout);
        stdout = '';
        options.showQr(matrix);
      } else if (/^If QR code is not displayed correctly,/m.test(stdout)) {
        failure = new WeLinkCliError('unsupported', '当前 WeLink CLI 的二维码格式无法读取，请更新后重试');
        stop();
      }
    };
    const streamError = (cause: NodeJS.ErrnoException) => {
      failure ??= weLinkCommandFailure('', cause.code);
      stop();
    };
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => receive(chunk, true)).on('error', streamError);
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => receive(chunk, false)).on('error', streamError);
    child.once('error', (cause: NodeJS.ErrnoException) => {
      failure ??= weLinkCommandFailure('', cause.code);
    });
    child.once('close', code => {
      clearTimeout(startup);
      options.signal.removeEventListener('abort', stop);
      if (options.signal.aborted) resolve('expired');
      else if (failure) reject(failure);
      else if (expired || expiredPattern.test(stdout + '\n' + stderr)) resolve('expired');
      else if (code === 0) resolve('completed');
      else reject(weLinkCommandFailure(stderr + '\n' + stdout, code));
    });
  });
}

type AuthOptions = {
  find?: LoginOptions['find'];
  launch?: LoginOptions['launch'];
  verify?: (signal: AbortSignal) => Promise<void>;
  startupTimeoutMs?: number;
  qrTtlMs?: number;
};
type Attempt = { controller: AbortController; deadline?: NodeJS.Timeout };
type Check = { controller: AbortController; result: Promise<WeLinkAuthState> };

function failureState(error: unknown): WeLinkAuthState {
  const reason = error instanceof WeLinkCliError ? error.reason : 'failed';
  return reason === 'login-required' ? { state: reason } : { state: 'error', reason };
}

export class WeLinkAuth {
  private state: WeLinkAuthState = { state: 'login-required' };
  private attempt?: Attempt;
  private checking?: Check;
  private pending = Promise.resolve();
  private readonly verify: NonNullable<AuthOptions['verify']>;

  constructor(private readonly options: AuthOptions = {}) {
    const cli = createWeLinkCli();
    this.verify = options.verify ?? (signal => cli.verifyLogin(signal));
  }

  check(): Promise<WeLinkAuthState> {
    if (this.attempt) return Promise.resolve(this.status());
    if (this.checking) return this.checking.result;
    const controller = new AbortController();
    const result = this.pending.then(async () => {
      if (!controller.signal.aborted) {
        const checked = await this.probe(controller.signal);
        if (!controller.signal.aborted) this.state = checked;
      }
      return this.status();
    }).finally(() => {
      if (this.checking?.controller === controller) this.checking = undefined;
    });
    this.checking = { controller, result };
    this.pending = result.then(() => {});
    return result;
  }

  status(): WeLinkAuthState {
    if (this.attempt && this.state.state === 'qr' && this.state.expiresAt <= Date.now()) this.expire(this.attempt);
    return this.state;
  }

  start(): WeLinkAuthState {
    this.status();
    if (this.attempt) return this.state;
    const attempt = { controller: new AbortController() };
    this.attempt = attempt;
    this.checking?.controller.abort();
    this.checking = undefined;
    this.state = { state: 'starting' };
    this.pending = this.pending.then(() => this.login(attempt));
    return this.state;
  }

  cancel(): WeLinkAuthState {
    this.checking?.controller.abort();
    this.checking = undefined;
    if (this.attempt) {
      const attempt = this.attempt;
      this.finish(attempt, { state: 'cancelled' });
      attempt.controller.abort();
    } else {
      this.state = { state: 'cancelled' };
    }
    return this.state;
  }

  restart(): WeLinkAuthState {
    this.cancel();
    return this.start();
  }

  private async probe(signal: AbortSignal): Promise<WeLinkAuthState> {
    try {
      await this.verify(signal);
      return { state: 'authenticated' };
    } catch (error) {
      return failureState(error);
    }
  }

  private async login(attempt: Attempt) {
    const { signal } = attempt.controller;
    if (signal.aborted) return;
    try {
      const login = await waitForLogin({
        signal,
        find: this.options.find ?? findWeLinkExecutable,
        launch: this.options.launch ?? launchLogin,
        startupTimeoutMs: this.options.startupTimeoutMs ?? startupTimeoutMs,
        showQr: matrix => {
          const ttl = this.options.qrTtlMs ?? qrTtlMs;
          this.state = { state: 'qr', matrix, expiresAt: Date.now() + ttl };
          attempt.deadline = setTimeout(() => this.expire(attempt), ttl);
          attempt.deadline.unref();
        },
      });
      clearTimeout(attempt.deadline);
      if (signal.aborted) return;
      if (login === 'expired') {
        this.finish(attempt, { state: 'expired' });
        return;
      }
      this.state = { state: 'verifying' };
      const checked = await this.probe(signal);
      this.finish(attempt, checked.state === 'login-required' ? { state: 'error', reason: 'failed' } : checked);
    } catch (error) {
      this.finish(attempt, failureState(error));
    }
  }

  private finish(attempt: Attempt, state: WeLinkAuthState) {
    if (this.attempt !== attempt) return;
    clearTimeout(attempt.deadline);
    this.attempt = undefined;
    this.state = state;
  }

  private expire(attempt: Attempt) {
    this.finish(attempt, { state: 'expired' });
    attempt.controller.abort();
  }
}
