/**
 * 版本升级 / bump commit / release tag 时间戳的共享实现。
 *
 * 两条链路共用同一份事实：
 *   - scripts/release/build-stamp.mjs   打包身份戳（本地 package:electron 与 CI 都走它）
 *   - scripts/release/one-click-release.mjs  一键发版（改版本号 + tag + 提交推送）
 *
 * 「哪些文件参与 bump」「commit message 长什么样」「tag 的时间戳段怎么算」只在这里定义，
 * 避免两边各写一份后随需求漂移。
 */
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";

import {
  bumpVersionState,
  compareSemverVersions,
  nextReleaseSequence,
  PRODUCT_PREFIX,
  resolveCustomReleaseSequence,
  snapshotFromProductVersion,
} from "./mobilework-version.mjs";

/** build-desktop-release.yml 的 version_mode 选项，与其保持一致。 */
export const VERSION_MODES = ["keep", "fix", "major", "minor"];

/** `pnpm bump:*` 会改动的文件（constants.json + 5 个 package.json）。 */
export const VERSION_BUMP_FILES = [
  "constants.json",
  "apps/app/package.json",
  "apps/desktop/package.json",
  "apps/server/package.json",
];

/** bump 后需要一起提交的锁文件。 */
export const LOCKFILE = "pnpm-lock.yaml";

/** @param {string} productVersion */
export const bumpCommitMessage = (productVersion) => `chore(mobilework): release ${productVersion}`;

const noop = () => {};

/**
 * 默认 npm 源：国内网络下直连 registry.npmjs.org 经常慢到超时，这里跟仓库其它脚本
 * （apps/desktop/scripts/prepare-opencode-plugin-seed.mjs 等）一样默认走 npmmirror。
 * 用 MOBILEWORK_NPM_REGISTRY 覆盖；设成空串则不传 --registry，用 pnpm 自己的配置。
 */
export const DEFAULT_NPM_REGISTRY = "https://registry.npmmirror.com";

/** @returns {string[]} 传给 pnpm 的 --registry 参数（为空表示不指定） */
const registryArgs = () => {
  const registry = process.env.MOBILEWORK_NPM_REGISTRY ?? DEFAULT_NPM_REGISTRY;
  return registry ? [`--registry=${registry}`] : [];
};

/**
 * Windows 上 pnpm 是 pnpm.cmd，必须过 shell 才能拉起；POSIX 上直接执行二进制，
 * 免掉 Node 的 DEP0190（shell + args 未转义）告警。
 * @param {string[]} args
 * @param {string} cwd
 */
const pnpmRun = (args, cwd) =>
  execFileSync("pnpm", args, { cwd, stdio: "inherit", shell: process.platform === "win32" });

/**
 * 只读 git 调用，失败返回空串。stderr 一并捕获，免得 `git describe` 这类探测
 * 把 "fatal: No names found" 打到用户脸上。
 * @param {string[]} args
 * @param {string} cwd
 */
export const gitCapture = (args, cwd) => {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return "";
  }
};

/**
 * 会改状态的 git 调用，失败抛出带 stderr 的错误。
 * @param {string[]} args
 * @param {string} cwd
 */
export const gitRun = (args, cwd) => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  } catch (err) {
    throw new Error(`git ${args.join(" ")} 失败：\n${err.stderr || err.message}`);
  }
};

/**
 * release tag 的时间戳段：本地时区 YYYYMMDDHHmmss。
 * @param {Date} date
 */
export const formatTagStamp = (date) => {
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
};

/**
 * 校验手工输入的 productVersion，并给它配上 releaseSequence。
 *
 * 只认 `MW-Vx.y.z` 三段数字（缺 `MW-V` / `V` 前缀会自动补成 `MW-Vx.y.z`），x、y、z
 * 均为非负整数。
 *
 * 序号不跟着版本号走：默认取 `current.state.releaseSequence + 1`。版本号可以回退（发错版本后
 * 用 custom 改回来），但 versionCode 必须继续增大，否则新包会被安装包/OTA 判定为旧包。
 * @param {string} input
 * @param {import("./mobilework-version.mjs").VersionSnapshot} current 当前版本，提供序号基数
 * @returns {{ ok: true, snapshot: import("./mobilework-version.mjs").VersionSnapshot }
 *           | { ok: false, reason: string }}
 */
