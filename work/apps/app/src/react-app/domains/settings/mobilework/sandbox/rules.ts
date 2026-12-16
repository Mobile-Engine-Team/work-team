/**
 * 沙箱名单路径的统一校验与展示口径（PRD 4.2 五条规则）：黑白名单共用一份实现。
 * 条目来源按 SDK 实际行为只认 user 可编辑（keepsLocked 同样锁定缺省与未知来源）。
 *
 * 两条口径以沙箱实际行为为准（Linux 版服务实测，见 2026-10-21 修复记录）：
 * 1. 录入校验按沙箱所在系统收窄：Windows 只收盘符或主目录变量开头、用反斜杠的写法，
 *    Linux 只收以正斜杠开头的绝对路径；另一种分隔符单独一档拒绝，提示指向正确写法。
 * 2. 比较（查重与父子嵌套）不看写法：分隔符统一折成正斜杠、按系统决定是否忽略大小写，
 *    与服务侧匹配前的归一同一口径 —— 同一路径的两种斜杠写法视为同一条目。
 */
import type {
  SandboxBlacklistDispositions,
  SandboxBlacklistDispositionsInput,
  SandboxPolicy,
  SandboxPolicyInput,
} from "@/app/lib/engine-sandbox"

export type SandboxPathSource = "builtin" | "user" | "server"

export type SandboxPathEntry = {
  path: string
  source?: SandboxPathSource
}

export type SandboxListKind = "blacklist" | "whitelist"

/** 沙箱所在系统：由策略里的 os 派生，决定录入写法与大小写口径。 */
export type SandboxPlatform = "windows" | "posix"

/** 单用户自建条目上限；内置与远端来源不占配额（PRD 4.2）。 */
export const SANDBOX_POLICY_USER_LIMIT = 200

/** 名单每页条数（PRD 4.2：滚动分页，每次 20 条）。 */
export const SANDBOX_POLICY_PAGE_SIZE = 20

/**
 * 4.1 固定策略：设置页不再暴露处置模式、审批超时与超时默认决策。
 * 启动时按这组值写回策略，旧策略的三项配置自动作废；黑白名单与分操作处置原样保留。
 */
export const SANDBOX_FIXED_POLICY = {
  controlMode: "ENFORCE",
  approvalTimeoutSeconds: 0,
  approvalTimeoutDecision: "DENY",
} as const satisfies Pick<SandboxPolicyInput, "controlMode" | "approvalTimeoutSeconds" | "approvalTimeoutDecision">

/** 分操作处置的界面档位：允许 / 询问 / 禁止；UNKNOWN 只用于回显，不允许保存。 */
export type SandboxBlacklistDispositionOption = "allow" | "ask" | "deny" | "unknown"
export type SandboxBlacklistDispositionDraft = {
  read: SandboxBlacklistDispositionOption
  write: SandboxBlacklistDispositionOption
  delete: SandboxBlacklistDispositionOption
  other: SandboxBlacklistDispositionOption
}
export type SandboxPathViolation =
  | "empty"
  | "format"
  | "separator"
  | "pattern"
  | "duplicate"
  | "nested_inside"
  | "nested_contains"
export type SandboxPathCheck =
  | { ok: true; path: string }
  | { ok: false; violation: "empty" | "format" | "separator" | "pattern" }
  | { ok: false; violation: "duplicate"; conflictList: SandboxListKind }
  | {
      ok: false
      violation: "nested_inside" | "nested_contains"
      conflictPath: string
      conflictList: SandboxListKind
    }

