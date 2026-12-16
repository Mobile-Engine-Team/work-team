import { toast } from "@/components/ui/sonner";
import { t } from "@/i18n";
import { workspaceTakeNotices, type WorkspaceNotice } from "../../app/lib/desktop";

/**
 * 工作区一次性提示（主进程 drain，渲染层只负责展示）。
 *
 * 两个入口、同一个队列：
 * - 启动时 `showWorkspaceNoticesOnce()`：取上一次会话遗留的提示（如被隔离规则过滤掉的
 *   登记），app-root 挂载时消费一次；
 * - 每次 `workspaceBootstrap` 返回的 `notices`：登录期才产生的提示（旧数据领取）跟在
 *   刷新结果里下发，避免被压到下一次启动。
 *
 * 队列 drain 后即清空，所以两条路径不会互相重复弹。
 */
let consumed = false;

function showNotice(notice: WorkspaceNotice): void {
  if (notice.kind === "ignored-registration") {
    // 一条聚合提示：逐条弹会把升级后的首次启动刷满屏，路径细节留在主进程日志。
    toast.warning(t("workspace_list.ignored_registration_notice", { count: notice.count }));
    return;
  }
  toast.info(t("workspace_list.legacy_claim_notice"));
}

/** 展示随 workspaceBootstrap 下发的一次性提示（每次刷新调用，通常为空）。 */
export function showWorkspaceNotices(notices: WorkspaceNotice[] | undefined): void {
  if (!notices?.length) return;
  for (const notice of notices) showNotice(notice);
}

/** 启动时消费队列里遗留的提示；桥不可用（web 模式）或读失败安静返回。 */
export async function showWorkspaceNoticesOnce(): Promise<void> {
  if (consumed) return;
  consumed = true;
  let notices: WorkspaceNotice[];
  try {
    notices = await workspaceTakeNotices();
  } catch {
    return;
  }
  showWorkspaceNotices(notices);
}

/** 测试用：重置「已消费」标记。 */
export function resetWorkspaceNoticesForTests(): void {
  consumed = false;
}
