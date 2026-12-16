import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const source = readFileSync(resolve(import.meta.dir, "./session-route.tsx"), "utf8");

function sliceBetween(startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = source.indexOf(endMarker, start);
  expect(end).toBeGreaterThan(start);
  return source.slice(start, end);
}

describe("composer 导航回调接线", () => {
  test("surfaceProps 传给已发送会话的「召唤个人专家」回调", () => {
    const surfaceProps = sliceBetween("const surfaceProps = ", "const handleOpenCreateWorkspace");
    expect(surfaceProps).toContain("onNavigateToMyExperts: handleNavigateToMyExperts");
  });

  test("newTaskDraftProps 传给新建任务草稿的「召唤个人专家」回调", () => {
    const newTaskDraftProps = sliceBetween(
      "const newTaskDraftProps = ",
      "const handleCreateRemoteWorkspace",
    );
    expect(newTaskDraftProps).toContain("onNavigateToMyExperts: handleNavigateToMyExperts");
  });
});

describe("自定义模型本地停用与首页可用性", () => {
  test("草稿/会话不可用判定合并 disabledCustomProviderIds，与 ModelSelect 同源", () => {
    expect(source).toContain("listDisabledCustomProviderIds");
    expect(source).toContain("disabledCustomProviderIds");
    expect(source).toContain("disabledProviderIds: disabledCustomProviderIds");
    expect(source).toContain("draftSelectedModelUnavailable");
  });
});
