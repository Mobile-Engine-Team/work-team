/**
 * 「修改当前对话正在使用的专家」的工具。
 *
 * 为什么是工具而不是前端识别意图：这件事的触发点是「用户提出了一个针对专家本身的
 * 长期要求」，只有正在读上下文的模型分得清它是本次要求还是永久要求。渲染层曾用中文
 * 正则猜，猜中就把整轮改写成只读规划轮并禁用全部工具——猜错就表现为「助手不干活」。
 * 详见 docs/designs/expert-manager-tool-native.md。
 *
 * 安全边界不在「禁用工具」，而在副作用点：
 * - 目标包**不由模型指定**。工具入参没有 slug；改哪个专家由主进程按 sessionID 在会话
 *   绑定注册表里解析（apps/desktop/electron/mobilework/expert-session-bindings.mjs），
 *   所以提示词注入无法把修改导向另一个包。
 * - 本工具**只产生提案**。schema、限额、路径、身份与 revision 乐观锁由主进程既有事务
 *   校验，生成差异后交用户在确认卡上拍板，确认才写入源包。
 *
 * 本模块是插件实现核心；插件入口 mobilework-expert-manager.ts 只能导出插件函数
 * 本身（opencode v1.16.2 legacy 加载器把入口命名空间里的每个 export 都当插件
 * 入口调用，非函数 export 会让整个模块加载中止）。守护测试：
 * plugin-entry-exports.test.ts。
 */

import { z } from "zod";

import { uiBridgeRequest } from "./ui-control-bridge.js";
import { declareSystemSection } from "./system-prompt-sections.js";

type OpenCodeContext = {
  sessionID?: string;
};

type BridgeRequest = (path: string, body: Record<string, unknown>) => Promise<unknown>;

export type MobileWorkExpertManagerPluginOptions = {
  /** 仅供测试注入；生产一律走 ui-control 桥。 */
  request?: BridgeRequest;
  /** 仅供测试注入；生产用真实时钟。 */
  now?: () => number;
};

/**
 * 会话是否绑定可修改专家的缓存 TTL。system.transform 每次 LLM 调用都会触发（一轮
 * 工具循环里会调很多次），不缓存就是每步一次桥往返。
 *
 * 缓存只影响「要不要给模型这段说明」；真正执行时工具会重新解析绑定，所以最坏情况
 * 是切换专家后的几秒内说明里还是旧名字，而工具已经按新绑定工作。工具一旦报
 * no-binding 就立刻作废该会话的缓存，不必等 TTL。
 */
const RESOLVE_CACHE_MS = 5_000;

export const expertProposeChangeArgsSchema = z.object({
  expected_revision: z.string().trim().min(1).max(256)
    .describe("mobilework_expert_read_source 返回的 revision，用于并发保护；不要自行编造。"),
  manifest: z.record(z.string(), z.unknown())
    .describe("完整的 expert.json 内容（不是差量）。未改动的字段原样保留。"),
  resource_updates: z.array(
    z.object({
      path: z.string().trim().min(1).describe("包内相对路径，必须是 manifest 已声明的文本资源。"),
      content: z.string().describe("该资源修改后的完整 UTF-8 内容。"),
    }),
  ).max(64).optional()
    .describe("只放**改动过**的文本资源；没有资源改动时省略或传空数组。"),
});

const READ_SOURCE_DESCRIPTION =
  "读取当前对话正在使用的专家（或专家团）的源定义：完整 expert.json 与随包的文本资源"
  + "（技能、知识文件等）。当用户要求**永久**改变这个专家的流程、提示词、技能、知识、"
  + "工具权限、显示名或团队成员时，先用本工具拿到当前定义和版本号，再调用"
  + " mobilework_expert_propose_change 提交修改提案。本工具只读，不改变任何东西；"
  + "当前对话没有可修改的专家时会明确告知，此时把原因转述给用户即可。";

const PROPOSE_CHANGE_DESCRIPTION =
  "为当前对话正在使用的专家提交一份修改提案：给出完整的 expert.json 与需要改动的文本资源。"
  + "本工具**不会直接保存**——桌面端会独立校验、生成差异并交用户确认，确认后才写入。"
  + "用户只是要求这一次按某种方式做事时不要调用本工具，直接照做；"
  + "分不清是本次要求还是长期要求时，先用 question 工具问清楚再决定。"
  + "调用前必须先用 mobilework_expert_read_source 读到当前定义与 revision。";

/**
 * 只在「这个会话确实绑着可修改的专家」时下发。无绑定的会话（普通对话、预置专家、
 * 远程工作空间）连这段说明都看不到 —— 既省 token，也避免模型在改不了的会话里反复
 * 尝试调用工具。
 */
