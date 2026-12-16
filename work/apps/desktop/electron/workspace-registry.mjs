import { createHash } from "node:crypto";

export function stableWorkspaceId(value) {
  return `ws_${createHash("sha256").update(String(value)).digest("hex").slice(0, 12)}`;
}

// 引擎预热门(P2 A1 单源化):运行时已知本地工作区路径(server.json + server-state
// + token-store 的并集,文件系统可读、不依赖 server 已启动)非空即非首启。
// 此前还叠加桌面登记表条目与 selectedId 两路判定——登记表几乎恒空,selectedId
// 可能指向 remote 工作区(本不该预热本地引擎),两路均已随 P2 事实源收敛删除。
export function hasLocalWorkspaceForPrewarm({ knownWorkspacePaths }) {
  return (Array.isArray(knownWorkspacePaths) ? knownWorkspacePaths : [])
    .some((workspacePath) => String(workspacePath ?? "").trim());
}