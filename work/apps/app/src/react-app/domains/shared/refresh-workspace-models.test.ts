import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  officialCatalogChanged,
  shouldFetchOfficialCatalog,
} from "./refresh-workspace-models";


describe("官方目录新鲜度", () => {
  it("没有成功记录或已过期才再请求", () => {
    expect(shouldFetchOfficialCatalog(0, 1_000)).toBe(true);
    expect(shouldFetchOfficialCatalog(1_000, 1_000 + 5 * 60 * 1000 - 1)).toBe(false);
    expect(shouldFetchOfficialCatalog(1_000, 1_000 + 5 * 60 * 1000)).toBe(true);
  });

  it("只有成功且投影变化才通知", () => {
    expect(officialCatalogChanged({ ok: true, changed: true })).toBe(true);
    expect(officialCatalogChanged({ ok: true, changed: false })).toBe(false);
    expect(officialCatalogChanged({ ok: false, changed: true })).toBe(false);
  });


});

describe("目录核对只在自动化页定时，首页在新建任务或打开模型框时拉", () => {
  it("自动化页每 30 秒请求目录，应用根不再挂全局轮询", () => {
    const automationPage = readFileSync(
      resolve(import.meta.dir, "../automation/automation-page.tsx"),
      "utf8",
    );
    const appRoot = readFileSync(
      resolve(import.meta.dir, "../../shell/app-root.tsx"),
      "utf8",
    );
    const modelSelect = readFileSync(
      resolve(import.meta.dir, "../../../components/model-select.tsx"),
      "utf8",
    );
    const sessionRoute = readFileSync(
      resolve(import.meta.dir, "../../shell/session-route.tsx"),
      "utf8",
    );
    expect(automationPage).toContain("await refreshWorkspaceModels(");
    expect(automationPage).toContain("void refreshCatalog()");
    expect(automationPage).toContain("setInterval(refresh, 30000)");
    expect(appRoot).not.toContain("OfficialCatalogWatcher");
    expect(modelSelect).toContain("await refreshWorkspaceModels(workspaceId)");
    expect(modelSelect).not.toContain("refreshWorkspaceModelsIfStale");
    expect(sessionRoute).toContain("preserveReady: true");
  });
});

describe("目录刷新成功即失效 inner 判定集合", () => {
  it("只看 ok 不看 changed：渲染层缓存可能早于进程内目录就绪", () => {
    const source = readFileSync(resolve(import.meta.dir, "./refresh-workspace-models.ts"), "utf8");
    const start = source.indexOf("async function runRefresh(");
    const end = source.indexOf("export async function refreshWorkspaceModels(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = source.slice(start, end);
    const okAt = body.indexOf("if (result.ok) {");
    const invalidateAt = body.indexOf("invalidateInnerProviderIds();");
    const changedAt = body.indexOf("if (changed) {");
    // 失效必须在 changed 分支之外：目录就绪晚于首帧时，changed 恒为 false，
    // 只认 changed 会让旧的兜底集合活到进程结束（内部模型被当外部模型）。
    expect(okAt).toBeGreaterThan(-1);
    expect(invalidateAt).toBeGreaterThan(okAt);
    expect(changedAt).toBeGreaterThan(invalidateAt);
  });
});

describe("新建任务刷新模型目录", () => {
  it("统一新建入口每次主动刷新，避免同工作区命中旧目录", () => {
    const source = readFileSync(resolve(import.meta.dir, "../../shell/session-route.tsx"), "utf8");
    const start = source.indexOf("const handleStartNewTaskDraft = useCallback(");
    // handler 结束边界锚点：public 线无 selectedAppId 声明，用「新建任务」主入口注释定位。
    const end = source.indexOf("「新建任务」主入口", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const handler = source.slice(start, end);
    expect(handler).toContain("refreshWorkspaceModels(target || undefined)");
    expect(handler).not.toContain("refreshWorkspaceModelsIfStale");
    expect(handler).toContain("prepareWorkspaceModels(workspace,");
    expect(handler).toContain('purpose: "catalog"');
    expect(handler).toContain("force: true");
    expect(handler).toContain("preserveReady: true");
  });
});
