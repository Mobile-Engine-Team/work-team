import { readFile, writeFile, rename, unlink, lstat, link } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parse } from 'jsonc-parser';

const HEADER = '// MobileWork managed legacy config; edit the original opencode files.\n';
async function readOptional(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function config(text, file) {
  const errors = [];
  const value = parse(text, errors, { allowTrailingComma: true });
  if (errors.length || !object(value)) throw new Error(`配置无法解析，未应用变更：${file}`);
  return value;
}
function merge(base, next) {
  const result = { ...base };
  for (const [key, value] of Object.entries(next)) {
    result[key] = object(result[key]) && object(value) ? merge(result[key], value) : value;
  }
  return result;
}

// 全局原文件与兼容文件同目录，相对路径含义不变；错误不发布部分配置。
export async function syncGlobalLegacyConfig(directory) {
  if (!directory) return;
  let merged = {};
  let found = false;
  for (const name of ['config.json', 'opencode.json', 'opencode.jsonc']) {
    const file = path.join(directory, name);
    const text = await readOptional(file);
    if (text === null) continue;
    merged = merge(merged, config(text, file));
    found = true;
  }
  const target = path.join(directory, 'mobile-coder.json');
  const targetInfo = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (targetInfo?.isSymbolicLink()) {
    console.warn(`兼容配置目标是指令链接，跳过投影写入（不穿透链接）：${target}`);
    return;
  }
  const previous = await readOptional(target);
  if (!found) {
    if (previous?.startsWith(HEADER)) await unlink(target);
    return;
  }
  // 引擎侧把该文件名视为用户可编辑配置，目录里出现无托管头副本时不能以进程异常
  // 收场（会把配置分歧扩大为引擎不可用）；覆盖后同名自定义需改写源配置文件。
  if (previous !== null && !previous.startsWith(HEADER)) {
    console.warn(`兼容配置与用户文件冲突，按托管投影覆盖：${target}`);
  }
  const content = HEADER + JSON.stringify(merged, null, 2) + '\n';
  if (content === previous) return;
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (previous === null) {
      try { await link(temporary, target); }
      catch (error) {
        if (error.code !== 'EEXIST' || await readOptional(target) !== content) throw error;
      }
    } else {
      await rename(temporary, target);
    }
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

// 此模块独立随引擎分发，不依赖宿主工作区包；契约测试核对路径包中的同名目录和标记。
const PROJECT_DIR = '.mobile-coder';
const WORKSPACE_MARKER = '.mobilework-workspace';

async function present(file) {
  try { await lstat(file); return true; }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
}

/** 工作区标记优先收紧边界；没有标记时仅保留 Git 根，普通目录不向祖先扩散。 */
async function projectBoundary(start) {
  const home = process.env.MOBILE_CODER_TEST_HOME || process.env.HOME || process.env.USERPROFILE;
  for (let directory = path.resolve(start);; directory = path.dirname(directory)) {
    if (await present(path.join(directory, WORKSPACE_MARKER))) return directory;
    if (await present(path.join(directory, '.git'))) return directory;
    if (directory === path.dirname(directory) || (home && directory === path.resolve(home))) return path.resolve(start);
  }
}

/** 工作区只发现原生目录；全局旧格式和专家源包继续走既有发布链。 */
export function workspaceConfigDiscovery(filesystem) {
  const findUp = filesystem.findUp.bind(filesystem);
  const up = filesystem.up.bind(filesystem);
  return {
    async findUp(target, start, stop) {
      if (target !== 'mobile-coder.json' && target !== 'mobile-coder.jsonc') return findUp(target, start, stop);
      const files = await findUp(target, start, await projectBoundary(start));
      await Promise.all(files.map(async file => config(await readFile(file, 'utf8'), file)));
      return files;
    },
    async *up(options) {
      if (!options.targets.includes(PROJECT_DIR)) {
        yield* up(options);
        return;
      }
      const directories = [];
      for await (const directory of up({ ...options, stop: await projectBoundary(options.start) })) {
        directories.push(directory);
      }
      // 根配置先加载、子目录后覆盖；配置与资源使用同一边界，子会话不会丢失工作区资源。
      for (const directory of directories.reverse()) {
        if (path.basename(directory) === PROJECT_DIR) {
          for (const name of ['mobile-coder.jsonc', 'mobile-coder.json']) {
            const file = path.join(directory, name);
            const text = await readOptional(file);
            if (text !== null) config(text, file);
          }
        }
        yield directory;
      }
    },
  };
}
