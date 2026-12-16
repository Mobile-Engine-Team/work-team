#!/usr/bin/env node
/**
 * build-stamp — MobileWork 打包身份戳
 *
 * 打包（package:electron）前运行，负责三件事，本地与 CI 共用同一份逻辑：
 *   1. 版本号确认：本地交互询问是否升级版本；CI 用 --version-mode 非交互指定。
 *      选择升级时调用 `pnpm bump:*` 改好 constants.json + 5 个 package.json，随后
 *      `pnpm install --lockfile-only` 同步 pnpm-lock.yaml，一并自动 commit，只在本地提交、不 push。
 *   2. 生成唯一 tag：release/{productVersion}-{YYYYMMDDHHmmss}-{shortSha}，指向当前 HEAD。
 *   3. 写 apps/desktop/resources/build-info.json —— 打进安装包，运行时由 appBuildInfo 读出。
 *
 * version-mode: keep | fix | major | minor（默认本地交互，CI 下默认 keep）
 *   fix → z+1；minor → y+1 且 z 归零；major → x+1 且 y、z 归零。
 *
 * 版本升级 / commit / tag 时间戳的实现在 scripts/lib/release-bump.mjs，与一键发版
 * （scripts/release/one-click-release.mjs）共用。
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  formatBuildId,
  formatReleaseTag,
  loadVersionSnapshot,
} from "../lib/mobilework-version.mjs";
import {
  askVersionMode,
  commitVersionBump,
  formatTagStamp,
  gitCapture,
  gitRun,
  runBump,
  VERSION_MODES,
} from "../lib/release-bump.mjs";

const require = createRequire(import.meta.url);
const { resolveAppIdentity } = require("../../apps/desktop/electron/app-identity.cjs");

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const constantsPath = resolve(root, "constants.json");
const buildInfoDir = resolve(root, "apps", "desktop", "resources");
const buildInfoPath = resolve(buildInfoDir, "build-info.json");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const noTag = args.includes("--no-tag");
const versionModeArg = args.find((a) => a.startsWith("--version-mode="))?.split("=")[1];

const isCi = process.env.CI === "true" || process.env.CI === "1";
const interactive = !versionModeArg && !isCi && Boolean(process.stdin.isTTY);

const log = (msg) => console.log(`  ${msg}`);
const heading = (msg) => console.log(`\n▸ ${msg}`);
const success = (msg) => console.log(`  ✓ ${msg}`);
const fail = (msg) => {
  console.error(`  ✗ ${msg}`);
  process.exit(1);
};

const readSnapshot = () => loadVersionSnapshot(constantsPath);

const main = async () => {
  heading("MobileWork 打包身份戳");

  let snapshot = await readSnapshot();

  // 打包戳只认 workflow 的四种模式；custom（手工指定版本号）只开给一键发版。
  const mode = interactive
    ? (await askVersionMode({ cwd: root, snapshot, actionLabel: "打包", log })).mode
    : versionModeArg ?? "keep";
  if (!VERSION_MODES.includes(mode)) {
    fail(`未知的 version-mode：${mode}（应为 ${VERSION_MODES.join("|")}）`);
  }

  if (mode !== "keep") {
    heading(`升级版本（${mode}）`);
    runBump(mode, { cwd: root, dryRun, log });
    snapshot = await readSnapshot();
    commitVersionBump(snapshot.productVersion, { cwd: root, dryRun, log, success });
    success(`版本号现在是 ${snapshot.productVersion}`);
  } else {
    success(`沿用当前版本 ${snapshot.productVersion}`);
  }

  const shaFull = gitCapture(["rev-parse", "HEAD"], root);
  const shortSha = gitCapture(["rev-parse", "--short", "HEAD"], root) || "unknown";
  const dirty = Boolean(gitCapture(["status", "--porcelain"], root));
  const now = new Date();
  const buildEpoch = String(now.getTime());
  const buildId = formatBuildId(snapshot.productVersion, shortSha);
  const tagName = formatReleaseTag(snapshot.productVersion, formatTagStamp(now), shortSha);

  if (dirty) {
    log("⚠ 工作区有未提交改动，tag 将指向 HEAD，build-info 记为 dirty:true。");
  }

  let taggedName = null;
  if (noTag) {
    heading("跳过 tag（--no-tag）");
  } else if (dryRun) {
    heading("创建 tag");
    log(`[dry-run] git tag ${tagName}`);
    taggedName = tagName;
  } else {
    heading("创建 tag（本地，未推送）");
    const exists = gitCapture(["tag", "--list", tagName], root);
    if (exists) {
      log(`tag ${tagName} 已存在，跳过创建。`);
    } else {
      gitRun(["tag", tagName], root);
      success(`已创建 ${tagName}（本地，未推送）`);
    }
    taggedName = tagName;
  }

  const info = {
    productVersion: snapshot.productVersion,
    version: snapshot.semverVersion,
    releaseSequence: snapshot.state.releaseSequence,
    versionCode: snapshot.state.releaseSequence,
    appCode: resolveAppIdentity({ buildEnv: process.env.MOBILEWORK_ENV }).packageName,
    gitSha: shortSha,
    gitShaFull: shaFull || null,
    buildEpoch,
    buildId,
    tagName: taggedName,
    dirty,
    os: process.platform,
    arch: process.arch,
    source: "build-stamp",
    disableDevTools:
      process.env.MOBILEWORK_DISABLE_DEVTOOLS === "1" || process.env.MOBILEWORK_DISABLE_DEVTOOLS === "true",
    presetModel:
      process.env.MOBILEWORK_PRESET_MODEL === "1" || process.env.MOBILEWORK_PRESET_MODEL === "true",
    packagedCdpAllowed:
      process.env.MOBILEWORK_ENABLE_CDP === "1" || process.env.MOBILEWORK_ENABLE_CDP === "true",
  };

  heading("写入 build-info.json");
  if (dryRun) {
    log(`[dry-run] ${buildInfoPath}`);
    log(JSON.stringify(info, null, 2));
  } else {
    if (!existsSync(buildInfoDir)) mkdirSync(buildInfoDir, { recursive: true });
    writeFileSync(buildInfoPath, JSON.stringify(info, null, 2) + "\n", "utf8");
    success(`Build ID：${buildId}`);
    if (taggedName) success(`tag：${taggedName}`);
  }

  console.log("\n" + "─".repeat(50));
  console.log(`  打包身份：${buildId}${dirty ? "（dirty）" : ""}`);
  if (dryRun) console.log("  模式：DRY RUN（未落盘 / 未提交 / 未打 tag）");
  console.log("─".repeat(50) + "\n");
};

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
