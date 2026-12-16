#!/usr/bin/env node
/**
 * one-click-release — MobileWork 一键发版（跨平台核心，三个平台的入口脚本都调它）
 *
 * 基线分支（默认常为 main，也可交互选择任意本地分支）不接受直推，所以本脚本**从基线切一条
 * version/<版本号> 分支**把改动放上去推走，由你自己开 PR 合回基线。干这么几件事：
 *   1. 选版本模式：keep | fix | major | minor —— 与 .github/workflows/build-desktop-release.yml
 *      的 version_mode 选项一一对应（keep = 不改版本号）；另有仅本脚本支持的 custom：
 *      手工输入任意合法版本号，用于选错版本后回退。custom 不改 releaseSequence 的递增规则：
 *      默认取当前 +1，交互时提示并可输入更大的整数覆盖；--set-version 非交互时直接用 +1。
 *   2. 从所选基线分支切出 version/<版本号> 分支，在它上面改版本号：`pnpm bump:<mode>`（custom 走
 *      `pnpm bump:set <版本>`）改 constants.json + 5 个 package.json，`pnpm install --lockfile-only`
 *      同步锁文件（走国内 npm 源，见 lib/release-bump.mjs 的 DEFAULT_NPM_REGISTRY），一起提交。
 *   3. 打 tag：tag 名就是 productVersion，例如 MW-V1.0.1。
 *      （打包用的构建戳 tag 是另一套：release/{版本}-{时间戳}-{sha}，由 build-stamp.mjs 生成。）
 *   4. 推送：推之前一定会问推给谁——即使只有一个 remote 也要确认；多 remote 可单选 / 多选 / 全部。
 *      **只推 version/ 分支和 tag，绝不推基线分支。**
 *
 * keep 模式没有版本改动，也就没有 PR 可开：不建分支，只打 tag、推 tag。
 *
 * 平台入口：
 *   macOS / Linux   scripts/release/one-click-release.sh
 *   Windows(cmd)    scripts\release\one-click-release.cmd
 *   Windows(PS)     scripts\release\one-click-release.ps1
 *   任意平台        pnpm release:one-click
 *
 * 参数（不带参数时全程交互）：
 *   --version-mode=keep|fix|major|minor  非交互指定版本模式
 *   --set-version=MW-V1.0.1              非交互指定版本号（等价于 custom 模式）
 *   --remote=origin[,gitee] | --remote=all  非交互指定推送目标（非交互模式下必填）
 *   --base-branch=main                   非交互指定发版基线分支（默认交互列出本地分支供选择）
 *   --branch=version/xxx                 自定义发版分支名（默认 version/<版本号>）
 *   --no-tag                             只推分支不打 tag（squash / rebase 合并会重写 sha，让 tag
 *                                        落在被丢弃的 commit 上；这类合并方式下用它，合并后手工打）
 *   --force                              同名 tag / 分支已存在时覆盖（本地重建 + 远端强推）
 *   --yes / -y                           跳过最终确认
 *   --dry-run                            只打印将要执行的动作，不改任何东西
 *
 * 版本升级 / commit / 版本号校验的实现复用 scripts/lib/release-bump.mjs（与 build-stamp 同源）。
 */
import { createInterface } from "node:readline/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { bumpVersionState, loadVersionSnapshot } from "../lib/mobilework-version.mjs";
import {
  askVersionMode,
  commitVersionBump,
  gitCapture,
  gitRun,
  parseCustomProductVersion,
  runBump,
  runSetVersion,
  VERSION_MODES,
} from "../lib/release-bump.mjs";

/** 发版改动落在 version/<版本号> 分支，由人开 PR 合回基线分支。 */
const VERSION_BRANCH_PREFIX = "version/";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const constantsPath = resolve(root, "constants.json");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const assumeYes = args.includes("--yes") || args.includes("-y");
const forceArg = args.includes("--force");
const noTagArg = args.includes("--no-tag");
const valueOf = (name) => args.find((a) => a.startsWith(`${name}=`))?.slice(name.length + 1);
const versionModeArg = valueOf("--version-mode");
const setVersionArg = valueOf("--set-version");
const remoteArg = valueOf("--remote");
const baseBranchArg = valueOf("--base-branch");
const branchArg = valueOf("--branch");