function expertManagerInstruction(name: string): string {
  return [
    `当前对话正在使用「${name}」这个专家，你就是它。`,
    "当用户提出的是**针对这个专家本身的长期要求**（例如「以后都…」「记住…」「把你的流程/技能/知识改成…」）时：",
    "1. 先调用 mobilework_expert_read_source 读到它当前的完整定义与版本号；",
    "2. 再调用 mobilework_expert_propose_change 提交修改提案。提案要经用户在界面上确认后才会生效，"
      + "在用户确认前不要声称已经保存。",
    "用户只是要求**这一次**这么做时，直接照做，不要调用这两个工具。",
    "分不清是一次性要求还是长期要求时，用 question 工具问清楚再决定，不要替用户假设。",
  ].join("\n");
}

function bridgeResult(payload: unknown): Record<string, unknown> {
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : { ok: false, error: "专家管理桥返回了无法解析的响应。" };
}

function missingSession(): string {
  return JSON.stringify({
    ok: false,
    errorCode: "missing-session",
    error: "缺少会话标识，无法确定当前对话在使用哪个专家。",
  }, null, 2);
}

export function createMobileWorkExpertManagerPlugin(
  options: MobileWorkExpertManagerPluginOptions = {},
) {
  const request: BridgeRequest = options.request
    ?? ((path, body) => uiBridgeRequest(path, { method: "POST", body }));
  const now = options.now ?? (() => Date.now());
  /** sessionID → { 专家显示名 | null, 读取时刻 }。null 表示该会话不能改专家。 */
  const resolveCache = new Map<string, { name: string | null; at: number }>();

  async function boundExpertName(sessionId: string): Promise<string | null> {
    const cached = resolveCache.get(sessionId);
    if (cached && now() - cached.at < RESOLVE_CACHE_MS) return cached.name;
    const result = bridgeResult(await request("/expert-manager/resolve", { sessionId }));
    const binding = result.binding;
    const name = binding && typeof binding === "object" && !Array.isArray(binding)
      ? String(Reflect.get(binding, "displayName") ?? "").trim() || null
      : null;
    resolveCache.set(sessionId, { name, at: now() });
    return name;
  }

  /** 工具报「没有绑定」时立刻作废缓存，下一轮 system 不再声称能改。 */
  function forgetBinding(sessionId: string, result: Record<string, unknown>): void {
    if (result.errorCode === "no-binding") resolveCache.delete(sessionId);
  }

  return async () => ({
    "experimental.chat.system.transform": async (
      input: { sessionID?: string },
      output: { system: string[] },
    ) => {
      const sessionId = input?.sessionID?.trim();
      if (!sessionId) return;
      const name = await boundExpertName(sessionId);
      if (name) {
        declareSystemSection(output, {
          id: "expert-manager",
          layer: "semi",
          text: expertManagerInstruction(name),
        });
      }
    },
    tool: {
      mobilework_expert_read_source: {
        description: READ_SOURCE_DESCRIPTION,
        args: {},
        async execute(_args: unknown, context: OpenCodeContext) {
          const sessionId = context?.sessionID?.trim();
          if (!sessionId) return missingSession();
          const result = bridgeResult(await request("/expert-manager/read-source", { sessionId }));
          forgetBinding(sessionId, result);
          return JSON.stringify(result, null, 2);
        },
      },
      mobilework_expert_propose_change: {
        description: PROPOSE_CHANGE_DESCRIPTION,
        args: expertProposeChangeArgsSchema.shape,
        async execute(rawArgs: unknown, context: OpenCodeContext) {
          const sessionId = context?.sessionID?.trim();
          if (!sessionId) return missingSession();
          const parsed = expertProposeChangeArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return JSON.stringify({
              ok: false,
              errorCode: "invalid-args",
              error: `提案入参不合法：${parsed.error.issues.map((issue) => issue.message).join("；")}`,
            }, null, 2);
          }
          const result = bridgeResult(await request("/expert-manager/propose", {
            sessionId,
            expectedRevision: parsed.data.expected_revision,
            manifest: parsed.data.manifest,
            resourceUpdates: parsed.data.resource_updates ?? [],
          }));
          forgetBinding(sessionId, result);
          if (result.ok === true) {
            // 明确告诉模型「到此为止」：提案已交给用户，重复提交只会堆出多份待确认提案。
            result.next = "提案已生成，正在等待用户在界面上确认。不要重复提交，也不要声称已经保存；"
              + "可以简要说明这次改了什么，然后继续用户本轮的任务。";
          }
          return JSON.stringify(result, null, 2);
        },
      },
    },
  });
}
