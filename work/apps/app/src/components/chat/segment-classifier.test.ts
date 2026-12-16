import { describe, expect, test } from "bun:test";
import type { UIMessage } from "ai";

import { classifyMessageSegments, type ClassifiedGroup, type DeliverableRow } from "./segment-classifier";
import type { UIMessageWithIndex } from "./utils";

// ── Test helpers ──────────────────────────────────────────────────

type PartInput = UIMessage["parts"][number];

function makeItems(partsPerStep: PartInput[][]): UIMessageWithIndex[] {
  return partsPerStep.map((parts, i) => ({
    index: i,
    message: {
      id: `msg-${i}`,
      role: "assistant" as const,
      parts,
    } as UIMessage,
  }));
}

function textPart(text: string): PartInput {
  return { type: "text", text };
}

function reasoningPart(text: string, state: "streaming" | "done" = "done"): PartInput {
  return { type: "reasoning", text, state } as PartInput;
}

function filePart(url: string, filename?: string): PartInput {
  return { type: "file", url, filename, mediaType: "text/plain" } as PartInput;
}

function dynamicToolPart(
  toolName: string,
  input: Record<string, unknown> = {},
  state: "output-available" | "running" | "output-error" = "output-available",
  toolCallId?: string,
): PartInput {
  return {
    type: "dynamic-tool",
    toolName,
    input,
    state,
    toolCallId: toolCallId ?? undefined,
    ...(state === "output-available" ? { output: "" } : {}),
  } as PartInput;
}

function resultFilePart(path: string, title?: string, toolCallId?: string): PartInput {
  return dynamicToolPart("result_file", {
    output_path: path,
    ...(title ? { title } : {}),
  }, "output-available", toolCallId);
}

function resultFileMultiPart(paths: string[], title?: string, toolCallId?: string): PartInput {
  return dynamicToolPart("result_file", {
    output_paths: paths,
    ...(title ? { title } : {}),
  }, "output-available", toolCallId);
}

function resultUrlPart(url: string, title?: string, toolCallId?: string): PartInput {
  return dynamicToolPart("result_url", {
    output_url: url,
    ...(title ? { title } : {}),
  }, "output-available", toolCallId);
}

function bashPart(toolCallId?: string): PartInput {
  return dynamicToolPart("bash", { command: "echo hello" }, "output-available", toolCallId);
}

function taskPart(toolCallId?: string): PartInput {
  return dynamicToolPart("task", { prompt: "do something" }, "running", toolCallId);
}

// ── Tests ──────────────────────────────────────────────────────────

