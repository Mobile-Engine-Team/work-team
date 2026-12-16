import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { engineDirectoryKey } from "./on-disk-directory.js";
import type { InstanceIdlePolicy, PreparedInstanceTarget } from "./instance-preparation.js";
import { disposeOpencodeInstanceAndWait } from "./opencode-instance-dispose.js";
import { resolveWorkspaceOpencodeConnection } from "./opencode-connection.js";
import { unmarkOpencodeDirectory } from "./opencode-touched-directories.js";
import { readOpencodeActivityAtDirectory, type SessionSubdirectoryResolver } from "./workspace-activity-reader.js";
import type { ServerConfig } from "./types.js";

/**
 * 任务目录范围、活动快照与释放屏障的集成验证适配器，尚未接入生产组合根。
 * TODO(2026-10-28): 本任务保留此适配器及真实 HTTP 回归，待 Coder 确认 /loop 保活与
 * 原子空闲释放契约后，将 isIdle 换成完整证明再装配；不得只凭当前三份快照启用自动回收。
 */
export function createInstanceIdlePolicy(config: ServerConfig, subdirectories: SessionSubdirectoryResolver): InstanceIdlePolicy {
  const owner = (target: PreparedInstanceTarget) => {
    const key = engineDirectoryKey(target.directory);
    if (config.workspaces.some(workspace => engineDirectoryKey(workspace.path) === key)) return undefined;
    return config.workspaces.find(workspace => workspace.workspaceType === "local"
      && resolveWorkspaceOpencodeConnection(config, workspace).baseUrl?.trim() === target.connectionId
      && subdirectories(workspace).some(directory => engineDirectoryKey(directory) === key));
  };
  return {
    isEligible: target => owner(target) !== undefined,
    async isIdle(target, signal) {
      const workspace = owner(target);
      if (!workspace) return false;
      // 已持有协调器排他门，不再经普通内部客户端取一次同目录请求门。
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      const activity = await readOpencodeActivityAtDirectory(config, workspace, () => createOpencodeClient({
        baseUrl: target.connectionId,
        directory: target.directory,
        headers: target.authHeader ? { Authorization: target.authHeader } : {},
        fetch: Object.assign((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
          const request = input instanceof Request ? input : new Request(input, init);
          return fetch(new Request(request, { ...init, signal: AbortSignal.any([request.signal, bounded]) }));
        }, { preconnect: fetch.preconnect }),
      }), target.directory, { strict: true });
      return Object.keys(activity).length === 0;
    },
    async dispose(target, signal) {
      await disposeOpencodeInstanceAndWait({
        baseUrl: target.connectionId,
        directory: target.directory,
        headers: target.authHeader ? { Authorization: target.authHeader } : {},
        signal,
      });
      // 只有确切目录释放事件确认后才撤掉 touched；失败保留，不能假装已回收。
      unmarkOpencodeDirectory(target.directory);
    },
  };
}
