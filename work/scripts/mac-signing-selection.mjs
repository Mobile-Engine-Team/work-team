/** 显式选择两种架构时检查输入齐全；不能把缺少的架构当作已成功处理。 */
export function selectPackages(packages, arch) {
  const requested = arch === 'both' ? ['x64', 'arm64'] : [arch];
  const unknown = packages.filter(item => !item.arch);
  if (unknown.length) throw new Error(`无法判断输入架构：${unknown.map(item => item.name).join('、')}；--dry-run 只读取发布包名，请改用 --inspect 解包识别，或直接选择 .app。`);
  for (const value of requested) {
    if (!packages.some(item => item.arch === value)) throw new Error(`所选输入中没有 ${value} 包，请更换目录或选择已有的架构。`);
  }
  return packages.filter(item => requested.includes(item.arch));
}

export async function chooseArchitecture(packages, ask) {
  const available = [...new Set(packages.map(item => item.arch).filter(Boolean))];
  const fallback = available.length === 1 ? (available[0] === 'x64' ? '1' : '2') : '3';
  const answer = await ask('选择签名架构：1 = 仅 x64；2 = 仅 arm64；3 = 两个都签', { fallback });
  const choice = ({ 1: 'x64', 2: 'arm64', 3: 'both', x64: 'x64', arm64: 'arm64', both: 'both' })[answer];
  if (!choice) throw new Error('请选择 1、2 或 3');
  return choice;
}

/** 同一包内部阶段仍依次执行；独立包最多同时处理 limit 个，全部结束后才允许清理共享钥匙串。 */
export async function processPackages(packages, limit, processPackage, signal) {
  let next = 0;
  const errors = [];
  await Promise.all(Array.from({ length: Math.min(limit, packages.length) }, async () => {
    while (next < packages.length && !signal?.aborted) {
      const index = next++;
      try { await processPackage(packages[index], index); }
      catch (error) { errors.push({ index, error }); }
    }
  }));
  signal?.throwIfAborted();
  if (errors.length) {
    errors.sort((a, b) => a.index - b.index);
    throw new Error(errors.map(({ index, error }) => `${packages[index].name}：${error.message}`).join('\n'));
  }
}
