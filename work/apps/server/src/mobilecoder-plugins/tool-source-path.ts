/**
 * opencode 工具插件共享的路径解析。
 *
 * 两个入口，按场景选：
 * - `resolveSourcePath`：严格版，相对路径必须落在工作区根内，越界即抛错。
 * - `resolveInboxPath` / `resolveHealedInboxPath`：附件（上传文件）路径的容错解析——附件按
 *   PRD 决策 9 落在会话 CWD 之外，严格版会拒绝**正确**的标记路径。
 */

import { statSync } from "node:fs";
import { dirname, isAbsolute, parse, resolve, sep } from "node:path";

import { INBOX_REL_PREFIX } from "../workspace-runtime-dir.js";

export function resolveSourcePath(
  directory: string | undefined,
  worktree: string | undefined,
  input: string,
): string {
  if (isAbsolute(input)) return resolve(input);

  const root = (directory?.trim() || worktree?.trim() || "");
  if (!root) {
    throw new Error("无法解析相对路径：缺少工作区目录。");
  }
  const rootResolved = resolve(root);
  const candidate = resolve(rootResolved, input);
  if (candidate === rootResolved) {
    throw new Error(`路径必须指向文件：${input}`);
  }
  if (!candidate.startsWith(rootResolved + sep)) {
    throw new Error(`不允许越界的相对路径：${input}`);
  }
  return candidate;
}

/**
 * 「CWD 及其祖先」回溯的层数上限：时间目录会话的 inbox/附件都在上一层，一层足够，
 * 多留两级冗余。附件路径解析（{@link resolveInboxPath}）与入参自愈
 * （{@link resolveHealedInboxPath}）共用同一口径。
 */
const INBOX_MAX_ANCESTOR_DEPTH = 3;

/** 附件 inbox 的相对前缀 + 分隔符（由 workspace-runtime-dir.ts 的 SSOT 派生）。 */
const INBOX_MARKER = `${INBOX_REL_PREFIX}/`;

/**
 * 把「附件 inbox 形态」的输入解析成真实存在的绝对路径：`.mobilework/inbox/<sid>/<file>`
 * 的各种变体（原样、多带 `./`、丢掉 `../`、被模型拼成 `<CWD>/.mobilework/inbox/...` 的
 * 绝对路径）都重新锚到会话 CWD 或其祖先目录，命中真实文件才返回，否则 null。
 *
 * 为什么要它：时间目录会话（模型 CWD = `<容器>/<时间目录>`）的上传附件按 PRD 决策 9 落在
 * 父目录 `<容器>/.mobilework/inbox/<sid>/`，消息标记因此写作 `../.mobilework/inbox/<sid>/<file>`
 * ——它在 CWD 之外，被 `resolveSourcePath`（严格版）判为越界，`read_document` 曾因此拒绝
 * **正确**的路径（2026-09-14 实测：用户上传 PDF，模型照标记原样传路径，工具回
 * 「路径解析失败：不允许越界的相对路径」，模型只好 `cp` 到工作目录再解析）。
 *
 * 三条刻意的边界：
 * 1. **只认 inbox 后缀**：输入里必须出现完整的 `.mobilework/inbox/` 目录段，其余路径一律不
 *    碰（非 inbox 输入返回 null，调用方走自己原有的解析/报错）。通用「向祖先回溯同名文件」
 *    会把「文件确实不存在」也悄悄换成父目录里的同名文件；inbox 场景没有这种歧义——它就是
 *    被锚错了一层。
 * 2. **只认真实存在的文件**：候选逐个做存在性检查，一个都不存在就返回 null，由调用方如实
 *    报错，绝不猜路径。
 * 3. **后缀必须结构干净**：含 `.`/`..`/空段的后缀直接拒绝，候选永远落在锚点目录之内，
 *    本解析不会成为越权读文件的通道。
 *
 * @param input 模型给的路径（工作区相对、CWD 相对或绝对均可）。
 * @param anchors 候选锚点目录，按优先级排列（会话 CWD 在前）。非绝对路径与文件系统根本身
 *   被忽略——引擎对「不在 git 仓库里的目录」会报 worktree = `/`，拿它当锚点会拼出
 *   `/.mobilework/inbox/...`。
 * @param sessionId 会话 id；兜住「连 `<sid>` 段一起丢掉」的形态
 *   （`.mobilework/inbox/<file>` → `.mobilework/inbox/<sid>/<file>`）。
 * @returns 真实存在的绝对路径；不是 inbox 形态或找不到时返回 null。
 */