const isCi = process.env.CI === "true" || process.env.CI === "1";
const interactive = !isCi && Boolean(process.stdin.isTTY);

const log = (msg) => console.log(`  ${msg}`);
const heading = (msg) => console.log(`\n▸ ${msg}`);
const success = (msg) => console.log(`  ✓ ${msg}`);
const warn = (msg) => console.log(`  ⚠ ${msg}`);
const fail = (msg) => {
  console.error(`\n  ✗ ${msg}\n`);
  process.exit(1);
};

const ask = async (question) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer.trim();
};

const isCancel = (answer) => /^(q|quit|n|no)$/i.test(answer);

// ── 1. 工作区 ───────────────────────────────────────────────────────
const currentBranch = () => gitCapture(["rev-parse", "--abbrev-ref", "HEAD"], root);

const checkGitState = () => {
  heading("检查 git 状态");

  const insideRepo = gitCapture(["rev-parse", "--is-inside-work-tree"], root);
  if (insideRepo !== "true") fail(`${root} 不是 git 仓库。`);

  const branch = currentBranch();
  if (branch && branch !== "HEAD") {
    success(`当前分支 ${branch}`);
  } else {
    warn("当前处于 detached HEAD，稍后需选择一个本地分支作为发版基线。");
  }

  // 只卡「已跟踪文件的改动」：脚本只会 commit bump 涉及的那几个文件，
  // 未跟踪文件不会被带进 release commit，提示一下即可。
  const trackedDirty = gitCapture(["status", "--porcelain", "--untracked-files=no"], root);
  if (trackedDirty) {
    fail(`工作区有未提交改动，先提交或 stash 再发版：\n${trackedDirty}`);
  }
  const untracked = gitCapture(["ls-files", "--others", "--exclude-standard"], root);
  if (untracked) {
    warn(`有 ${untracked.split("\n").length} 个未跟踪文件（不会进入发版 commit）。`);
  }
  success("工作区干净");
};

// ── 1b. 选择发版基线分支 ────────────────────────────────────────────
const listLocalBranches = () => {
  const branches = gitCapture(["for-each-ref", "refs/heads", "--format=%(refname:short)"], root)
    .split("\n")
    .map((name) => name.trim())
    .filter(Boolean);
  if (branches.length === 0) fail("本地没有任何分支，无法发版。");
  return branches;
};

const askBaseBranch = async (branches, activeBranch) => {
  const activeIndex = activeBranch && activeBranch !== "HEAD" ? branches.indexOf(activeBranch) : -1;
  const defaultIndex = activeIndex >= 0 ? activeIndex : 0;

  console.log("");
  log("发版将从所选基线分支切出 version/<版本号>；脚本不会推送基线分支本身。");
  console.log("");
  branches.forEach((name, index) => {
    const markers = [];
    if (index === activeIndex) markers.push("当前");
    if (index === defaultIndex) markers.push("回车默认");
    const suffix = markers.length > 0 ? `    ← ${markers.join("，")}` : "";
    console.log(`    [${index + 1}] ${name}${suffix}`);
  });
  console.log(`    输入 q 取消发版`);
  console.log("");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const answer = await ask("  > ");
    if (isCancel(answer)) fail("已取消（尚未做任何改动）。");
    if (answer === "") return branches[defaultIndex];
    const picked = Number(answer);
    if (Number.isInteger(picked) && picked >= 1 && picked <= branches.length) {
      return branches[picked - 1];
    }
    log(`无法识别的输入「${answer}」，请输入 1-${branches.length} 之间的编号。`);
  }
  fail("连续 3 次输入无效，已放弃发版（尚未做任何改动）。");
};

