import { NOT_HANDLED } from "./not-handled.mjs";
import { runtimeCommandRequiresIdentity } from "@openwork/types/execution-identity";
import { createWorkspaceCases } from "./workspace-cases.mjs";
import { createConfigCommandCases } from "./config-command-cases.mjs";
import { createRuntimeCases } from "./runtime-cases.mjs";
import { createSkillCases } from "./skill-cases.mjs";
import { createSystemCases } from "./system-cases.mjs";
import { createKnowledgeCases } from "./knowledge-cases.mjs";
import { createReportingCases } from "./reporting-cases.mjs";

// ── Desktop invoke dispatch ────────────────────────────────────────────
// main.mjs 的 handleDesktopInvoke(mobilework:desktop 的唯一 dispatch)按 case
// 簇拆到本目录(零行为变化的纯代码搬运):每个簇文件保留原 switch/case 文本,
// 簇内 default 返回 NOT_HANDLED,这里按序链式尝试,全部未命中时抛出与原
// default 分支相同的错误。case 标签全簇唯一,链式与单 switch 语义等价。
export function createDesktopInvoke(deps) {
  const { workspaceStore } = deps;
  const clusters = [
    createWorkspaceCases({
      ...workspaceStore,
      readServerWorkspaceEntries: deps.readServerWorkspaceEntries,
      workspaceNotices: deps.workspaceNotices ?? null,
    }),
    createConfigCommandCases(workspaceStore),
    createRuntimeCases(deps),
    createSkillCases({
      ...workspaceStore,
      execResult: deps.execResult,
      openPath: deps.openPath,
    }),
    createSystemCases({
      ...deps,
      workspaceStatePath: workspaceStore.workspaceStatePath,
    }),
    createKnowledgeCases({ desktopPaths: deps.desktopPaths, pathAccess: deps.pathAccess }),
    createReportingCases(),
  ];
  return async function handleDesktopInvoke(event, command, ...args) {
    let expectedIdentity;
    if (command === "__executionScoped") {
      const envelope = args[0];
      if (!envelope || !runtimeCommandRequiresIdentity(envelope.command) || !Array.isArray(envelope.args)) {
        throw new Error("Invalid scoped desktop command");
      }
      command = envelope.command;
      args = envelope.args;
      expectedIdentity = envelope.expectedIdentity;
    }
    const assertCurrent = () => {
      if (runtimeCommandRequiresIdentity(command)) deps.assertExecutionIdentityCurrent?.(expectedIdentity);
    };
    for (const handleCluster of clusters) {
      assertCurrent();
      const result = await handleCluster(event, command, args);
      if (result !== NOT_HANDLED) { assertCurrent(); return result; }
    }
    throw new Error(`Electron desktop bridge method is not implemented yet: ${command}`);
  };
}
