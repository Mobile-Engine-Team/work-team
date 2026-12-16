import { spawnSync } from 'node:child_process';
import { win32 } from 'node:path';

/** Windows 的系统 bash.exe 可能是 WSL，不能继承原生构建环境；工作流测试必须使用 Git Bash。 */
export function resolveWorkflowBash({ platform = process.platform, env = process.env, spawn = spawnSync } = {}) {
  const override = env.MOBILEWORK_TEST_BASH;
  if (platform !== 'win32') return override || 'bash';
  const where = name => {
    const result = spawn('where.exe', [name], { env, encoding: 'utf8', windowsHide: true, timeout: 5_000 });
    return result.status === 0 ? result.stdout.trim().split(/\r?\n/) : [];
  };
  const candidates = override ? [override] : [
    ...where('git.exe').flatMap(git => [win32.join(win32.dirname(git), 'bash.exe'), win32.resolve(win32.dirname(git), '../bin/bash.exe')]),
    ...[env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map(dir => win32.join(dir, 'Git/bin/bash.exe')),
    ...(env.LOCALAPPDATA ? [win32.join(env.LOCALAPPDATA, 'Programs/Git/bin/bash.exe')] : []),
    ...where('bash.exe'),
  ];
  for (const candidate of new Set(candidates)) {
    const result = spawn(candidate, ['--noprofile', '--norc', '-c', 'uname -s'], { env, encoding: 'utf8', windowsHide: true, timeout: 5_000 });
    if (result.status === 0 && /^(MINGW|MSYS)/.test(result.stdout.trim())) return candidate;
  }
  throw new Error('工作流测试需要 Git Bash；请安装 Git for Windows，或将 MOBILEWORK_TEST_BASH 指向 Git/bin/bash.exe（不能使用 WSL bash）。');
}
