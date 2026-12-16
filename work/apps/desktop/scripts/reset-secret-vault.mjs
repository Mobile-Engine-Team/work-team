#!/usr/bin/env node
/**
 * SM4 secret-vault 重置（跨平台 Windows / macOS）。
 *
 * 启动日志出现 `[secret-vault] at-rest encryption UNAVAILABLE`（钥匙串条目丢失、
 * 访问被拒或机器迁移导致 mw1: DEK 解不开，vault fail-closed）时使用，等同全新安装：
 *
 *   pnpm --filter @mobilework/desktop vault:reset           # 预演：仅列出将删除的项
 *   pnpm --filter @mobilework/desktop vault:reset -- --yes  # 实际删除
 *
 * 删除内容：
 *   1. ~/.mobilework/vault-key-sm4（safeStorage 包裹的 DEK 密钥文件）
 *   2. macOS 登录钥匙串中 Electron safeStorage 的主密钥条目（"<appName> Safe Storage"）
 * Windows 的 safeStorage 走 DPAPI（绑定当前用户），没有独立钥匙串条目，只有第 1 项。
 *
 * 注意：删除后所有 mw-sm4: 密文（models.json / mcp-proxy-registry.json / gitlab.json
 * 里的 key）将永久无法解密，需在设置里重填。执行前请先退出正在运行的应用——运行中的
 * 进程持有 DEK 缓存，可能把旧密钥写回。
 */
import { execFileSync } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { mobileworkRoot } from "@openwork/mobilework-paths";

const VAULT_KEY_FILE = path.join(mobileworkRoot(os.homedir()), "vault-key-sm4");

// macOS 钥匙串条目名 = "<appName> Safe Storage"（Electron safeStorage / Chromium OSCrypt）。
// 覆盖 dev 与打包应用；含 OpenWork 旧名，顺带清理改名前的残留。不存在的条目自动跳过。
const KEYCHAIN_SERVICES = [
  "MobileWork - Dev Safe Storage",
  "MobileWork Safe Storage",
  "OpenWork - Dev Safe Storage",
  "OpenWork Safe Storage",
];

const apply = process.argv.includes("--yes") || process.argv.includes("-y");

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

function keychainHas(service) {
  try {
    execFileSync("security", ["find-generic-password", "-s", service], { stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function keychainDelete(service) {
  execFileSync("security", ["delete-generic-password", "-s", service], { stdio: "pipe" });
}

const targets = [];
if (await exists(VAULT_KEY_FILE)) targets.push({ kind: "file", label: VAULT_KEY_FILE, path: VAULT_KEY_FILE });

if (process.platform === "darwin") {
  for (const service of KEYCHAIN_SERVICES) {
    if (keychainHas(service)) {
      targets.push({ kind: "keychain", label: `登录钥匙串条目 "${service}"`, service });
    }
  }
}

if (targets.length === 0) {
  console.log("secret-vault 已是干净状态（无 vault-key-sm4，无钥匙串条目），无需重置。");
  process.exit(0);
}

console.log(`${apply ? "将删除" : "发现以下 secret-vault 状态（预演，未删除）"}：`);
for (const t of targets) console.log(`  - ${t.label}`);
if (process.platform === "win32") {
  console.log("\nWindows 的 safeStorage 使用 DPAPI（密钥绑定当前用户，不落地），无需清钥匙串。");
}
console.log("\n提醒：删除后已加密的 mw-sm4: 密文将无法解密（需在设置中重填 key）；如应用正在运行请先退出。");

if (!apply) {
  console.log("\n加 --yes 实际删除：pnpm --filter @mobilework/desktop vault:reset -- --yes");
  process.exit(0);
}

let removed = 0;
for (const t of targets) {
  try {
    if (t.kind === "file") await rm(t.path, { force: true });
    else keychainDelete(t.service);
    removed += 1;
    console.log(`  ✓ 已删除 ${t.label}`);
  } catch (error) {
    console.error(`  ✗ 删除失败 ${t.label}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
console.log(`\n完成：删除 ${removed}/${targets.length} 项。下次启动应用会自动生成全新密钥。`);
if (removed !== targets.length) process.exitCode = 1;