const switchToBaseBranch = (baseBranch) => {
  const activeBranch = currentBranch();
  if (activeBranch === baseBranch) {
    success(`基线分支 ${baseBranch}`);
    return;
  }
  heading(`切换到基线分支 ${baseBranch}`);
  if (dryRun) {
    log(`[dry-run] git switch ${baseBranch}`);
  } else {
    gitRun(["switch", baseBranch], root);
    success(`已切换到 ${baseBranch}`);
  }
};

const resolveBaseBranch = async () => {
  heading("选择发版基线分支");
  const branches = listLocalBranches();
  const activeBranch = currentBranch();

  if (baseBranchArg) {
    if (!branches.includes(baseBranchArg)) {
      fail(
        `--base-branch=${baseBranchArg} 在本地不存在（本地有：${branches.join(", ")}）。`,
      );
    }
    success(`--base-branch 指定：${baseBranchArg}`);
    switchToBaseBranch(baseBranchArg);
    return baseBranchArg;
  }

  if (!interactive) {
    if (activeBranch && activeBranch !== "HEAD" && branches.includes(activeBranch)) {
      success(`非交互模式未指定 --base-branch，使用当前分支 ${activeBranch}`);
      return activeBranch;
    }
    fail(
      `非交互模式必须显式指定发版基线分支（本地有：${branches.join(", ")}）：\n` +
        `    --base-branch=${branches[0]}`,
    );
  }

  const picked = await askBaseBranch(branches, activeBranch);
  success(`基线分支：${picked}`);
  switchToBaseBranch(picked);
  return picked;
};

// ── 2. 选 remote（单个 remote 也要确认，不自动用） ───────────────────
const listRemotes = () => {
  const remotes = gitCapture(["remote"], root).split("\n").map((r) => r.trim()).filter(Boolean);
  if (remotes.length === 0) fail("本地没有配置任何 remote，无法推送。");
  return remotes;
};

const describeRemote = (name) => gitCapture(["remote", "get-url", name], root) || "(无 URL)";

/** GitHub remote → 开 PR 的链接；其它托管返回 null。 */
const pullRequestUrl = (remote, branch, baseBranch) => {
  const url = describeRemote(remote);
  const match = url.match(/github\.com[:/](.+?)(?:\.git)?$/);
  if (!match) return null;
  return `https://github.com/${match[1]}/compare/${baseBranch}...${branch}?expand=1`;
};

const parseRemoteArg = (raw, remotes) => {
  if (raw === "all") return remotes;
  const picked = raw.split(",").map((r) => r.trim()).filter(Boolean);
  const unknown = picked.filter((r) => !remotes.includes(r));
  if (unknown.length > 0) {
    fail(`--remote 里有不存在的 remote：${unknown.join(", ")}（本地有：${remotes.join(", ")}）`);
  }
  if (picked.length === 0) fail("--remote 不能为空。");
  return picked;
};

const askRemotes = async (remotes) => {
  const single = remotes.length === 1;
  const allOption = remotes.length + 1;

  console.log("");
  log(`发版分支和 tag 要推到哪里？`);
  console.log("");
  remotes.forEach((name, index) => {
    const suffix = single ? "    ← 回车默认" : "";
    console.log(`    [${index + 1}] ${name}  ${describeRemote(name)}${suffix}`);
  });
  if (!single) {
    console.log(`    [${allOption}] 全部（${remotes.join(" + ")}）`);
    console.log(`    也可以输入多个编号，如 1,2`);
  }
  console.log(`    输入 q 取消发版`);
  console.log("");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const answer = await ask("  > ");
    if (isCancel(answer)) fail("已取消（尚未做任何改动）。");
    // 只有一个 remote 时允许回车确认；多个 remote 必须明确选，避免手滑推错地方。
    if (answer === "" && single) return remotes;
    if (!single && answer === String(allOption)) return remotes;
    const picked = answer
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => Number(part));
    const valid =
      picked.length > 0 && picked.every((n) => Number.isInteger(n) && n >= 1 && n <= remotes.length);
    if (valid) return [...new Set(picked)].map((n) => remotes[n - 1]);
    log(`无法识别的输入「${answer}」，请输入 1-${single ? 1 : allOption} 之间的编号。`);
  }
  fail("连续 3 次输入无效，已放弃发版（尚未做任何改动）。");
};