export function parseCustomProductVersion(input, current) {
  if (!current?.state) {
    throw new Error("parseCustomProductVersion 需要当前版本快照（releaseSequence 默认取当前 +1）");
  }
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return { ok: false, reason: "版本号不能为空" };

  const match = trimmed.match(/^(?:(?:MW-)?V)?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) {
    return { ok: false, reason: `格式不对，应为 ${PRODUCT_PREFIX}x.y.z（如 ${PRODUCT_PREFIX}1.0.1）` };
  }
  const productVersion = `${PRODUCT_PREFIX}${match[1]}.${match[2]}.${match[3]}`;

  return {
    ok: true,
    snapshot: snapshotFromProductVersion(productVersion, nextReleaseSequence(current.state)),
  };
}

/**
 * custom 模式：反复询问直到拿到合法版本号，或用户放弃（返回 null）。
 * @param {{ current: import("./mobilework-version.mjs").VersionSnapshot,
 *           ask: (question: string) => Promise<string>, log?: (msg: string) => void,
 *           attempts?: number }} options
 */
export async function askCustomProductVersion({ current, ask, log = noop, attempts = 3 }) {
  console.log("");
  log(`当前版本 ${current.productVersion}（semver ${current.semverVersion}）`);
  log(`输入完整版本号，例如 ${PRODUCT_PREFIX}1.0.1 或 ${PRODUCT_PREFIX}1.0.2`);
  log(`允许回退到更早的版本；直接回车放弃 custom，回到上一步。`);

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const answer = await ask("  版本号 > ");
    if (!answer) return null;
    const parsed = parseCustomProductVersion(answer, current);
    if (!parsed.ok) {
      log(`✗ ${parsed.reason}`);
      continue;
    }
    const version = parsed.snapshot;
    if (version.productVersion === current.productVersion) {
      log(`✗ 与当前版本相同（${current.productVersion}），要沿用请选 keep`);
      continue;
    }
    const direction = compareSemverVersions(version.semverVersion, current.semverVersion);
    log(
      direction === -1
        ? `⚠ 这是回退：${current.productVersion} → ${version.productVersion}`
        : `${current.productVersion} → ${version.productVersion}`,
    );
    const sequence = await askReleaseSequence({ current, ask, log });
    if (sequence === null) return null;
    const target = snapshotFromProductVersion(version.productVersion, sequence);
    log(`✓ ${target.productVersion}（semver ${target.semverVersion}）`);
    return target;
  }
  return null;
}

/**
 * custom 的 releaseSequence 确认：默认 current + 1，回车沿用，输入更大的整数则覆盖。
 * 问满 attempts 次仍无效返回 null（由调用方退回上一步）。
 * @param {{ current: import("./mobilework-version.mjs").VersionSnapshot,
 *           ask: (question: string) => Promise<string>, log?: (msg: string) => void,
 *           attempts?: number }} options
 * @returns {Promise<number | null>}
 */
