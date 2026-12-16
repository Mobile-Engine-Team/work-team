// 「用户手打文本」提取的唯一来源（MAF 送检口径）。
//
// 送检硬约束：**role=user 的送检内容只能是用户手动敲在输入框里的文本**。而用户
// 消息的 text parts 里会混入机器文案，送检前必须剥离：
//
//   1. 技能选择：渲染层把技能选择展开成独立 text part
//      `Load [skill <id>] and follow its instructions.`
//      （生产方 apps/app/.../domains/shared/skill-display-names.ts 的
//       skillPromptRequestText / USER_SKILL_PROMPT_TOKEN_SOURCE）；
//   2. 落盘附件标记 + 读取指示：渲染层把 `.mobilework/inbox/` 落盘附件转成消息
//      最前的一个 leading text part：
//      `[附件文件:<相对路径>]…\n<mobilework-attachment-policy>…</…>\n`
//      （生产方 apps/app/.../domains/session/sync/prompt-attachment-parts.ts 的
//       formatAttachmentFileToken / buildAttachmentPolicyText，该文件自声明为
//       标记格式的单一事实来源）；
//   3. 引擎合成 part：opencode 给机器注入的 text part 一律带 `synthetic: true`
//      （compaction 续跑、plan 注入、subtask 续跑、MCP resource 等，已核实
//       v1.16.2 引擎），按 part 标记过滤即可，无需猜文本。
//
// 同步义务（开发规范 §2.2 有意识的重复）：上述文案格式由渲染层生产方拥有，本
// 模块的匹配模式是其在 MAF 侧的镜像。生产方改格式时必须同步此处；
// user-input-text.test.ts 钉住了完整格式，漂移会撞测试。
//
// 纯字符串函数，保持 index 浏览器安全。

/** 会话内消息 part 的最小形状（真实 part 还有 id/url/metadata 等字段，本模块不关心）。 */
export interface UserTextPart {
  type?: string;
  text?: unknown;
  synthetic?: boolean;
  [key: string]: unknown;
}

// 与 skill-display-names.ts 的 USER_SKILL_PROMPT_TOKEN_SOURCE 同语义：
// 完整 Load 行（插件侧见到的 text part 形态）。
const SKILL_LOAD_LINE = /^Load \[skill [^\]]+\] and follow its instructions\.\s*$/;

// 与 prompt-attachment-parts.ts 的格式常量同语义。
const ATTACHMENT_FILE_TOKEN_PREFIX = "[附件文件:";
const ATTACHMENT_POLICY_PATTERN =
  /<mobilework-attachment-policy>[\s\S]*?<\/mobilework-attachment-policy>\n?/g;

/**
 * 单个 text part 的文本是否整体是机器文案（技能 Load 行 / 附件标记 + 读取指示）。
 * 这些文案在生产方就是独立的 text part，命中即整个 part 不参与送检。
 *
 * 注意：attachment-policy 围栏段**不作为整 part 跳过依据**——见
 * stripMachineSegments 的注释（防止整段粘贴回灌绕过送检）。
 */
export function isMachineGeneratedUserText(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (SKILL_LOAD_LINE.test(trimmed)) return true;
  if (trimmed.startsWith(ATTACHMENT_FILE_TOKEN_PREFIX)) return true;
  return false;
}

/**
 * 从一段文本里剥离 attachment-policy 围栏段（含尾随换行），返回剩余手打文本。
 *
 * 历史上 `isMachineGeneratedUserText` 对包含 policy 围栏的 part 整个跳过；但用户
 * 把复制出的消息（含 policy 段）粘回输入框再发送时，整段手打正文会随之被跳过，
 * 等于输入送检被绕过。改为剥离围栏段后送检剩余文本——policy 是模型指令，本就不
 * 该进送检，但用户真实手打的内容必须保留。
 */
export function stripMachineSegments(text: string): string {
  return text.replace(ATTACHMENT_POLICY_PATTERN, "");
}

/**
 * 从一条消息的 parts 里提取用户手打文本：跳过非 text part、`synthetic: true`
 * 的引擎合成 part、以及整段即机器文案的 part；对剩余 part 剥离 attachment-policy
 * 围栏段后拼接。返回空串表示这条消息里没有手打内容（纯模板/纯合成），调用方应跳过送检。
 */
export function extractUserTypedText(parts: UserTextPart[]): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (part.type !== "text" || typeof part.text !== "string") continue;
    if (part.synthetic === true) continue;
    if (isMachineGeneratedUserText(part.text)) continue;
    const stripped = stripMachineSegments(part.text);
    if (stripped.trim().length > 0) texts.push(stripped);
  }
  return texts.join("");
}
