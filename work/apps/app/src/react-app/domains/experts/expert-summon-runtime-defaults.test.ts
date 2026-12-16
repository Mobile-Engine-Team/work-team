import { afterEach, describe, expect, test } from "bun:test";
import { useOpenworkStore } from "@/react-app/kernel/store";
import { createExpertSummonRuntimeDependencies } from "./expert-summon-runtime-defaults";

afterEach(() => {
  const store = useOpenworkStore.getState();
  store.setWorkspaces([]);
  store.setActiveWorkspaceId(null);
});

describe("expert summon runtime defaults", () => {
  test("fails closed when the active workspace does not match", async () => {
    const dependencies = createExpertSummonRuntimeDependencies();

    await expect(dependencies.resolveWorkspace("/workspace/not-active"))
      .rejects.toThrow("当前本地工作空间已切换，无法验证专家安装结果。");
  });

  test("fails closed when the matching local workspace has no engine endpoint", async () => {
    const store = useOpenworkStore.getState();
    store.setWorkspaces([{
      id: "local-workspace",
      name: "Local workspace",
      path: "/workspace/active",
      preset: "default",
      workspaceType: "local",
    }]);
    store.setActiveWorkspaceId("local-workspace");
    const dependencies = createExpertSummonRuntimeDependencies();

    await expect(dependencies.resolveWorkspace("/workspace/active"))
      .rejects.toThrow("当前本地工作空间引擎不可用，无法验证专家安装结果。");
  });

});