async function askReleaseSequence({ current, ask, log = noop, attempts = 3 }) {
  const base = current.state.releaseSequence;
  const fallback = nextReleaseSequence(current.state);
  console.log("");
  log(`releaseSequence 是构建/安装包的递增序号（build-info 的 versionCode），必须比当前 ${base} 大，`);
  log(`否则安装包 / OTA 会把新包当成旧包。默认 ${base} → ${fallback}，回车沿用。`);

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const answer = await ask(`  序号（回车 = ${fallback}）> `);
    if (!answer) return fallback;
    try {
      return resolveCustomReleaseSequence(current.state, answer);
    } catch (err) {
      log(`✗ ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  log(`✗ 连续 ${attempts} 次序号输入无效，放弃 custom。`);
  return null;
}

/**
 * 交互式询问版本模式，带下一版本预览。
 *
 * allowCustom=true 时多一个 custom 选项：手工输入任意合法版本号（可回退到更早版本），
 * 选中并输入合法值后返回 { mode: "custom", snapshot: 目标版本 }。
 * @param {{ cwd: string, snapshot: import("./mobilework-version.mjs").VersionSnapshot,
 *           actionLabel?: string, allowCustom?: boolean, ask?: (question: string) => Promise<string>,
 *           log?: (msg: string) => void }} options
 * @returns {Promise<{ mode: "keep" | "fix" | "major" | "minor" | "custom",
 *                     snapshot?: import("./mobilework-version.mjs").VersionSnapshot }>}
 */
export async function askVersionMode({
  cwd,
  snapshot,
  actionLabel = "打包",
  allowCustom = false,
  ask,
  log = noop,
}) {
  const productVersion = snapshot.productVersion;
  const lastTag = gitCapture(["describe", "--tags", "--abbrev=0", "--match", "release/MW-V*"], cwd);
  const commitsSince = lastTag ? gitCapture(["rev-list", `${lastTag}..HEAD`, "--count"], cwd) : "";

  const previewFix = bumpVersionState(snapshot.state, "fix");
  const previewMajor = bumpVersionState(snapshot.state, "major");
  const previewMinor = bumpVersionState(snapshot.state, "minor");

  console.log("");
  log(`当前版本：${productVersion}${lastTag ? `  ·  上次 tag：${lastTag}` : "  ·  暂无历史 tag"}`);
  if (lastTag && commitsSince && commitsSince !== "0") {
    log(`自 ${lastTag} 起有 ${commitsSince} 个新 commit`);
  }
  console.log("");
  console.log("  是否修改版本号？");
  console.log(`    [1] 不修改，直接用 ${productVersion} ${actionLabel}    ← 回车默认`);
  console.log(`    [2] fix   → ${previewFix.productVersion}（z + 1）`);
  console.log(`    [3] major → ${previewMajor.productVersion}（x + 1，y、z 归零）`);
  console.log(`    [4] minor → ${previewMinor.productVersion}（y + 1，z 归零）`);
  if (allowCustom) {
    console.log(`    [5] custom → 手工输入版本号（可回退到更早的版本）`);
  }
  console.log("");

  const prompt =
    ask ??
    (async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question(question);
      rl.close();
      return answer.trim();
    });

  const answer = await prompt("  > ");

  switch (answer) {
    case "":
    case "1":
      return { mode: "keep" };
    case "2":
      return { mode: "fix" };
    case "3":
      return { mode: "major" };
    case "4":
      return { mode: "minor" };
    case "5":
      if (allowCustom) {
        const custom = await askCustomProductVersion({ current: snapshot, ask: prompt, log });
        // 放弃 custom（直接回车）→ 回到菜单重新选。
        if (!custom) return askVersionMode({ cwd, snapshot, actionLabel, allowCustom, ask, log });
        return { mode: "custom", snapshot: custom };
      }
    // fallthrough
    default:
      log(`无法识别的输入「${answer}」，按不修改处理。`);
      return { mode: "keep" };
  }
}

/**
 * 执行 `pnpm bump:<mode>`（mode 不能是 keep）。
 * @param {"fix" | "major" | "minor"} mode
 * @param {{ cwd: string, dryRun?: boolean, log?: (msg: string) => void }} options
 */
export function runBump(mode, { cwd, dryRun = false, log = noop }) {
  if (dryRun) {
    log(`[dry-run] pnpm bump:${mode}`);
    return;
  }
  pnpmRun([`bump:${mode}`], cwd);
}

/**
 * 执行 `pnpm bump:set <productVersion> [--release-sequence=<n>]`（custom 模式）。
 * 不传 releaseSequence 时由 bump:set 自己按「当前 +1」算，与 parseCustomProductVersion 一致。
 * @param {string} productVersion
 * @param {{ cwd: string, dryRun?: boolean, log?: (msg: string) => void,
 *           releaseSequence?: number }} options
 */
export function runSetVersion(productVersion, { cwd, dryRun = false, log = noop, releaseSequence }) {
  const args = ["bump:set", productVersion];
  if (releaseSequence !== undefined) args.push(`--release-sequence=${releaseSequence}`);
  if (dryRun) {
    log(`[dry-run] pnpm ${args.join(" ")}`);
    return;
  }
  pnpmRun(args, cwd);
}

/**
 * 同步 lockfile 并把版本升级提交到本地（不 push）。
 * @param {string} productVersion
 * @param {{ cwd: string, dryRun?: boolean, log?: (msg: string) => void,
 *           success?: (msg: string) => void }} options
 */
export function commitVersionBump(productVersion, { cwd, dryRun = false, log = noop, success = noop }) {
  const message = bumpCommitMessage(productVersion);
  if (dryRun) {
    log(`[dry-run] pnpm ${["install", "--lockfile-only", ...registryArgs()].join(" ")}`);
    log(`[dry-run] git add ${[...VERSION_BUMP_FILES, LOCKFILE].join(" ")} && git commit -m "${message}"`);
    return message;
  }
  // 只有这一步会访问 npm 源（bump:* / bump:set 都是本地 node 脚本，不联网）。
  pnpmRun(["install", "--lockfile-only", ...registryArgs()], cwd);
  gitRun(["add", ...VERSION_BUMP_FILES, LOCKFILE], cwd);
  gitRun(["commit", "-m", message], cwd);
  success(`已提交版本升级 ${productVersion}（含 pnpm-lock.yaml；本地，未推送）`);
  return message;
}