const resolveRemotes = async () => {
  heading("选择推送目标");
  const remotes = listRemotes();
  if (remoteArg) {
    const picked = parseRemoteArg(remoteArg, remotes);
    success(`--remote 指定：${picked.join(", ")}`);
    return picked;
  }
  if (!interactive) {
    fail(
      `非交互模式必须显式指定推送目标（本地有：${remotes.join(", ")}）：\n` +
        `    --remote=${remotes[0]}   或   --remote=all`,
    );
  }
  const picked = await askRemotes(remotes);
  success(`将推送到：${picked.join(", ")}`);
  return picked;
};

// ── 3. 与 remote 对齐 ───────────────────────────────────────────────
const checkUpToDate = (remotes, baseBranch) => {
  heading(`确认本地 ${baseBranch} 不落后于 remote`);
  for (const remote of remotes) {
    // fetch 失败（remote 上没有该分支 / 网络不通）时 FETCH_HEAD 可能是上一次的旧值，
    // 所以先看 fetch 本身成没成功，再读 FETCH_HEAD。
    let fetched = true;
    try {
      gitRun(["fetch", remote, baseBranch], root);
    } catch {
      fetched = false;
    }
    const remoteHead = fetched
      ? gitCapture(["rev-parse", "--verify", "--quiet", "FETCH_HEAD"], root)
      : "";
    if (!remoteHead) {
      warn(`${remote} 上取不到 ${baseBranch}（分支不存在或 fetch 失败），跳过对齐检查。`);
      continue;
    }
    const behind = gitCapture(["rev-list", "--count", `HEAD..${remoteHead}`], root);
    const ahead = gitCapture(["rev-list", "--count", `${remoteHead}..HEAD`], root);
    if (behind && behind !== "0") {
      fail(
        `本地 ${baseBranch} 落后 ${remote}/${baseBranch} ${behind} 个 commit，先同步再发版：\n` +
          `    git pull --rebase ${remote} ${baseBranch}`,
      );
    }
    if (ahead && ahead !== "0") {
      warn(
        `本地 ${baseBranch} 领先 ${remote}/${baseBranch} ${ahead} 个 commit —— ` +
          `这些 commit 会一并进入发版分支。`,
      );
    }
    success(`${remote}/${baseBranch}：未落后`);
  }
};

// ── 4. 版本模式（含 custom） ────────────────────────────────────────
/**
 * @returns {Promise<{ mode: string, target: import("../lib/mobilework-version.mjs").VersionSnapshot }>}
 * target = 执行完这一步之后应该达到的版本快照。
 */
