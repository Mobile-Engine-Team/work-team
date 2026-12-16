/**
 * 工作区 / 当前目录语义（每轮 system 段）。
 *
 * 为什么需要：模型只看得到引擎注入的 `Working directory`（本地工作区会话是工作区根下的
 * 时间子目录，见 apps/server 的 session-subdir-map.ts）和 git 推导的 `Workspace root
 * folder`（非 git 目录会退化成 `/`）。用户口中的「工作空间目录」其实是工作区根，两者
 * 不是同一个目录；不说明就会出现「只在会话目录里检索、找不到就报文件不存在」的情况。
 *
 * 本段只放恒定文本 + 工作区根绝对路径，逐轮字节一致以命中 KV 前缀缓存；不要写入随时间
 * 变化的目录（当前会话目录由引擎 env 的 `Working directory` 提供）。
 */

export function buildWorkspaceContextSystemPrompt(
  workspaceRoot: string | null | undefined,
): string | null {
  const root = workspaceRoot?.trim();
  if (!root) return null;
  return [
    "## 工作区与当前目录",
    `- 工作区根目录（界面上说的「工作空间目录」）：${root}`,
    "- 你执行命令与读写文件时所在的目录以环境信息里的 `Working directory` 为准；本地工作区的会话通常运行在工作区根目录下按创建时刻命名的子目录（如 2026-10-30-11-07-10），因此它和工作区根目录不是同一个目录。",
    "- 相对路径一律以 `Working directory` 为基准。访问工作区根目录下的文件时，使用相对上级的路径或直接使用工作区根目录的绝对路径，不要仅凭当前目录里没有就断定文件不存在。",
    "- 上传附件的位置以用户消息里的「附件文件」标记为准，该标记里的路径已经相对 `Working directory` 写好。",
  ].join("\n");
}
