import { NOT_HANDLED } from "./not-handled.mjs";

// workspace 簇 case(P2 Step2 收敛后):桌面登记表(openwork-workspaces.json)已
// 退役,剩余 case 一律以 server.json(server 登记表)为工作区事实源 ——
// workspaceBootstrap 返回其中的本地工作区条目(remote 条目经在线 server 的
// GET /workspaces 获取,不经本 IPC)。已删除的死/退役 case(调用方核实为零或
// 写路径停写):workspaceSetSelected / workspaceSetRuntimeActive / workspaceCreate /
// workspaceCreateRemote / workspaceUpdateRemote / workspaceUpdateDisplayName /
// workspaceForget / workspaceAddAuthorizedRoot / workspaceImportConfig /
// workspaceExportConfig。
export function createWorkspaceCases({
  readServerWorkspaceEntries,
  readWorkspaceOpenworkConfig,
  writeWorkspaceOpenworkConfig,
  defaultWorkspaceOpenworkConfig,
  workspaceNotices = null,
}) {
  return async function handleWorkspaceCases(_event, command, args) {
    switch (command) {
      case "workspaceBootstrap": {
        // 被过滤掉的登记（不属于当前账号 / 无法确认真实路径）在这里顺手记进一次性
        // 提示队列：盘上还在、列表里没了，用户需要一个出口去重新选择目录。
        const entries = (await readServerWorkspaceEntries(
          workspaceNotices
            ? { onSkip: (skip) => workspaceNotices.addIgnoredRegistration(skip) }
            : {},
        )) ?? [];
        // 只回本地条目:与退役前登记表的实际内容一致(远程工作区从来不经
        // workspaceBootstrap 传播,mergeRouteWorkspaces 的 desktop 输入本就是本地集)。
        const workspaces = entries.filter((entry) => entry.workspaceType !== "remote");
        return {
          workspaces,
          // 登录期产生的提示（旧数据领取）发生在渲染层挂载之后，随本次 bootstrap
          // 一起下发；渲染层每消费一次即清空，不会重复弹。
          notices: workspaceNotices ? workspaceNotices.drain() : [],
          selectedId: "",
          watchedId: null,
          activeId: workspaces[0]?.id ?? null,
        };
      }
      case "workspaceTakeNotices":
        return workspaceNotices ? workspaceNotices.drain() : [];
      case "workspaceOpenworkRead":
        return readWorkspaceOpenworkConfig(String(args[0]?.workspacePath ?? "").trim());
      case "workspaceOpenworkWrite":
        return writeWorkspaceOpenworkConfig(
          String(args[0]?.workspacePath ?? "").trim(),
          args[0]?.config ?? defaultWorkspaceOpenworkConfig(""),
        );
      default:
        return NOT_HANDLED;
    }
  };
}
