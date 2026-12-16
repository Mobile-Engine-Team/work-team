#!/usr/bin/env node
// CI 与本地打包共用的发布命令；新增构建步骤须在此维护，并更新一致性测试。
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyMacUnsignedEnvironment } from './mac-unsigned.mjs';

export const MAC_PACKAGING_SHELL = `set -e
fd_soft_before=$(ulimit -Sn)
fd_hard_before=$(ulimit -Hn)
echo "macOS fd limits before signing setup: soft=$fd_soft_before hard=$fd_hard_before"
if [ "$fd_soft_before" != "unlimited" ] && [[ "$fd_soft_before" =~ ^[0-9]+$ ]] && (( fd_soft_before < 65535 )); then
  ulimit -Sn 65535 || ulimit -Sn 10240
fi
fd_soft=$(ulimit -Sn)
fd_hard=$(ulimit -Hn)
echo "macOS fd limits for electron-builder: soft=$fd_soft hard=$fd_hard"
if [ "$fd_soft" != "unlimited" ] && { ! [[ "$fd_soft" =~ ^[0-9]+$ ]] || (( fd_soft < 10240 )); }; then
  echo "::error::macOS fd soft limit is $fd_soft; expected at least 10240 before electron-builder signing." >&2
  exit 1
fi
if [ "$fd_hard" != "unlimited" ] && ! [[ "$fd_hard" =~ ^[0-9]+$ ]]; then
  echo "::error::macOS fd hard limit '$fd_hard' is not numeric or unlimited." >&2
  exit 1
fi
if [ "$fd_soft" = "unlimited" ] && [ "$fd_hard" != "unlimited" ]; then
  echo "::error::macOS fd soft limit is unlimited but hard limit is '$fd_hard'." >&2
  exit 1
fi
if [[ "$fd_soft" =~ ^[0-9]+$ ]] && [[ "$fd_hard" =~ ^[0-9]+$ ]] && (( fd_soft > fd_hard )); then
  echo "::error::macOS fd soft limit '$fd_soft' exceeds hard limit '$fd_hard'." >&2
  exit 1
fi
exec "$@"`;

export function releaseStageArguments(stage, platform, unsigned) {
  const prefix = ['--filter', '@mobilework/desktop', '--fail-if-no-match', 'run'];
  if (stage === 'app') return [...prefix, 'package:electron', '--publish', 'never', ...(platform === 'linux' ? ['--linux', 'deb', '--layout=archives'] : [])];
  if (stage === 'components') return [...prefix, 'package:libreoffice', ...(unsigned ? ['--no-sign', '--no-notarize'] : [])];
  throw new Error(`未知发布阶段：${stage}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  applyMacUnsignedEnvironment();
  const args = releaseStageArguments(process.argv[2], process.platform, process.env.MOBILEWORK_MAC_UNSIGNED === '1');
  // 在同一个子 shell 中提高描述符上限，再运行打包，CI 与本地保持一致。
  const command = process.platform === 'darwin' ? 'bash' : 'pnpm';
  const actual = process.platform === 'darwin'
    ? ['-c', MAC_PACKAGING_SHELL, 'desktop-release', 'pnpm', ...args]
    : args;
  const result = spawnSync(command, actual, { cwd: resolve(import.meta.dirname, '../../..'), stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
