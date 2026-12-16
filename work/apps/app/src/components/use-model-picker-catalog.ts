import { useCallback, useEffect, useRef, useState } from "react";
import {
  workspaceModelsInvalidatedEvent,
  workspaceModelsInvalidationApplies,
  type WorkspaceModelsInvalidatedDetail,
} from "@/app/lib/provider-events";
import { listModelsWithState, type ModelsState } from "@/react-app/domains/auth/mobilework-client";
import { refreshWorkspaceModels } from "@/react-app/domains/shared/refresh-workspace-models";
import { withTimeout } from "@/app/lib/with-timeout";
import { resolveMobileWorkBoundaryError, type MobileWorkError } from "@/react-app/domains/shared/errors/mobilework-error";

/** 本机目录 IPC 的等待上限；超时后允许用户重试，不自动重复调用。 */
export function readModelPickerCatalog(timeoutMs = 10_000) {
  return withTimeout(listModelsWithState(), timeoutMs, "models:list");
}

/** 随选择器挂载预读完整目录；开关菜单和后台刷新均保留上次成功快照。 */
export function useModelPickerCatalog(open: boolean, workspaceId?: string) {
  const [state, setState] = useState<ModelsState | null>(null);
  const [error, setError] = useState<MobileWorkError | null>(null);
  const version = useRef(0);
  const read = useCallback(async () => {
    const current = ++version.current;
    setError(null);
    try {
      const next = await readModelPickerCatalog();
      if (current !== version.current) return;
      setState(next);
    } catch (cause) {
      if (current === version.current) {
        setError(resolveMobileWorkBoundaryError(cause, "modelConfigReadbackFailed", "model"));
      }
    }
  }, []);

  useEffect(() => {
    void read();
    const onInvalidate = (event: Event) => {
      const detail = (event as CustomEvent<WorkspaceModelsInvalidatedDetail>).detail;
      if (workspaceId && !workspaceModelsInvalidationApplies(workspaceId, detail)) return;
      void read();
    };
    window.addEventListener(workspaceModelsInvalidatedEvent, onInvalidate);
    return () => {
      version.current++;
      window.removeEventListener(workspaceModelsInvalidatedEvent, onInvalidate);
    };
  }, [read, workspaceId]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    void (async () => {
      // 每次打开仍刷新远端，不引入时间缓存；失败也可重读本机已有目录。
      try {
        await refreshWorkspaceModels(workspaceId);
      } catch {
        // 远端刷新异常不替代本机读取结果，也不清除已有成功快照。
      }
      if (active) await read();
    })();
    return () => { active = false; };
  }, [open, read, workspaceId]);

  return { state, error: state === null ? error : null, retry: read };
}
