import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/**
 * 源码守卫：按项「未生效」台账的写入必须挂在 `markReloadRequired` 上。
 * 历史缺陷：标记曾写在一个 `window` 事件监听里，而该事件全仓库无人派发，
 * 于是 MCP / 插件 / 专家 / 连接器的徽标在生产里从不出现。
 */
describe("reload-coordinator 的按项标记接线", () => {
  const source = readFileSync(new URL("./reload-coordinator.tsx", import.meta.url), "utf8");

  test("markReloadRequired 里写台账（唯一写入口）", () => {
    expect(source).toContain("markPendingConfigItemFromTrigger({ reason, trigger })");
    expect(source).toContain('const markReloadRequired = useCallback(');
  });

  test("不再监听无人派发的 window 事件", () => {
    expect(source).not.toContain('addEventListener("openwork-reload-required"');
  });
});
