// 内部会话（程序生成内容的会话）的会话级标记 —— **单一实现**。
//
// 为什么是 `.mjs` 而不是 `.ts`：本文件被三方共享，其中一方（apps/server，tsc
// 编译、rootDir 限制在 apps/server/src）只能消费带 `.d.ts` 的普通 JS。渲染层
// （打标记、过滤隐藏）与 opencode 插件（判 MAF 豁免）从 `@openwork/maf-shield`
// 根入口取，服务端从 `@openwork/maf-shield/internal-session` 子路径取同一份实现。
//
// 目前两种内部会话：
//   - memory（「对话记忆」整理会话，渲染层 conversation-memory.ts 创建）：内部
//     实现细节，不该出现在左侧栏任务列表，也不该过 MAF 送检（整份对话转写送检
//     既消耗配额，输入被拦会让记忆生成失败、输出兜底被拦会把拒答话术写进记忆
//     文档）；
//   - knowledge-ingest（知识库摄入会话，server 侧 knowledge-conversion-service.ts
//     创建）：内容是程序拼接的固定摄入指令模板，不是用户手打文本，按「role=user
//     只送手打文本」的口径整体豁免送检；它不需要隐藏，左侧栏仍只过滤 memory。
//
// 机制：opencode v2 API 的 session.create / session.update 支持持久化的
// `metadata: { [key: string]: unknown }`（已实测 1.16.2 生产 sidecar 与
// 1.17.18 dev 引擎：create/get/list 均原样带回，且 session.update 是合并语义，
// 引擎自动改 title 不会擦除 metadata）。创建时写入本标记后：
//   - MAF 插件在 chat.message 时回查一次 session.metadata，命中即豁免整个会话
//     的全部送检（opencode-plugin.ts）；
//   - 左侧栏按 session.metadata 过滤隐藏（conversation-memory.ts 的
//     isHiddenMemorySession 谓词，与渲染层 localStorage id 名单取并集——
//     名单兜住本标记引入前的旧残留与「只有 sessionID」的场景）。
// metadata 只能经 API 写入，桌面 UI 没有编辑入口，不存在「改个会话名就绕过
// MAF / 被隐藏」的路径。
//
// 另有一个与「内部会话」绑定的请求级契约在同一份文件里：**会话目录来源头**
// （SESSION_DIRECTORY_SOURCE_HEADER / allowsSessionDirectoryReuse）。内部会话
// 可以复用来源会话的目录（它没有任何产物，不需要独立产物目录），普通会话一律
// 各拿一个独立目录 —— 这个闸门必须与标记同源，否则两边会漂移。

/** session.metadata 里标记内部会话的键。 */
export const INTERNAL_SESSION_METADATA_KEY = "mobilework.internal";

/**
 * 创建内部会话时随 `session.create` 携带「复用该会话目录」的请求头（值为来源
 * 会话 id）。只有内部会话允许设置它——服务端按 metadata 复核，见
 * allowsSessionDirectoryReuse。
 */
export const SESSION_DIRECTORY_SOURCE_HEADER = "x-mw-session-directory-source";

const INTERNAL_SESSION_KINDS = ["memory", "knowledge-ingest"];

/** 创建内部会话时写入 session.metadata 的标记对象。 */
export function internalSessionMetadata(kind) {
  return { [INTERNAL_SESSION_METADATA_KEY]: kind };
}

/** 从 session.metadata 读出内部会话种类；非内部会话返回 null。 */
export function sessionInternalKind(metadata) {
  if (typeof metadata !== "object" || metadata === null) return null;
  if (!(INTERNAL_SESSION_METADATA_KEY in metadata)) return null;
  const kind = metadata[INTERNAL_SESSION_METADATA_KEY];
  return INTERNAL_SESSION_KINDS.includes(kind) ? kind : null;
}

/** 该 session.metadata 是否属于指定种类的内部会话。 */
export function isInternalSession(metadata, kind) {
  return sessionInternalKind(metadata) === kind;
}

/**
 * 该 session.metadata 是否允许复用来源会话目录：只有程序生成的内部会话可以。
 *
 * 判据是**持久化的 metadata**（会话创建时写入、引擎原样带回），不是请求头——
 * 头只说明「这次创建想要复用」，是不是内部会话必须按会话自身的事实复核，
 * 否则任何调用方都能用一次请求把两个用户可见会话塞进同一个产物目录。
 */
export function allowsSessionDirectoryReuse(metadata) {
  return sessionInternalKind(metadata) !== null;
}
