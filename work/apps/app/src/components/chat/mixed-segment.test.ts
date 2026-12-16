import { describe, expect, it } from "bun:test";
import type { DynamicToolUIPart, ToolUIPart } from "ai";

import {
  type MixedSegmentItem,
  type MixedRun,
  shouldCollapseMixed,
  buildMixedTitle,
  computeMixedRuns,
  getMixedLatestState,
} from "./message-list";

// ============================================================
// 测试目标：验证 MixedSegmentCollapse 的纯逻辑部分
//   - shouldCollapseMixed：合并触发条件
//   - buildMixedTitle：命名规则（深度思考不参与命名）
//   - computeMixedRuns：reasoning 打断工具合并
//   - getMixedLatestState：最新状态映射
// ============================================================

// ---- 测试用工具 part 构造器 ----
function bashPart(toolCallId: string, command = "ls", description = "list files"): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "bash",
    toolCallId,
    state: "output-available",
    input: { command, description },
    output: "",
  } as DynamicToolUIPart;
}

function readPart(toolCallId: string, filePath: string): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "read",
    toolCallId,
    state: "output-available",
    input: { filePath },
    output: "",
  } as DynamicToolUIPart;
}

function writePart(toolCallId: string, filePath: string): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "write",
    toolCallId,
    state: "output-available",
    input: { filePath, content: "" },
    output: "",
  } as DynamicToolUIPart;
}

function editPart(toolCallId: string, filePath: string): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "edit",
    toolCallId,
    state: "output-available",
    input: { filePath, content: "", oldContent: "", newContent: "" },
    output: "",
  } as DynamicToolUIPart;
}

function skillPart(toolCallId: string, name: string): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "skill",
    toolCallId,
    state: "output-available",
    input: { name },
    output: "",
  } as DynamicToolUIPart;
}

// ---- 辅助：直接构造 MixedSegmentItem（避免联合类型收窄问题） ----
function toolItem(part: ToolUIPart | DynamicToolUIPart, key: number): MixedSegmentItem {
  return { kind: "tool" as const, group: { kind: "tool" as const, part }, key };
}

function reasoningItem(text: string, key: number, isStreaming = false): MixedSegmentItem {
  return { kind: "reasoning" as const, group: { kind: "reasoning" as const, text, isStreaming, partId: null }, key };
}

// 构造 output-error 的 bash part（需提供 errorText）
function bashErrorPart(toolCallId: string, errorText = "error"): DynamicToolUIPart {
  return {
    type: "dynamic-tool",
    toolName: "bash",
    toolCallId,
    state: "output-error",
    input: { command: "fail", description: "fail" },
    errorText,
  } as unknown as DynamicToolUIPart;
}

// 空的 skillDisplayNames（测试不依赖 display name 映射）
const EMPTY_SKILL_NAMES: Readonly<Record<string, string>> = {};

// ============================================================
// 测试用例
// ============================================================

describe("shouldCollapseMixed 合并触发条件", () => {
  it("单个 tool 不合并", () => {
    const items: MixedSegmentItem[] = [toolItem(bashPart("c1"), 0)];
    expect(shouldCollapseMixed(items)).toBe(false);
  });

  it("单个 reasoning 不合并", () => {
    const items: MixedSegmentItem[] = [reasoningItem("思考中", 0)];
    expect(shouldCollapseMixed(items)).toBe(false);
  });

  it("tool + reasoning 合并（数量=2）", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考中", 1),
    ];
    expect(shouldCollapseMixed(items)).toBe(true);
  });

  it("reasoning + tool 合并（数量=2）", () => {
    const items: MixedSegmentItem[] = [
      reasoningItem("思考中", 0),
      toolItem(bashPart("c1"), 1),
    ];
    expect(shouldCollapseMixed(items)).toBe(true);
  });

  it("多个 tool + reasoning 合并（数量>2）", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      toolItem(bashPart("c2"), 1),
      reasoningItem("思考中", 2),
    ];
    expect(shouldCollapseMixed(items)).toBe(true);
  });

  it("tool + reasoning + tool 合并（reasoning 居中）", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考中", 1),
      toolItem(bashPart("c2"), 2),
    ];
    expect(shouldCollapseMixed(items)).toBe(true);
  });
});

