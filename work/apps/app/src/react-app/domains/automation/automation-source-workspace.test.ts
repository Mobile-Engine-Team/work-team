import { describe, expect, it } from "bun:test";
import { resolveAutomationSourceWorkspace } from "./automation-source-workspace";

describe("自动化来源工作区", () => {
  const workspace = { id: "source", path: "C:/Users/Lenovo/MobileWork" };
  it("Windows 原生反斜杠的会话子目录归属到登记的正斜杠工作区", () => {
    expect(resolveAutomationSourceWorkspace("C:\\Users\\Lenovo\\MobileWork\\session-1", [workspace])).toBe(workspace);
  });
  it("两侧都是反斜杠时仍识别子目录", () => {
    const native = { id: "native", path: "C:\\Users\\Lenovo\\MobileWork" };
    expect(resolveAutomationSourceWorkspace("C:\\Users\\Lenovo\\MobileWork\\session-1", [native])).toBe(native);
  });
  it("嵌套工作区取最具体的归属，保留其模型身份", () => {
    const nested = { id: "nested", path: workspace.path + "/project/" };
    expect(resolveAutomationSourceWorkspace(workspace.path + "/project/session-1", [workspace, nested])).toBe(nested);
  });
  it("不把同前缀兄弟目录误认成来源，也不回退到任意工作区", () => {
    expect(resolveAutomationSourceWorkspace(workspace.path + "-other/session-1", [workspace])).toBeUndefined();
    expect(resolveAutomationSourceWorkspace("/missing/session-1", [workspace])).toBeUndefined();
    expect(resolveAutomationSourceWorkspace("", [workspace])).toBeUndefined();
    expect(resolveAutomationSourceWorkspace(workspace.path, [])).toBeUndefined();
  });
  it("根目录会话和 POSIX 子目录保持兼容", () => {
    expect(resolveAutomationSourceWorkspace(workspace.path, [workspace])).toBe(workspace);
    const unix = { id: "unix", path: "/home/user/work" };
    expect(resolveAutomationSourceWorkspace("/home/user/work/session-1", [unix])).toBe(unix);
  });
});