describe("classifyMessageSegments", () => {
  // ── 1. 纯对话判定 ──────────────────────────────────────────────

  describe("isConversational", () => {
    test("仅 text parts → 纯对话", () => {
      const items = makeItems([
        [textPart("hello")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.isConversational).toBe(true);
    });

    test("text + reasoning → 非纯对话（reasoning 算非对话 part）", () => {
      const items = makeItems([
        [textPart("answer"), reasoningPart("thinking...")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.isConversational).toBe(false);
    });

    test("包含 file part → 非纯对话", () => {
      const items = makeItems([
        [textPart("here's the file"), filePart("https://example.com/doc.pdf")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.isConversational).toBe(false);
    });

    test("包含普通 dynamic-tool → 非纯对话", () => {
      const items = makeItems([
        [bashPart(), textPart("done")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.isConversational).toBe(false);
    });

    test("包含 task dynamic-tool + text → 仍是纯对话（task 被排除在非对话 part 外）", () => {
      const items = makeItems([
        [taskPart(), textPart("sub-session done")],
      ]);
      const result = classifyMessageSegments(items);
      // task dynamic-tool 被显式排除在 nonConversationalPart 判定外
      // text 也不是 nonConversationalPart → isConversational 保持 true
      expect(result.isConversational).toBe(true);
    });

    test("包含 result_file → 非纯对话", () => {
      const items = makeItems([
        [textPart("done"), resultFilePart("/out/result.txt")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.isConversational).toBe(false);
    });

    test("空 items → 纯对话（无任何 part）", () => {
      const result = classifyMessageSegments([]);
      expect(result.isConversational).toBe(true);
    });
  });

  // ── 2. step 级切分 ──────────────────────────────────────────────

  describe("step segmentation", () => {
    test("空 items → resultStepIndex=null, processStepIndices=[]", () => {
      const result = classifyMessageSegments([]);
      expect(result.processStepIndices).toEqual([]);
      expect(result.resultStepIndex).toBeNull();
    });

    test("所有 step 都无内容 → 全部进 process, result=null", () => {
      const items = makeItems([
        [reasoningPart("thinking...")],
        [reasoningPart("more thinking")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0, 1]);
      expect(result.resultStepIndex).toBeNull();
    });

    test("单条有内容 step → process=[], result=0", () => {
      const items = makeItems([
        [textPart("hello")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([]);
      expect(result.resultStepIndex).toBe(0);
    });

    test("多条 step, 最后一条有内容 → 最后一条=result, 其余=process", () => {
      const items = makeItems([
        [bashPart()],          // step 0: dynamic-tool 无 text → 无内容
        [textPart("result")],  // step 1: text → 有内容
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0]);
      expect(result.resultStepIndex).toBe(1);
    });

    test("多条有内容 step → 最后一条=result, 其余=process", () => {
      const items = makeItems([
        [textPart("step 1")],
        [bashPart(), textPart("step 2")],
        [textPart("final")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0, 1]);
      expect(result.resultStepIndex).toBe(2);
    });

    test("中间 step 无内容 → 仍按索引切分", () => {
      const items = makeItems([
        [textPart("step 1")],
        [reasoningPart("only reasoning")],  // 无 text/file/tool → 无内容
        [textPart("step 3")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0, 1]);
      expect(result.resultStepIndex).toBe(2);
    });

    test("task tool 不算 content, 但 text 仍算", () => {
      const items = makeItems([
        [taskPart()],                     // task 不算 content
        [textPart("sub-session done")],   // text 算 content
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0]);
      expect(result.resultStepIndex).toBe(1);
    });

    test("仅 task tool 无 text → 该 step 无内容", () => {
      const items = makeItems([
        [taskPart()],
        [textPart("final")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0]);
      expect(result.resultStepIndex).toBe(1);
    });
  });

  // ── 3. 产物收集（result_file） ──────────────────────────────────

  describe("result_file deliverables", () => {
    test("单文件产物", () => {
      const items = makeItems([
        [resultFilePart("/out/report.pdf", "Report")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(1);
      expect(result.deliverableRows).toHaveLength(1);
      const row = result.deliverableRows[0];
      expect(row.kind).toBe("file");
      expect(row.path).toBe("/out/report.pdf");
      expect(row.displayName).toBe("Report");
      expect(row.sourceStepIndex).toBe(0);
    });

    test("多文件产物（output_paths）", () => {
      const items = makeItems([
        [resultFileMultiPart(["/out/a.pdf", "/out/b.pdf"], "Group")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(2);
      expect(result.deliverableRows.map((r) => r.path)).toEqual(["/out/a.pdf", "/out/b.pdf"]);
    });

    test("跨 step 收集多个 result_file", () => {
      const items = makeItems([
        [resultFilePart("/out/a.pdf", "A")],
        [resultFilePart("/out/b.pdf", "B"), textPart("done")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(2);
      expect(result.deliverableRows.map((r) => r.path)).toEqual(["/out/a.pdf", "/out/b.pdf"]);
      expect(result.deliverableRows[0].sourceStepIndex).toBe(0);
      expect(result.deliverableRows[1].sourceStepIndex).toBe(1);
    });

    test("路径去重（同一路径只计一次）", () => {
      const items = makeItems([
        [resultFilePart("/out/report.pdf")],
        [resultFilePart("/out/report.pdf")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(1);
    });

    test("Windows 反斜杠路径规范化去重", () => {
      const items = makeItems([
        [resultFilePart("C:\\Out\\Report.pdf")],
        [resultFilePart("c:/out/report.pdf")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(1);
    });

    test("混合正斜杠+反斜杠去重", () => {
      const items = makeItems([
        [resultFilePart("/out/report.pdf")],
        [resultFilePart("\\out\\report.pdf")],
      ]);
      const result = classifyMessageSegments(items);
      // normalizeDeliverableKey: trim → replace \ with / → toLowerCase
      // "/out/report.pdf" → "/out/report.pdf"
      // "\out\report.pdf" → "/out/report.pdf"
      expect(result.deliverableCount).toBe(1);
    });

    test("有产物 + text → resultFileRows 与 text 并存", () => {
      const items = makeItems([
        [resultFilePart("/out/result.txt"), textPart("生成完毕")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(1);
      expect(result.resultStepIndex).toBe(0);
      expect(result.processStepIndices).toEqual([]);
    });
  });

  // ── 4. 产物收集（result_url） ──────────────────────────────────

  describe("result_url deliverables", () => {
    test("单个 URL 产物", () => {
      const items = makeItems([
        [resultUrlPart("https://example.com/report", "Report Link")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(1);
      const row = result.deliverableRows[0];
      expect(row.kind).toBe("url");
      expect(row.url).toBe("https://example.com/report");
      expect(row.displayName).toBe("Report Link");
      expect(row.sourceStepIndex).toBe(0);
    });

    test("URL 去重", () => {
      const items = makeItems([
        [resultUrlPart("https://example.com/same")],
        [resultUrlPart("https://example.com/same")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(1);
    });

    test("空 URL 被过滤", () => {
      const items = makeItems([
        [resultUrlPart("")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(0);
    });
  });

  // ── 5. 混合产物类型 ────────────────────────────────────────────

  describe("mixed deliverables", () => {
    test("result_file + result_url 混合", () => {
      const items = makeItems([
        [resultFilePart("/out/a.pdf", "A"), resultUrlPart("https://ex.com/b", "B")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(2);
      expect(result.deliverableRows[0].kind).toBe("file");
      expect(result.deliverableRows[1].kind).toBe("url");
    });

    test("deliverableCount === deliverableRows.length", () => {
      const items = makeItems([
        [resultFilePart("/out/a.pdf")],
        [resultFilePart("/out/b.pdf"), resultUrlPart("https://ex.com/c")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableCount).toBe(result.deliverableRows.length);
      expect(result.deliverableCount).toBe(3);
    });
  });

  // ── 6. 边界场景 ─────────────────────────────────────────────────

  describe("edge cases", () => {
    test("items 中的 items 字段原样引用不拷贝", () => {
      const items = makeItems([[textPart("hello")]]);
      const result = classifyMessageSegments(items);
      expect(result.items).toBe(items);
    });

    test("纯 reasoning step 不算内容但仍进 process, 且 isConversational=false", () => {
      const items = makeItems([
        [reasoningPart("thinking...")],
        [reasoningPart("still thinking...")],
      ]);
      const result = classifyMessageSegments(items);
      // reasoning 不算内容 → 无 content，resultStepIndex=null
      expect(result.processStepIndices).toEqual([0, 1]);
      expect(result.resultStepIndex).toBeNull();
      // reasoning 算 nonConversational → isConversational=false
      expect(result.isConversational).toBe(false);
    });

    test("动态工具 state 不影响内容判定（running 也算内容）", () => {
      const runningTool = dynamicToolPart("bash", { command: "ls" }, "running");
      const items = makeItems([
        [runningTool],
      ]);
      const result = classifyMessageSegments(items);
      // bash dynamic-tool (non-task) 算 content
      expect(result.resultStepIndex).toBe(0);
      expect(result.isConversational).toBe(false);
    });

    test("deliverable id 格式正确（file: toolCallId-pathIndex, url: toolCallId）", () => {
      const items = makeItems([
        [resultFilePart("/out/a.pdf", undefined, "call-0")],
        [resultFileMultiPart(["/out/b.pdf", "/out/c.pdf"], undefined, "call-1")],
        [resultUrlPart("https://ex.com/d", undefined, "call-2")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableRows.map((r) => r.id)).toEqual([
        "call-0-0",
        "call-1-0",
        "call-1-1",
        "call-2",
      ]);
    });

    test("sourceStepIndex 正确标记每个产物的来源 step", () => {
      const items = makeItems([
        [resultFilePart("/out/a.pdf")],
        [textPart("processing...")],
        [resultFilePart("/out/b.pdf"), resultUrlPart("https://ex.com/c")],
      ]);
      const result = classifyMessageSegments(items);
      expect(result.deliverableRows[0].sourceStepIndex).toBe(0);
      expect(result.deliverableRows[1].sourceStepIndex).toBe(2);
      expect(result.deliverableRows[2].sourceStepIndex).toBe(2);
    });
  });

  // ── 7. 回归：流式中始终拆分 ─────────────────────────────────────

  describe("streaming invariant", () => {
    test("流式中（有内容的只有最后一条）也做 process/result 拆分", () => {
      const items = makeItems([
        [bashPart()],                     // step 0: bash 算 content
        [textPart("partial result")],     // step 1: text 算 content（最后一条）
      ]);
      const result = classifyMessageSegments(items);
      expect(result.processStepIndices).toEqual([0]);
      expect(result.resultStepIndex).toBe(1);
    });

    test("流式中新 step 到来时旧 result 迁回 process（通过索引验证）", () => {
      // 先只有一条 content
      const firstPass = makeItems([
        [textPart("first")],
      ]);
      const r1 = classifyMessageSegments(firstPass);
      expect(r1.processStepIndices).toEqual([]);
      expect(r1.resultStepIndex).toBe(0);

      // 新 step 到来，旧 step 0 应迁回 process
      const secondPass = makeItems([
        [textPart("first")],
        [textPart("second")],
      ]);
      const r2 = classifyMessageSegments(secondPass);
      expect(r2.processStepIndices).toEqual([0]);
      expect(r2.resultStepIndex).toBe(1);
    });
  });
});