export function resolveInboxPath(
  input: string,
  anchors: ReadonlyArray<string | undefined>,
  sessionId?: string,
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const bases = inboxAnchorDirs(anchors);
  if (bases.length === 0) return null;

  const suffix = inboxSuffix(trimmed);
  if (suffix === null) return null;

  const sid = (sessionId ?? "").trim();
  const rest = suffix.slice(INBOX_MARKER.length);
  const forms = sid && !rest.startsWith(`${sid}/`) ? [suffix, `${INBOX_MARKER}${sid}/${rest}`] : [suffix];
  for (const form of forms) {
    for (const base of bases) {
      const candidate = resolve(base, form);
      if (isReadableFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * 附件 inbox 路径的**入参自愈**：在 {@link resolveInboxPath} 之上加一条「原路径本来就能读就
 * 不动」的克制规则。给 `tool.execute.before` 用——它作用于模型给**所有**工具的入参，改写面越小
 * 越好：模型偶尔把正确路径写成 `<CWD>/.mobilework/inbox/<sid>/<file>`（丢掉 `../`）时，
 * 内置 `read` 会直接报 `File not found`，模型再靠 bash `find /` 自救，白跑一轮还留下一个报错
 * 工具卡（2026-09-14 实证）。原路径可读时（含正确的 `../...` 形态）一律不碰。
 *
 * 注意与 {@link resolveInboxPath} 的分工：读取类工具自己解析路径（`read_document`）时用前者
 * ——它必须接受「真实存在但在 CWD 之外」的标记原样路径；hook 用后者——它不该也没必要碰任何
 * 本来就正常的调用。
 */
export function resolveHealedInboxPath(
  input: string,
  anchors: ReadonlyArray<string | undefined>,
  sessionId?: string,
): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const base = inboxAnchorDirs(anchors).at(0);
  if (base === undefined) return null;
  // 原参数可读 → 不动：正常路径零改动，也不掩盖真实的「文件不存在」。
  if (isReadableFile(isAbsolute(trimmed) ? resolve(trimmed) : resolve(base, trimmed))) return null;
  return resolveInboxPath(trimmed, anchors, sessionId);
}

/** 锚点目录列表：去重保序，每个锚点连同其至多 {@link INBOX_MAX_ANCESTOR_DEPTH} 级祖先。 */
function inboxAnchorDirs(anchors: ReadonlyArray<string | undefined>): string[] {
  const dirs: string[] = [];
  for (const anchor of anchors) {
    const trimmed = anchor?.trim() ?? "";
    if (!trimmed || !isAbsolute(trimmed)) continue;
    let current = resolve(trimmed);
    for (let depth = 0; depth <= INBOX_MAX_ANCESTOR_DEPTH; depth += 1) {
      const parent = dirname(current);
      if (current !== parse(current).root && !dirs.includes(current)) dirs.push(current);
      if (parent === current) break;
      current = parent;
    }
  }
  return dirs;
}

/** 取出输入里 `.mobilework/inbox/` 起（含）的后缀；不是 inbox 路径或结构不干净时返回 null。 */
function inboxSuffix(input: string): string | null {
  const normalized = input.replace(/\\/g, "/");
  let index = normalized.lastIndexOf(INBOX_MARKER);
  while (index > 0 && normalized[index - 1] !== "/") {
    index = normalized.lastIndexOf(INBOX_MARKER, index - 1);
  }
  if (index < 0) return null;
  const suffix = normalized.slice(index);
  // 形如 `.mobilework/inbox/[<sid>/]<file>`：至少 3 段（<sid> 段可能被模型丢掉，由
  // resolveHealedInboxPath 按会话补齐），且每段都是干净的目录名。
  const parts = suffix.split("/");
  if (parts.length < 3) return null;
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  return suffix;
}

function isReadableFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
