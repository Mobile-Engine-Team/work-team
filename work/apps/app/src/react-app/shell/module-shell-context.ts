import { useOutletContext } from "react-router-dom";

export type ModuleShellOutletContext = {
  /** 进入新建任务草稿。 */
  onStartNewTask?: () => void;
  newTaskDisabled?: boolean;
  /** 进入新建任务草稿并预填 prompt。 */
  onCreateTaskWithPrompt?: (workspaceId: string, prompt: string, files?: File[]) => void;
};

/**
 * Actions provided by SessionRoute to module pages under its Outlet
 * (experts / automation / …).
 */
export function useModuleShellOutlet(): ModuleShellOutletContext {
  return useOutletContext<ModuleShellOutletContext>() ?? {};
}
