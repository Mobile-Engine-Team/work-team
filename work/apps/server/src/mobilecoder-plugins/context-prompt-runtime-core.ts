import { mobileworkContextPromptsDir } from "@openwork/mobilework-paths";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { createContextPromptController, type ContextClient } from "./context-prompt-core.js";
import { ContextPromptStore } from "./context-prompt-store.js";

export type ContextPluginInput = {
  directory?: string;
  client?: { session: { get?: ContextClient["session"]["get"]; messages: ContextClient["session"]["messages"] } };
};

/** 独立插件 bundle 共用同一持久记录，不依赖进程内的当前请求或 phase。 */
export function createRuntimeContextPrompts(ctx: ContextPluginInput) {
  const session = ctx.client?.session;
  if (!ctx.directory || !session?.get) return undefined;
  return createContextPromptController({
    client: { session: { get: session.get.bind(session), messages: session.messages.bind(session) } },
    store: new ContextPromptStore(mobileworkContextPromptsDir(), directoryComparisonKey(ctx.directory)),
    directoryKey: directoryComparisonKey,
    skills: process.env.MW_CONTEXT_SKILL_ANCHOR === "1",
    system: process.env.MW_CONTEXT_SYSTEM_INHERIT === "1",
    diagnostic: reason => console.warn("[context-prompt]", reason),
  });
}
