export const DEFAULT_WORKSPACE_NAME = "默认工作空间";
/** 账号登记文件中首次默认准备资格的唯一解析入口。 */
export function parseDefaultWorkspaceBootstrap(value) {
  if (value && typeof value === "object" && !Array.isArray(value)
    && ["pending", "completed", "suppressed"].includes(value.state)) {
    return { state: value.state };
  }
  throw new Error("工作区登记的首次准备状态无效，请检查账号数据");
}
