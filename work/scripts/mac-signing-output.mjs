import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { run } from './mac-signing-artifacts.mjs';

const productVersionPattern = /MW-V\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?/g;

// 目录标签来自待处理产物，不使用当前工作副本的版本，避免给旧包标上新版本。
export function inferOutputVersion(packages, { zipEntries = file => run('/usr/bin/unzip', ['-Z1', file]) } = {}) {
  const apps = packages.filter(item => !item.kind.startsWith('component'));
  const versions = new Set();
  for (const item of apps.length ? apps : packages) {
    const fromName = item.name.match(productVersionPattern);
    if (fromName) { fromName.forEach(value => versions.add(value)); continue; }
    const buildInfo = join(dirname(item.source), 'build-info.json');
    if (existsSync(buildInfo)) {
      const value = JSON.parse(readFileSync(buildInfo, 'utf8')).productVersion;
      if (typeof value === 'string' && /^MW-V\d+\.\d+\.\d+$/.test(value)) { versions.add(value); continue; }
    }
    let resolved = false;
    if (item.source.endsWith('.zip')) {
      for (const entry of zipEntries(item.source).split(/\r?\n/)) {
        // Actions 外层 ZIP 中的正式 DMG/ZIP 名带产品版本；不从任意资源名猜版本。
        if (/(?:^|\/)mobilework[^/]*-mac-(?:x64|arm64)-[^/]+\.(?:zip|dmg)$/i.test(entry)) {
          for (const version of entry.match(productVersionPattern) ?? []) { versions.add(version); resolved = true; }
        }
      }
    } else if (item.source.endsWith('.app')) {
      const value = run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', join(item.source, 'Contents/Info.plist')]).trim();
      if (/^\d+\.\d+\.\d+$/.test(value)) { versions.add(`MW-V${value}`); resolved = true; }
    } else if (!apps.length && item.meta) {
      const value = readFileSync(item.meta, 'utf8').match(/^\d+\.\d+\.\d+/)?.[0];
      if (value) { versions.add(`LibreOffice-${value}`); resolved = true; }
    }
    if (!resolved) return null;
  }
  return versions.size === 1 ? [...versions][0] : null;
}

export function defaultOutputDirectory(version, { home = homedir(), now = new Date() } = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(version) || version.length > 100) throw new Error('目录版本号只能包含字母、数字、点、横线、下划线或加号');
  const pad = value => String(value).padStart(2, '0');
  const timestamp = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate()), pad(now.getHours()), pad(now.getMinutes()), pad(now.getSeconds())].join('');
  return join(home, 'Downloads', `${version}-${timestamp}`);
}

export async function chooseOutputDirectory({ out, packages, ask, interactive, pathFromInput, naming = {} }) {
  if (out) return pathFromInput(out);
  let version = inferOutputVersion(packages);
  if (!version) {
    if (!interactive) throw new Error('无法从所选包确定唯一版本，请使用 --out 指定本次输出目录');
    version = await ask('无法从所选包确定唯一版本，请输入用于目录命名的版本号');
  }
  const fallback = defaultOutputDirectory(version, naming);
  return pathFromInput(interactive ? await ask('本次输出目录（回车确认，或输入新的完整目录路径）', { fallback }) : fallback);
}

export function createOutputDirectory(directory) {
  mkdirSync(dirname(directory), { recursive: true });
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error(`输出目录已存在，未覆盖任何文件；请用 --out 指定新的目录：${directory}`);
    throw error;
  }
}
