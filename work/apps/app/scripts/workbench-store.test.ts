import { describe, expect, it } from "bun:test";

import type { OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";
import type { FilePreviewTarget } from "../src/react-app/domains/session/artifacts/file-preview";
import { getWorkbenchMenuModes, useWorkbenchStore } from "../src/react-app/domains/session/panel/workbench-store";

/**
 * 工作台会话状态机(Phase 3e)。重点锁定 file-preview 的两种来源互斥:
 * - `artifactTarget`(工作区交付物,可编辑)与 `filePreview`(远端 URL,只读)不共存;
 * - 切 tab / 看工具详情会清掉二者。
 */
const store = () => useWorkbenchStore.getState();

const FILE: OpenTarget = {
  id: "file:report.md",
  kind: "file",
  value: "report.md",
  name: "report.md",
  preview: "markdown",
  confidence: 1,
  reason: "test",
};
const URL_TARGET: FilePreviewTarget = { url: "https://cos.example/x.md", name: "x.md" };

describe("浏览器适应宽度的会话状态", () => {
  it("默认关闭，切换视图保留，各会话独立，显式恢复后关闭", () => {
    const a = "fit-width-a";
    const b = "fit-width-b";
    store().setMode(a, "inner-browser");
    store().setMode(b, "inner-browser");
    expect(store().sessions[a].browserFitWidth).toBe(false);
    store().setBrowserFitWidth(a, true);
    store().setMode(a, "files");
    store().setMode(a, "inner-browser");
    expect(store().sessions[a].browserFitWidth).toBe(true);
    expect(store().sessions[b].browserFitWidth).toBe(false);
    store().setBrowserFitWidth(a, false);
    expect(store().sessions[a].browserFitWidth).toBe(false);
  });
});

describe("workbench menu modes", () => {
  it("exposes only Lingxi as the desktop browser entry", () => {
    expect(getWorkbenchMenuModes(true)).toEqual(["files", "todos", "inner-browser"]);
  });

  it("keeps native browser entries out of the web menu", () => {
    expect(getWorkbenchMenuModes(false)).toEqual(["files", "todos"]);
  });
});

describe("workbench-store artifact/file-preview mutual exclusion", () => {
  it("openArtifact 进 file-preview 且只留 artifactTarget", () => {
    store().openArtifact("s1", FILE);
    const s = store().sessions["s1"]!;
    expect(s.mode).toBe("file-preview");
    expect(s.artifactTarget?.id).toBe("file:report.md");
    expect(s.filePreview).toBeNull();
  });

  it("openFilePreview 清掉 artifactTarget(反之亦然)", () => {
    store().openArtifact("s2", FILE);
    store().openFilePreview("s2", URL_TARGET);
    const s = store().sessions["s2"]!;
    expect(s.filePreview?.url).toBe("https://cos.example/x.md");
    expect(s.artifactTarget).toBeNull();
  });

  it("openArtifact 清掉 filePreview", () => {
    store().openFilePreview("s3", URL_TARGET);
    store().openArtifact("s3", FILE);
    const s = store().sessions["s3"]!;
    expect(s.artifactTarget?.id).toBe("file:report.md");
    expect(s.filePreview).toBeNull();
  });

  it("setMode(切 tab) 清掉 artifactTarget", () => {
    store().openArtifact("s4", FILE);
    store().setMode("s4", "files");
    const s = store().sessions["s4"]!;
    expect(s.mode).toBe("files");
    expect(s.artifactTarget).toBeNull();
    expect(s.filePreview).toBeNull();
  });

  it("supports the Lingxi browser primary mode", () => {
    store().openArtifact("s-inner-browser", FILE);
    store().setMode("s-inner-browser", "inner-browser");
    expect(store().sessions["s-inner-browser"]?.mode).toBe("inner-browser");
    expect(store().sessions["s-inner-browser"]?.artifactTarget).toBeNull();
    expect(store().sessions["s-inner-browser"]?.filePreview).toBeNull();
  });

  it("openTool(看工具详情) 清掉 artifactTarget", () => {
    store().openArtifact("s5", FILE);
    store().openTool("s5", "call_1");
    const s = store().sessions["s5"]!;
    expect(s.mode).toBe("tool");
    expect(s.toolCallId).toBe("call_1");
    expect(s.artifactTarget).toBeNull();
  });
});