/** PRD：禁止 ; | & ` < > " ' 及 $()、${} 等表达式输入。 */
const FORBIDDEN_CHARACTERS = /[;|&`<>"']/
/** 命令表达式形态（$()、${}）；单独括号在合法路径里常见（如「目录 (备份)」），不拦。 */
const SHELL_EXPRESSION = /\$[({]/
const WILDCARD_CHARACTERS = /[*?]/
/** 根形态：比较时两种分隔符都认，录入校验再按平台收窄到一种。 */
const WINDOWS_DRIVE_ROOT = /^[A-Za-z]:[\\/]/
const WINDOWS_ENV_ROOT = /^%[^%\\/]+%[\\/]/
const POSIX_ROOT = /^\//

type CanonicalOptions = { homeDir?: string; platform: SandboxPlatform }

function hasDotSegment(value: string): boolean {
  return value
    .split(/[\\/]+/)
    .some((segment) => segment === "." || segment === "..")
}

/**
 * 录入写法校验：按沙箱所在系统只收一种分隔符。另一种分隔符单独给提示（separator），
 * 不说成「格式不正确」—— 用户需要知道的是该改成哪种写法，而不是路径本身有问题。
 */
function separatorViolation(value: string, platform: SandboxPlatform): "format" | "separator" | null {
  if (platform === "windows") {
    if (!WINDOWS_DRIVE_ROOT.test(value) && !WINDOWS_ENV_ROOT.test(value)) return "format"
    return value.includes("/") ? "separator" : null
  }
  if (!POSIX_ROOT.test(value)) return "format"
  return value.includes("\\") ? "separator" : null
}

/** 有明确根形态的写法才参与比较；认不出的（历史或服务端脏数据）跳过，不误判成重复或嵌套。 */
function hasComparableRoot(value: string): boolean {
  const trimmed = value.trim()
  return POSIX_ROOT.test(trimmed) || WINDOWS_DRIVE_ROOT.test(trimmed) || WINDOWS_ENV_ROOT.test(trimmed)
}

/**
 * 名单路径的唯一比较键，与服务侧匹配前的归一同一口径：反斜杠折成正斜杠、去掉结尾分隔符、
 * Windows 忽略大小写。根路径归一后是单个正斜杠，不能变成空串。
 */
function foldPath(value: string, platform: SandboxPlatform): string {
  const folded = value.trim().replaceAll("\\", "/").replace(/\/+$/, "")
  const kept = folded === "" ? "/" : folded
  return platform === "windows" ? kept.toLowerCase() : kept
}

/**
 * 内置/服务端条目会用 `~` 或 `%USERPROFILE%` 表示用户主目录；展开后才能与用户输入
 * 的绝对路径比较嵌套。其他环境变量无法在渲染层可靠解析，返回 null 表示这次不比较。
 */
function expandComparablePath(value: string, homeDir?: string): string | null {
  const trimmed = value.trim()
  const home = homeDir?.trim().replace(/[\\/]+$/, "")
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return home ? `${home}${trimmed.slice(1)}` : null
  }
  if (/^%USERPROFILE%(?=$|[\\/])/i.test(trimmed)) {
    return home ? `${home}${trimmed.slice("%USERPROFILE%".length)}` : null
  }
  if (/^%[^%\\/]+%[\\/]/.test(trimmed)) return null
  return trimmed
}

function canonicalPath(value: string, options: CanonicalOptions): string | null {
  const expanded = expandComparablePath(value, options.homeDir)
  return expanded === null ? null : foldPath(expanded, options.platform)
}

/** 展开不出来时（如其他环境变量根）退化为原字符串比较，仍做同样的折叠。 */
function rawCanonicalPath(value: string, options: CanonicalOptions): string | null {
  return hasComparableRoot(value) ? foldPath(value, options.platform) : null
}

/** 父子判定：父路径是根时看开头斜杠即可，否则要求边界处是分隔符（`/a/b` 与 `/a/bc` 不算嵌套）。 */
function isNestedPath(parent: string, child: string): boolean {
  if (parent === child) return false
  if (parent === "/") return child.startsWith("/")
  return child.startsWith(`${parent}/`)
}

export function isSandboxUserEntry(entry: SandboxPathEntry): boolean {
  return entry.source === "user"
}

export function countSandboxUserEntries(entries: readonly SandboxPathEntry[]): number {
  return entries.filter(isSandboxUserEntry).length
}

/** 黑名单命中判定的三态结论：判定不了时由调用方按「不自动放行」处理。 */
export type SandboxBlacklistVerdict = "hit" | "clear" | "unknown"

/**
 * 黑名单命中判定（沙箱审批自动结算的安全底线）：用户信任了目录，也不自动放行受保护路径
 * （`~/.ssh/`、`~/.git-credentials` 等，PRD 4.1 的强制审批档）。
 *
 * 条目可能是目录也可能是单个文件，都按「同一条路径或在它之下」判定；内置/服务端条目的
 * `~`、`%USERPROFILE%` 按 `homeDir` 展开后比较 —— 与录入校验、服务侧匹配前的归一同一口径。
 *
 * 判定不了时返回 `unknown`：路径形态认不出、条目里带渲染层解析不了的环境变量根、或没拿到
 * 主目录（`~` 展开不出来）。调用方按「不自动放行」处理，别把不确定当放行。
 */
export function sandboxBlacklistVerdict(
  path: string,
  entries: readonly SandboxPathEntry[],
  options: { homeDir?: string; platform: SandboxPlatform },
): SandboxBlacklistVerdict {
  const canonical: CanonicalOptions = { homeDir: options.homeDir, platform: options.platform }
  const target = canonicalPath(path, canonical) ?? rawCanonicalPath(path, canonical)
  if (target === null) return "unknown"
  let unknown = false
  for (const entry of entries) {
    // 条目里的 `~` / `%USERPROFILE%` 展开不出来（没拿到主目录），或用了渲染层解析不了的
    // 环境变量根：不按「比较不上就算放行」处理 —— 判不了就按未命中之外的未知算。
    if (expandComparablePath(entry.path, options.homeDir) === null) {
      unknown = true
      continue
    }
    const blocked = canonicalPath(entry.path, canonical)
    if (blocked === null) {
      unknown = true
      continue
    }
    if (blocked === target || isNestedPath(blocked, target)) return "hit"
  }
  return unknown ? "unknown" : "clear"
}

/**
 * 按 PRD 的校验顺序返回结论：空地址、特殊字符、非法路径模式（通配符与跳转段）、
 * 路径格式（按沙箱所在系统只收一种分隔符，另一种给 separator 提示），
 * 然后查重（本名单全部条目与另一名单全部条目；编辑既有条目时由调用方把自身从 sameList 移除），
 * 最后拒绝父子嵌套：同一名单与另一名单都查，内置/服务端的 `~` 条目按 `homeDir` 展开后比较。
 */
export function checkSandboxPath(
  raw: string,
  lists: {
    sameList: readonly SandboxPathEntry[]
    otherList: readonly SandboxPathEntry[]
    kind: SandboxListKind
    homeDir?: string
    platform: SandboxPlatform
  },
): SandboxPathCheck {
  const value = raw.trim()
  if (!value) return { ok: false, violation: "empty" }
  if (FORBIDDEN_CHARACTERS.test(value) || SHELL_EXPRESSION.test(value)) return { ok: false, violation: "format" }
  if (WILDCARD_CHARACTERS.test(value) || hasDotSegment(value)) return { ok: false, violation: "pattern" }
  const separator = separatorViolation(value, lists.platform)
  if (separator) return { ok: false, violation: separator }
  const options: CanonicalOptions = { homeDir: lists.homeDir, platform: lists.platform }
  const otherKind: SandboxListKind = lists.kind === "blacklist" ? "whitelist" : "blacklist"
  const entries = [
    ...lists.sameList.map((entry) => ({ entry, list: lists.kind })),
    ...lists.otherList.map((entry) => ({ entry, list: otherKind })),
  ]
  const nextPath = canonicalPath(value, options) ?? rawCanonicalPath(value, options)
  const duplicated = nextPath !== null
    ? entries.find(({ entry }) => {
        const existing = canonicalPath(entry.path, options) ?? rawCanonicalPath(entry.path, options)
        return existing !== null && existing === nextPath
      })
    : undefined
  if (duplicated) return { ok: false, violation: "duplicate", conflictList: duplicated.list }
  if (nextPath !== null) {
    for (const { entry, list } of entries) {
      const existing = canonicalPath(entry.path, options) ?? rawCanonicalPath(entry.path, options)
      if (existing === null || existing === nextPath) continue
      if (isNestedPath(existing, nextPath)) {
        return { ok: false, violation: "nested_inside", conflictPath: entry.path, conflictList: list }
      }
      if (isNestedPath(nextPath, existing)) {
        return { ok: false, violation: "nested_contains", conflictPath: entry.path, conflictList: list }
      }
    }
  }
  return { ok: true, path: value }
}

/** 保存前扫描出的一对冲突条目（重复或父子嵌套）。 */
export type SandboxConflictPair = {
  first: SandboxPathEntry
  firstList: SandboxListKind
  second: SandboxPathEntry
  secondList: SandboxListKind
}

type ScanInput = {
  blacklist: readonly SandboxPathEntry[]
  whitelist: readonly SandboxPathEntry[]
  homeDir?: string
  platform: SandboxPlatform
}

function scanEntries(input: ScanInput): { entry: SandboxPathEntry; list: SandboxListKind }[] {
  return [
    ...input.blacklist.map((entry) => ({ entry, list: "blacklist" as const })),
    ...input.whitelist.map((entry) => ({ entry, list: "whitelist" as const })),
  ]
}

function scanKeyOf(entry: SandboxPathEntry, options: CanonicalOptions): string | null {
  return canonicalPath(entry.path, options) ?? rawCanonicalPath(entry.path, options)
}

/**
 * 保存前扫描既有条目：找出第一对指向同一路径的条目（同一名单与跨名单都算），
 * 比较口径与录入校验一致 —— 历史数据里同一路径的两种斜杠写法在这里被认出来。
 * 只要有一方是用户条目，就说明用户可以调整；双方都是内置/服务端时不可编辑，不能因此把整页保存卡死。
 */
export function findSandboxDuplicatePair(input: ScanInput): SandboxConflictPair | null {
  const entries = scanEntries(input)
  const options: CanonicalOptions = { homeDir: input.homeDir, platform: input.platform }
  for (let index = 0; index < entries.length; index += 1) {
    const first = entries[index]
    const firstPath = scanKeyOf(first.entry, options)
    if (firstPath === null) continue
    for (let next = index + 1; next < entries.length; next += 1) {
      const second = entries[next]
      if (!isSandboxUserEntry(first.entry) && !isSandboxUserEntry(second.entry)) continue
      const secondPath = scanKeyOf(second.entry, options)
      if (secondPath === null || secondPath !== firstPath) continue
      return { first: first.entry, firstList: first.list, second: second.entry, secondList: second.list }
    }
  }
  return null
}

/**
 * 保存前扫描既有条目：只要有一方是用户条目，就说明用户可以调整；返回第一对父子路径。
 * 双方都是内置/服务端时不可编辑，不能因此把整页保存卡死。
 */
export function findSandboxNestedPair(input: ScanInput): SandboxConflictPair | null {
  const entries = scanEntries(input)
  const options: CanonicalOptions = { homeDir: input.homeDir, platform: input.platform }
  for (let index = 0; index < entries.length; index += 1) {
    const first = entries[index]
    const firstPath = scanKeyOf(first.entry, options)
    if (firstPath === null) continue
    for (let next = index + 1; next < entries.length; next += 1) {
      const second = entries[next]
      if (!isSandboxUserEntry(first.entry) && !isSandboxUserEntry(second.entry)) continue
      const secondPath = scanKeyOf(second.entry, options)
      if (secondPath === null || secondPath === firstPath) continue
      if (isNestedPath(firstPath, secondPath) || isNestedPath(secondPath, firstPath)) {
        return {
          first: first.entry,
          firstList: first.list,
          second: second.entry,
          secondList: second.list,
        }
      }
    }
  }
  return null
}

export function sameSandboxEntries(left: readonly SandboxPathEntry[], right: readonly SandboxPathEntry[]): boolean {
  if (left.length !== right.length) return false
  return left.every((entry, index) => {
    const other = right[index]
    return other !== undefined && entry.path === other.path && entry.source === other.source
  })
}

/** 把读回的四键处置转成界面档位；缺字段（旧引擎）返回 null，由页面提示不支持。 */
export function toBlacklistDispositionDraft(
  dispositions: SandboxBlacklistDispositions | undefined,
): SandboxBlacklistDispositionDraft | null {
  if (!dispositions) return null
  return {
    read: toReadDispositionOption(dispositions.read),
    write: toOtherDispositionOption(dispositions.write),
    delete: toOtherDispositionOption(dispositions.delete),
    other: toOtherDispositionOption(dispositions.other),
  }
}

export function toReadDispositionOption(
  value: SandboxBlacklistDispositions["read"],
): SandboxBlacklistDispositionOption {
  if (value === "UNKNOWN") return "unknown"
  if (value === "approve") return "ask"
  if (value === "deny") return "deny"
  return "allow"
}

export function toOtherDispositionOption(
  value: SandboxBlacklistDispositions["write"],
): SandboxBlacklistDispositionOption {
  if (value === "UNKNOWN") return "unknown"
  if (value === "approve") return "ask"
  if (value === "deny") return "deny"
  return "allow"
}

/** 界面“允许”在读取键映射 pass（放行不记日志），在写/删/其他键映射 allow（放行记日志）。 */
export function toReadDispositionInput(
  option: Exclude<SandboxBlacklistDispositionOption, "unknown">,
): SandboxBlacklistDispositionsInput["read"] {
  if (option === "ask") return "approve"
  if (option === "deny") return "deny"
  return "pass"
}

export function toOtherDispositionInput(
  option: Exclude<SandboxBlacklistDispositionOption, "unknown">,
): SandboxBlacklistDispositionsInput["write"] {
  if (option === "ask") return "approve"
  if (option === "deny") return "deny"
  return "allow"
}

/** 草稿转完整四键；任一键未知时返回 null，调用方拒绝保存。 */
export function toBlacklistDispositionInput(
  draft: SandboxBlacklistDispositionDraft,
): SandboxBlacklistDispositionsInput | null {
  if (
    draft.read === "unknown"
    || draft.write === "unknown"
    || draft.delete === "unknown"
    || draft.other === "unknown"
  ) {
    return null
  }
  return {
    read: toReadDispositionInput(draft.read),
    write: toOtherDispositionInput(draft.write),
    delete: toOtherDispositionInput(draft.delete),
    other: toOtherDispositionInput(draft.other),
  }
}

/**
 * 策略写入的公共构造：三个固定字段 + 当前名单。
 * 分操作处置只在传入时携带；启动写回默认策略时不传，SDK 会保留用户已配置的四键。
 */
export function toSandboxPolicyInput(
  policy: SandboxPolicy,
  blacklistDispositions?: SandboxBlacklistDispositionsInput,
): SandboxPolicyInput {
  return {
    ...SANDBOX_FIXED_POLICY,
    blacklist: policy.blacklist.map((entry) => ({ path: entry.path, source: entry.source })),
    whitelist: policy.whitelist.map((entry) => ({ path: entry.path, source: entry.source })),
    ...(blacklistDispositions ? { blacklistDispositions } : {}),
  }
}
