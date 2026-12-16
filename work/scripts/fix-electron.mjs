#!/usr/bin/env node
// Self-heal a broken Electron install after `pnpm install`.
//
// Why this exists: electron's bundled `extract-zip@2.0.1` silently stalls under
// Node 24 while unpacking the macOS app bundle (the symlinks inside
// `Electron Framework.framework`). The postinstall exits 0 having extracted only
// a few files, so `dist/` is left incomplete and `path.txt` is never written —
// `require('electron')` then throws "Electron failed to install correctly".
// This reproduces in every fresh checkout / git worktree.
//
// Fix: detect the broken state and re-extract the already-downloaded cache zip
// with the system unpacker (`ditto` on macOS, `unzip` elsewhere), which handles
// the bundle symlinks correctly, then write `path.txt`.
//
// Runs as the repo-root `postinstall`. It is a quiet no-op when Electron is
// healthy, so it is safe on CI and every platform. Set MOBILEWORK_SKIP_ELECTRON_FIX=1
// to disable.

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.MOBILEWORK_SKIP_ELECTRON_FIX) process.exit(0);

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = (msg) => console.log(`[fix-electron] ${msg}`);

function findElectronDir() {
  // electron is a dependency of @mobilework/desktop, not hoisted to the root.
  try {
    const require = createRequire(path.join(repoRoot, 'apps/desktop/package.json'));
    return path.dirname(require.resolve('electron/package.json'));
  } catch {}
  // Fallback: scan the pnpm virtual store.
  const pnpmDir = path.join(repoRoot, 'node_modules/.pnpm');
  if (fs.existsSync(pnpmDir)) {
    const hit = fs
      .readdirSync(pnpmDir)
      .filter((n) => n.startsWith('electron@'))
      .map((n) => path.join(pnpmDir, n, 'node_modules/electron'))
      .find((p) => fs.existsSync(path.join(p, 'package.json')));
    if (hit) return hit;
  }
  return null;
}

function platformExecPath(platform = process.platform) {
  switch (platform) {
    case 'mas':
    case 'darwin':
      return 'Electron.app/Contents/MacOS/Electron';
    case 'win32':
      return 'electron.exe';
    default:
      return 'electron';
  }
}

function isHealthy(electronDir, version, execPath) {
  try {
    const distVersion = fs.readFileSync(path.join(electronDir, 'dist', 'version'), 'utf-8').replace(/^v/, '');
    if (distVersion !== version) return false;
    if (fs.readFileSync(path.join(electronDir, 'path.txt'), 'utf-8') !== execPath) return false;
    if (!fs.existsSync(path.join(electronDir, 'dist', execPath))) return false;
    // The framework bundle is exactly what the broken extraction drops on macOS.
    if (process.platform === 'darwin') {
      const fw = path.join(electronDir, 'dist', 'Electron.app/Contents/Frameworks/Electron Framework.framework/Electron Framework');
      if (!fs.existsSync(fw)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function cacheRoots() {
  const roots = [];
  if (process.env.electron_config_cache) roots.push(process.env.electron_config_cache);
  if (process.env.ELECTRON_CACHE) roots.push(process.env.ELECTRON_CACHE);
  const home = os.homedir();
  if (process.platform === 'darwin') roots.push(path.join(home, 'Library/Caches/electron'));
  else if (process.platform === 'win32') roots.push(path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData/Local'), 'electron/Cache'));
  else roots.push(process.env.XDG_CACHE_HOME ? path.join(process.env.XDG_CACHE_HOME, 'electron') : path.join(home, '.cache/electron'));
  return roots.filter(Boolean);
}

function findCachedZip(version) {
  const zipPlatform = process.platform === 'mas' ? 'darwin' : process.platform;
  const zipName = `electron-v${version}-${zipPlatform}-${process.arch}.zip`;
  const candidates = [];
  for (const root of cacheRoots()) {
    if (!fs.existsSync(root)) continue;
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (e.name === zipName) candidates.push(full);
      }
    }
  }
  // Prefer the largest (a complete download), guard against truncated parts.
  return candidates
    .map((f) => ({ f, size: fs.statSync(f).size }))
    .sort((a, b) => b.size - a.size)
    .map((c) => c.f)[0];
}

function extract(zip, distDir) {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  if (process.platform === 'darwin') {
    // ditto preserves the bundle's symlinks and permissions faithfully.
    execFileSync('ditto', ['-x', '-k', zip, distDir], { stdio: 'inherit' });
  } else {
    execFileSync('unzip', ['-q', '-o', zip, '-d', distDir], { stdio: 'inherit' });
  }
}

function main() {
  const electronDir = findElectronDir();
  if (!electronDir) return; // electron not installed in this workspace — nothing to do.

  const version = JSON.parse(fs.readFileSync(path.join(electronDir, 'package.json'), 'utf-8')).version;
  const execPath = platformExecPath();

  if (isHealthy(electronDir, version, execPath)) return;

  log(`Electron ${version} dist looks incomplete — repairing from cache…`);
  let zip = findCachedZip(version);
  if (!zip) {
    // First install offline-of-cache: let electron download (its extract may
    // fail, that's fine — we only need the cache zip populated), then retry.
    try {
      log('cache zip missing; fetching via electron install.js…');
      execFileSync(process.execPath, [path.join(electronDir, 'install.js')], { stdio: 'inherit' });
    } catch {}
    zip = findCachedZip(version);
  }
  if (!zip) {
    log('WARN: could not locate a cached electron zip; skipping. Run `pnpm install` with network access.');
    return;
  }

  const distDir = path.join(electronDir, 'dist');
  try {
    extract(zip, distDir);
    fs.writeFileSync(path.join(electronDir, 'path.txt'), execPath);
  } catch (err) {
    log(`WARN: re-extraction failed: ${err && err.message ? err.message : err}`);
    return;
  }

  if (isHealthy(electronDir, version, execPath)) log('Electron repaired ✓');
  else log('WARN: Electron still looks incomplete after repair.');
}

main();