describe("buildMixedTitle 命名规则（深度思考不参与命名）", () => {
  it("bash + reasoning → 标题只含工具标签", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考", 1),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("运行命令");
  });

  it("read + edit + reasoning → 工具标签去重 + 文件名", () => {
    const items: MixedSegmentItem[] = [
      toolItem(readPart("c1", "/src/app.js"), 0),
      toolItem(editPart("c2", "/src/config.json"), 1),
      reasoningItem("思考", 2),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    // 工具标签之间用「、」连接，同一标签内的文件名用「，」分隔。
    expect(title).toBe("读取文件、修改文件 app.js，config.json");
  });

  it("skill + reasoning → 工具标签 + 技能名", () => {
    const items: MixedSegmentItem[] = [
      toolItem(skillPart("c1", "poster-skill"), 0),
      reasoningItem("思考", 1),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("加载技能 poster-skill");
  });

  it("bash + reasoning + bash → 去重后只显示一个「运行命令」", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考", 1),
      toolItem(bashPart("c2"), 2),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("运行命令");
  });

  it("read + reasoning + bash → 多类型标签 + 文件名", () => {
    const items: MixedSegmentItem[] = [
      toolItem(readPart("c1", "/src/app.js"), 0),
      reasoningItem("思考", 1),
      toolItem(bashPart("c2"), 2),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("读取文件、运行命令 app.js");
  });

  it("read + write + edit + reasoning + skill → 文件名超过2个用省略号", () => {
    const items: MixedSegmentItem[] = [
      toolItem(readPart("c1", "/src/a.js"), 0),
      toolItem(writePart("c2", "/src/b.js"), 1),
      toolItem(editPart("c3", "/src/c.js"), 2),
      reasoningItem("思考", 3),
      toolItem(skillPart("c4", "poster-skill"), 4),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("读取文件、写入文件、修改文件、加载技能 a.js，b.js…");
  });

  it("reasoning + bash → reasoning 在前，标题仍只显示工具标签", () => {
    const items: MixedSegmentItem[] = [
      reasoningItem("思考", 0),
      toolItem(bashPart("c1"), 1),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("运行命令");
  });
});

describe("computeMixedRuns reasoning 打断工具合并", () => {
  it("bash + reasoning → 1 个 single-tool + 1 个 reasoning", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考", 1),
    ];
    const runs = computeMixedRuns(items);
    expect(runs).toHaveLength(2);
    expect(runs[0].kind).toBe("single-tool");
    expect(runs[1].kind).toBe("reasoning");
  });

  it("bash + bash + reasoning → 1 个 merged-tool + 1 个 reasoning", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      toolItem(bashPart("c2"), 1),
      reasoningItem("思考", 2),
    ];
    const runs = computeMixedRuns(items);
    expect(runs).toHaveLength(2);
    expect(runs[0].kind).toBe("merged-tool");
    expect((runs[0] as { parts: unknown[] }).parts).toHaveLength(2);
    expect(runs[1].kind).toBe("reasoning");
  });

  it("bash + reasoning + bash → reasoning 打断，前后 bash 分别为 single-tool", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考", 1),
      toolItem(bashPart("c2"), 2),
    ];
    const runs = computeMixedRuns(items);
    expect(runs).toHaveLength(3);
    expect(runs[0].kind).toBe("single-tool");
    expect(runs[1].kind).toBe("reasoning");
    expect(runs[2].kind).toBe("single-tool");
  });

  it("read + edit + reasoning + bash → 仅同类合并：read、edit 各自单个", () => {
    const items: MixedSegmentItem[] = [
      toolItem(readPart("c1", "/src/a.js"), 0),
      toolItem(editPart("c2", "/src/b.js"), 1),
      reasoningItem("思考", 2),
      toolItem(bashPart("c3"), 3),
    ];
    const runs = computeMixedRuns(items);
    // computeMergedRuns 只在 fileToolKind / webToolKind / bashToolKind / skillToolKind
    // 同类时才合并：read 与 edit 是不同 kind，不能跨类合并成一段。
    expect(runs).toHaveLength(4);
    expect(runs.map((run) => run.kind)).toEqual([
      "single-tool",
      "single-tool",
      "reasoning",
      "single-tool",
    ]);
  });

  it("reasoning + bash + bash → reasoning 在前，后半合并", () => {
    const items: MixedSegmentItem[] = [
      reasoningItem("思考", 0),
      toolItem(bashPart("c1"), 1),
      toolItem(bashPart("c2"), 2),
    ];
    const runs = computeMixedRuns(items);
    expect(runs).toHaveLength(2);
    expect(runs[0].kind).toBe("reasoning");
    expect(runs[1].kind).toBe("merged-tool");
  });

  it("保持原始顺序：read + reasoning + write + reasoning + bash", () => {
    const items: MixedSegmentItem[] = [
      toolItem(readPart("c1", "/src/a.js"), 0),
      reasoningItem("思考1", 1),
      toolItem(writePart("c2", "/src/b.js"), 2),
      reasoningItem("思考2", 3),
      toolItem(bashPart("c3"), 4),
    ];
    const runs = computeMixedRuns(items);
    expect(runs).toHaveLength(5);
    expect(runs.map((r) => r.kind)).toEqual([
      "single-tool",
      "reasoning",
      "single-tool",
      "reasoning",
      "single-tool",
    ]);
  });
});

describe("getMixedLatestState 最新状态映射", () => {
  it("最后一个为 tool → 返回 tool.state", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      toolItem(bashErrorPart("c2"), 1),
    ];
    expect(getMixedLatestState(items)).toBe("output-error");
  });

  it("最后一个为 reasoning 且 isStreaming=true → input-streaming", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考中", 1, true),
    ];
    expect(getMixedLatestState(items)).toBe("input-streaming");
  });

  it("最后一个为 reasoning 且 isStreaming=false → output-available", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1"), 0),
      reasoningItem("思考完", 1, false),
    ];
    expect(getMixedLatestState(items)).toBe("output-available");
  });
});

describe("buildMixedTitle 边界情况", () => {
  it("只有 bash 的混合段 → 标题不含文件名（bash 命令不进入命名）", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1", "npm install", "install deps"), 0),
      reasoningItem("思考", 1),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("运行命令");
  });

  it("混合段中 bash 命令描述不进入命名，但 bash 的标签进入", () => {
    const items: MixedSegmentItem[] = [
      toolItem(bashPart("c1", "ls", "list"), 0),
      toolItem(readPart("c2", "/src/app.js"), 1),
      reasoningItem("思考", 2),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("运行命令、读取文件 app.js");
  });

  it("同类型工具重复出现只显示一次标签", () => {
    const items: MixedSegmentItem[] = [
      toolItem(readPart("c1", "/src/a.js"), 0),
      toolItem(readPart("c2", "/src/b.js"), 1),
      toolItem(readPart("c3", "/src/c.js"), 2),
      reasoningItem("思考", 3),
    ];
    const { title } = buildMixedTitle(items, EMPTY_SKILL_NAMES);
    expect(title).toBe("读取文件 a.js，b.js…");
  });
});