const resolveVersion = async (snapshot) => {
  heading("选择版本模式");

  if (setVersionArg) {
    if (versionModeArg && versionModeArg !== "custom") {
      fail(`--set-version 与 --version-mode=${versionModeArg} 冲突，二选一。`);
    }
    // 非交互没有确认环节：序号按默认规则取当前 +1（可交互时由 askCustomProductVersion 询问）。
    const parsed = parseCustomProductVersion(setVersionArg, snapshot);
    if (!parsed.ok) fail(`--set-version=${setVersionArg} 不合法：${parsed.reason}`);
    if (parsed.snapshot.productVersion === snapshot.productVersion) {
      success(`--set-version 与当前版本相同（${snapshot.productVersion}），按 keep 处理`);
      return { mode: "keep", target: snapshot };
    }
    success(
      `--set-version 指定：${snapshot.productVersion} → ${parsed.snapshot.productVersion}` +
        `（releaseSequence ${snapshot.state.releaseSequence} → ${parsed.snapshot.state.releaseSequence}）`,
    );
    return { mode: "custom", target: parsed.snapshot };
  }

  if (versionModeArg) {
    if (versionModeArg === "custom") {
      fail("--version-mode=custom 需要配合 --set-version=<版本号> 使用。");
    }
    if (!VERSION_MODES.includes(versionModeArg)) {
      fail(`未知的 --version-mode：${versionModeArg}（应为 ${VERSION_MODES.join("|")}|custom）`);
    }
    success(`--version-mode 指定：${versionModeArg}`);
    return {
      mode: versionModeArg,
      target: versionModeArg === "keep" ? snapshot : bumpVersionState(snapshot.state, versionModeArg),
    };
  }

  if (!interactive) {
    warn("非交互模式且未指定 --version-mode，按 keep（不改版本号）处理。");
    return { mode: "keep", target: snapshot };
  }

  const answer = await askVersionMode({
    cwd: root,
    snapshot,
    actionLabel: "发版",
    allowCustom: true,
    ask,
    log,
  });
  if (answer.mode === "custom") return { mode: "custom", target: answer.snapshot };
  return {
    mode: answer.mode,
    target: answer.mode === "keep" ? snapshot : bumpVersionState(snapshot.state, answer.mode),
  };
};

// ── 5. 确认 ─────────────────────────────────────────────────────────
const confirmPlan = async ({ mode, snapshot, target, branch, tagName, remotes, baseBranch }) => {
  heading("发版计划");
  log(`基线：    ${baseBranch}（脚本不会往基线分支推任何东西）`);
  log(
    mode === "keep"
      ? `版本：    ${snapshot.productVersion}（keep，不改版本号 → 无 commit、无发版分支、无 PR）`
      : `版本：    ${snapshot.productVersion} → ${target.productVersion}（${mode}，semver ${snapshot.semverVersion} → ${target.semverVersion}）`,
  );
  log(branch ? `发版分支：${branch}（新建，推走后由你开 PR 合回 ${baseBranch}）` : `发版分支：无`);
  log(tagName ? `tag：     ${tagName}` : `tag：     不打（--no-tag）`);
  log(`推送：    ${remotes.join(", ")}`);
  if (dryRun) log("模式：    DRY RUN（不会改动任何东西）");

  if (assumeYes || !interactive || dryRun) return;
  const answer = await ask("\n  确认执行？[y/N] ");
  if (!/^(y|yes)$/i.test(answer)) fail("已取消（尚未做任何改动）。");
};

// ── 6. 同名 ref 冲突（tag 名 = 版本号、分支名 = version/版本号，都可能撞） ──
/**
 * @param {{ kind: string, ref: string, localRef: string, remotes: string[] }} target
 * @returns {Promise<boolean>} 是否覆盖已存在的同名 ref
 */
