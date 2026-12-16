#!/usr/bin/env node
/**
 * MobileWork 残留数据清理（跨平台）。
 *
 * Windows 安装包卸载时已可选清除（build/installer.nsh）。macOS(dmg 拖拽卸载) 与
 * Linux(AppImage) 没有卸载器钩子，卸载后用本脚本清残留：
 *
 *   node apps/desktop/scripts/purge-data.mjs          # 预演：仅列出将删除的目录
 *   node apps/desktop/scripts/purge-data.mjs --yes     # 实际删除
 *   pnpm --filter @mobilework/desktop purge:data -- --yes
 *
 * 只清理公众版 prod / uat / dev 三套身份拥有的目录。公众版系统名称已是 MobileWork，
 * 同机装有内网版时，按该名称派生的系统缓存目录是共用的，会一并清理。
 * 系统级旧引擎目录与用户自行安装的其他产品不在清理范围。
 */
import { rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const { ALL_IDENTITIES } = require("../electron/app-identity.cjs");

/** 仅推导公众版自有目录，供三平台预演与边界测试使用。 */
export function publicDataTargets({ home, platform, env = {} }) {
  const paths = platform === "win32" ? path.win32 : path.posix;
  const xdgConfig = env.XDG_CONFIG_HOME?.trim() || paths.join(home, ".config");
  const xdgCache = env.XDG_CACHE_HOME?.trim() || paths.join(home, ".cache");
  const appData = env.APPDATA?.trim() || paths.join(home, "AppData", "Roaming");
  const localAppData = env.LOCALAPPDATA?.trim() || paths.join(home, "AppData", "Local");
  return [...new Set(ALL_IDENTITIES.flatMap(id => {
    const common = [paths.join(home, id.defaultWorkspaceName), paths.join(home, id.dataDirName)];
    if (platform === "win32") return [...common,
      paths.join(appData, id.appId), paths.join(appData, id.productName), paths.join(localAppData, id.productName),
    ];
    if (platform === "darwin") return [...common,
      paths.join(home, "Library", "Application Support", id.appId),
      paths.join(home, "Library", "Application Support", id.productName),
      paths.join(home, "Library", "Caches", id.productName), paths.join(home, "Library", "Logs", id.productName),
    ];
    return [...common, paths.join(xdgConfig, id.appId), paths.join(xdgConfig, id.productName), paths.join(xdgCache, id.productName)];
  }))];
}

async function main() {
  const targets = publicDataTargets({ home: os.homedir(), platform: process.platform, env: process.env });
  const apply = process.argv.includes("--yes") || process.argv.includes("-y");

  async function exists(p) {
    try {
      await stat(p);
      return true;
    } catch {
      return false;
    }
  }

  const present = [];
  for (const t of targets) {
    if (await exists(t)) present.push(t);
  }

  if (present.length === 0) {
    console.log("没有发现残留目录，无需清理。");
    return;
  }

  console.log(`${apply ? "将删除" : "发现以下残留目录（预演，未删除）"}：`);
  for (const p of present) console.log(`  - ${p}`);

  if (!apply) {
    console.log("\n加 --yes 实际删除：node apps/desktop/scripts/purge-data.mjs --yes");
    return;
  }

  let removed = 0;
  for (const p of present) {
    try {
      await rm(p, { recursive: true, force: true });
      removed += 1;
      console.log(`  ✓ 已删除 ${p}`);
    } catch (error) {
      console.error(`  ✗ 删除失败 ${p}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log(`\n完成：删除 ${removed}/${present.length} 个目录。`);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
