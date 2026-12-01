import { createReadStream, type ReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Client, ClientChannel } from 'ssh2';

export const offlineNeeded = 'WORKBENCH_OFFLINE_NEEDED';
const uploadReady = 'WORKBENCH_OFFLINE_UPLOAD';
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";

export function offlineProbeCommand(script: string) {
  return ': WORKBENCH_OFFLINE_PROBE; if [ -x /bin/bash ]; then /bin/bash -c ' + quote(script) + ' workbench-offline --probe; fi';
}

export async function installServerDependencies(client: Client, bundle: string, script: string, sudoPassword?: string) {
  const archive = path.join(bundle, 'apt-packages.tar.gz');
  const checksum = (await fs.readFile(path.join(bundle, 'SHA256SUMS'), 'utf8')).trim();
  if (!/^[a-f0-9]{64}  apt-packages\.tar\.gz$/.test(checksum) || !(await fs.stat(archive)).isFile()) {
    throw new Error('中央节点离线依赖包不完整，请检查管理员版的离线包。');
  }

  // The installer is a fixed packaged script. Only archive bytes travel over stdin,
  // after the privileged shell signals readiness and sudo has consumed its password.
  const loader = [
    'set -eu',
    'umask 077',
    'stage=$(mktemp -d /var/tmp/teamagent-offline-upload.XXXXXXXX)',
    'trap \'rm -rf -- "$stage"\' EXIT',
    `printf '%s\\n' '${uploadReady}'`,
    'cat > "$stage/apt-packages.tar.gz"',
    `printf '%s\\n' ${quote(checksum)} > "$stage/SHA256SUMS"`,
    `/bin/bash -c ${quote(script)} workbench-offline "$stage"`,
  ].join('\n');
  const command = (sudoPassword === undefined ? '' : 'sudo -S -p WORKBENCH_SUDO -- ') + '/bin/bash -c ' + quote(loader);

  await new Promise<void>((resolve, reject) => {
    let channel: ClientChannel | undefined, source: ReadStream | undefined;
    let settled = false, passwordSent = false, output = '', diagnostic = '';
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      source?.destroy();
      if (error) { channel?.close(); reject(error); }
      else resolve();
    };
    const timer = setTimeout(() => finish(new Error('中央节点离线依赖准备超时，请核对服务器状态后重新连接。')), 25 * 60 * 1000);
    client.exec(command, { allowHalfOpen: true }, (error, stream) => {
      if (error) { finish(error); return; }
      if (settled) { stream.close(); return; }
      channel = stream;
      stream.stderr.on('data', (data: Buffer) => {
        diagnostic = (diagnostic + data.toString()).slice(-3000);
        if (source || sudoPassword === undefined || !diagnostic.includes('WORKBENCH_SUDO')) return;
        if (passwordSent) { finish(new Error('sudo 验证失败，请检查管理员权限和提权密码')); return; }
        passwordSent = true;
        diagnostic = '';
        stream.write(sudoPassword + '\n');
      });
      stream.on('data', (data: Buffer) => {
        output = (output + data.toString()).slice(-3000);
        if (source || !output.split(/\r?\n/).slice(0, -1).includes(uploadReady)) return;
        source = createReadStream(archive);
        source.once('error', finish);
        source.pipe(stream);
      });
      stream.once('error', finish);
      stream.once('close', (code?: number) => {
        const details = [diagnostic.trim(), output.trim()].filter(Boolean).join('\n');
        if (code === 0 && source) finish();
        else finish(new Error('中央节点离线依赖安装未完成，请检查 sudo 权限、服务器磁盘和 APT 状态后重新连接。' +
          (details ? '\n' + details : '')));
      });
    });
  });
}
