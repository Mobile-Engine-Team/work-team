import { mobileworkToolResultsDir } from "@openwork/mobilework-paths";
import { directoryComparisonKey } from "@openwork/mobilework-paths/directory-identity";
import { readCurrentIdentity } from "../../../../packages/mobilework-auth/src/identity.mjs";
import { createToolResultController, type ToolResultClient } from "./tool-result-core.js";
import { ToolResultStore, type ToolResultMode } from "./tool-result-store.js";
import { compactionMaterialsEnabled } from "./compaction-checkpoint-core.js";

export type ToolResultPluginInput = { directory?: string; worktree?: string; client?: ToolResultClient };
export function selectedToolResultMode(env: NodeJS.ProcessEnv): ToolResultMode | undefined {
  if (env.MW_CONTEXT_TOOL_RESULTS === "B-L" || env.MW_CONTEXT_TOOL_RESULTS === "B-F") return env.MW_CONTEXT_TOOL_RESULTS;
  if (env.MW_CONTEXT_TOOL_RESULTS === "B-N" && env.MW_CONTEXT_TOOL_RESULTS_DIAGNOSTIC === "1") return "B-N";
  return undefined;
}
export async function createRuntimeToolResults(ctx: ToolResultPluginInput) {
  if (!ctx.directory || !ctx.client?.session?.get || !ctx.client.config?.get) return;
  const store = new ToolResultStore(mobileworkToolResultsDir(), directoryComparisonKey(ctx.directory));
  const mode = selectedToolResultMode(process.env);
  if (!mode && !await store.available().catch(() => { console.warn("[tool-result] tool_result_registration_unavailable"); return true; })) return;
  return createToolResultController({ store, client: ctx.client, worktree: ctx.worktree ?? ctx.directory, mode,
    summaryMaterials: compactionMaterialsEnabled(process.env),
    // 复用账户权威读取，绝不把令牌或用户显示名写入索引。退出/换账户即时失去回读资格。
    account: async () => (await readCurrentIdentity({ allowLegacyJwt: false })).accountId,
    diagnostic: reason => console.warn("[tool-result]", reason),
  });
}