const resolveRefConflict = async ({ kind, ref, localRef, remotes }) => {
  const localSha = gitCapture(["rev-parse", "-q", "--verify", localRef], root);
  const remotesWithRef = remotes.filter((remote) =>
    Boolean(gitCapture(["ls-remote", remote, localRef], root)),
  );
  if (!localSha && remotesWithRef.length === 0) return false;

  const where = [
    localSha ? `本地（指向 ${gitCapture(["rev-parse", "--short", `${localRef}^{commit}`], root)}）` : "",
    remotesWithRef.length > 0 ? `远端 ${remotesWithRef.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join(" + ");

  warn(`${kind} ${ref} 已存在：${where}`);
  if (forceArg) {
    log("--force：覆盖它（本地重建 + 远端强推）。");
    return true;
  }
  if (!interactive) {
    fail(`同名${kind}已存在。要覆盖请加 --force，或换一个版本号（--set-version=<版本>）。`);
  }
  console.log("");
  console.log("    [1] 中止发版    ← 回车默认");
  console.log(`    [2] 覆盖 ${ref}（本地重建 + 远端强推，原有指向会被改写）`);
  console.log("");
  const answer = await ask("  > ");
  if (answer !== "2") fail("已中止（尚未做任何改动）。");
  return true;
};

// ── 7. 推送（只推发版分支和 tag，永远不碰基线分支） ─────────────────
const pushAll = ({ remotes, branch, tagName, forceBranch, forceTag }) => {
  heading("推送");
  const refspecs = [];
  if (branch) {
    refspecs.push({
      label: branch,
      spec: forceBranch ? `+HEAD:refs/heads/${branch}` : `HEAD:refs/heads/${branch}`,
    });
  }
  if (tagName) {
    refspecs.push({
      label: tagName,
      spec: forceTag ? `+refs/tags/${tagName}:refs/tags/${tagName}` : `refs/tags/${tagName}`,
    });
  }

  const failures = [];
  for (const remote of remotes) {
    for (const { label, spec } of refspecs) {
      if (dryRun) {
        log(`[dry-run] git push ${remote} ${spec}`);
        continue;
      }
      try {
        gitRun(["push", remote, spec], root);
        success(`${remote}：${label} 已推送`);
      } catch (err) {
        failures.push({ remote, label, spec });
        console.error(`  ✗ ${remote}：${label} 推送失败\n${err.message}`);
      }
    }
  }
  return failures;
};

// ── main ────────────────────────────────────────────────────────────
const main = async () => {
  heading("MobileWork 一键发版");

  checkGitState();
  const baseBranch = await resolveBaseBranch();
  const remotes = await resolveRemotes();
  checkUpToDate(remotes, baseBranch);

  let snapshot = await loadVersionSnapshot(constantsPath);
  const { mode, target } = await resolveVersion(snapshot);

  // keep 模式没有版本改动 → 没有可合回基线的东西，只打/推 tag。
  const branch = mode === "keep" ? null : branchArg || `${VERSION_BRANCH_PREFIX}${target.productVersion}`;
  const tagName = noTagArg ? null : target.productVersion;
  if (!branch && !tagName) {
    fail("keep 模式 + --no-tag 等于什么都不做：要么换个版本模式，要么去掉 --no-tag。");
  }

  await confirmPlan({ mode, snapshot, target, branch, tagName, remotes, baseBranch });

  const forceBranch = branch
    ? await resolveRefConflict({
        kind: "分支",
        ref: branch,
        localRef: `refs/heads/${branch}`,
        remotes,
      })
    : false;
  const forceTag = tagName
    ? await resolveRefConflict({
        kind: "tag",
        ref: tagName,
        localRef: `refs/tags/${tagName}`,
        remotes,
      })
    : false;

  // 先切分支再改文件：本地基线分支始终停在 remote 对齐后的 HEAD，不会出现推不上去的本地提交。
  if (branch) {
    heading(`创建发版分支 ${branch}`);
    if (dryRun) {
      log(`[dry-run] git switch -c ${branch}`);
    } else {
      gitRun(["switch", forceBranch ? "-C" : "-c", branch], root);
      success(`已从 ${baseBranch} 切出 ${branch}`);
    }
  }

  if (mode === "keep") {
    heading("版本号");
    success(`沿用当前版本 ${snapshot.productVersion}（无 release commit）`);
  } else {
    heading(`设置版本（${mode} → ${target.productVersion}，semver ${target.semverVersion}）`);
    if (mode === "custom") {
      // custom 的序号由使用者确认过，必须原样传给 bump:set，否则会被它按「当前 +1」重算。
      runSetVersion(target.productVersion, {
        cwd: root,
        dryRun,
        log,
        releaseSequence: target.state.releaseSequence,
      });
    } else {
      runBump(mode, { cwd: root, dryRun, log });
    }
    // dry-run 下 constants.json 没被改，直接沿用算好的目标快照。
    snapshot = dryRun ? target : await loadVersionSnapshot(constantsPath);
    if (
      snapshot.productVersion !== target.productVersion ||
      snapshot.state.releaseSequence !== target.state.releaseSequence
    ) {
      fail(
        `版本号落地结果与计划不符：期望 ${target.productVersion}（semver ${target.semverVersion}），` +
          `实际 ${snapshot.productVersion}（semver ${snapshot.semverVersion}）。\n` +
          `    工作区已被 bump 改动，请人工检查后再发版（git status / git diff）。`,
      );
    }
    commitVersionBump(snapshot.productVersion, { cwd: root, dryRun, log, success });
    success(`版本号现在是 ${snapshot.productVersion}`);
  }

  if (tagName) {
    heading("创建 tag");
    const tagMessage = `MobileWork release ${snapshot.productVersion}`;
    if (dryRun) {
      log(`[dry-run] git tag ${forceTag ? "-f " : ""}-a ${tagName} -m "${tagMessage}"`);
    } else {
      gitRun(["tag", ...(forceTag ? ["-f"] : []), "-a", tagName, "-m", tagMessage], root);
      success(`${forceTag ? "已覆盖" : "已创建"} ${tagName}`);
    }
  }

  const failures = pushAll({ remotes, branch, tagName, forceBranch, forceTag });

  console.log("\n" + "─".repeat(60));
  console.log(`  版本：    ${snapshot.productVersion}`);
  console.log(`  发版分支：${branch ?? "无（keep 模式）"}`);
  console.log(`  tag：     ${tagName ?? "无（--no-tag）"}`);
  console.log(`  推送：    ${failures.length === 0 ? remotes.join(", ") : "部分失败，见上方日志"}`);
  if (dryRun) console.log("  模式：    DRY RUN（未建分支 / 未改版本号 / 未提交 / 未打 tag / 未推送）");
  console.log("─".repeat(60));

  if (failures.length > 0) {
    console.log("");
    console.log("  推送失败的目标：");
    for (const item of failures) console.log(`    - ${item.remote} → ${item.label}`);
    console.log("");
    console.log("  处理完 remote 问题后可以只补推：");
    for (const item of failures) console.log(`    git push ${item.remote} ${item.spec}`);
    console.log("");
    console.log("  想彻底撤销本地改动：");
    if (tagName) console.log(`    git tag -d ${tagName}`);
    if (branch) console.log(`    git switch ${baseBranch} && git branch -D ${branch}`);
    console.log("");
    process.exit(1);
  }

  if (!dryRun) {
    console.log("");
    if (branch) {
      console.log(`  下一步①：开 PR 把 ${branch} 合回 ${baseBranch}`);
      for (const remote of remotes) {
        const url = pullRequestUrl(remote, branch, baseBranch);
        if (url) console.log(`    ${remote}: ${url}`);
      }
      if (tagName) {
        console.log(`    注意：tag ${tagName} 指向发版分支上的这个 commit。fast-forward / 常规合并不改 sha，`);
        console.log(`          tag 会留在 ${baseBranch} 的历史里；squash / rebase 合并会重写 sha，tag 就落在被丢弃的`);
        console.log(`          commit 上（这两种合并方式下发版请加 --no-tag，合并后再手工打）。`);
      }
      console.log(`  下一步②：GitHub Actions → Build desktop release`);
      console.log(`    ref = ${branch}（或合并后用 ${baseBranch}）    version_mode = keep（版本号已经由本脚本定好）`);
    } else {
      console.log("  下一步：GitHub Actions → Build desktop release");
      console.log(`    ref = ${baseBranch}    version_mode = keep（版本号已经由本脚本定好）`);
    }
    console.log("    build_env 按需选 prod / uat / both");
    if (branch) console.log(`\n  当前工作区已经在 ${branch} 上；回基线：git switch ${baseBranch}`);
  }
  console.log("");
};

main().catch((err) => {
  fail(err instanceof Error ? err.message : String(err));
});
