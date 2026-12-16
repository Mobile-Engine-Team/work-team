import { describe, expect, test } from "bun:test";

import { collectResultFileRecords } from "./result-file-records.js";

function resultFilePart(input: {
  output?: unknown;
  metadata?: Record<string, unknown>;
}) {
  return {
    info: { id: "assistant-1", sessionID: "session-1", role: "assistant" },
    parts: [
      {
        id: "part-1",
        messageID: "assistant-1",
        sessionID: "session-1",
        type: "tool",
        tool: "result_file",
        state: {
          status: "completed",
          output: input.output,
          metadata: input.metadata,
        },
      },
    ],
  };
}

describe("collectResultFileRecords", () => {
  test("只把 source 记录中 delivered 的成功路径作为可访问源文件", () => {
    const records = collectResultFileRecords([
      resultFilePart({
        output: JSON.stringify({
          ok: true,
          deliveryMode: "source",
          delivered: ["reports/final.md", "C:\\Users\\Lenovo\\Desktop\\final.pptx"],
          outputPaths: ["reports/final.md", "missing.pdf", "C:\\Users\\Lenovo\\Desktop\\final.pptx"],
          skipped: [{ path: "missing.pdf", reason: "不存在" }],
        }),
      }),
    ]);

    expect(records).toEqual([
      {
        deliveryMode: "source",
        delivered: ["reports/final.md", "C:\\Users\\Lenovo\\Desktop\\final.pptx"],
        outputPaths: ["reports/final.md", "missing.pdf", "C:\\Users\\Lenovo\\Desktop\\final.pptx"],
      },
    ]);
  });

  test("兜底 part 可从 metadata 读取 source 模式，output 对象和 JSON 字符串均支持", () => {
    const records = collectResultFileRecords([
      resultFilePart({
        metadata: { mobileworkFinalizer: true, resultFileDeliveryMode: "source" },
        output: {
          ok: true,
          delivered: ["final.docx"],
          outputPaths: ["final.docx"],
        },
      }),
    ]);

    expect(records).toEqual([
      {
        deliveryMode: "source",
        delivered: ["final.docx"],
        outputPaths: ["final.docx"],
      },
    ]);
  });

  test("保留 outbox 与无模式历史记录，但绝不把 input 中未成功的路径算进 delivered", () => {
    const records = collectResultFileRecords([
      resultFilePart({
        output: JSON.stringify({
          ok: true,
          deliveryMode: "outbox",
          delivered: ["session-1/final.xlsx"],
          outputPaths: ["final.xlsx"],
        }),
      }),
      resultFilePart({
        output: JSON.stringify({ ok: true, delivered: ["session-1/old.pdf"], outputPaths: ["old.pdf"] }),
      }),
      resultFilePart({
        output: JSON.stringify({
          ok: false,
          deliveryMode: "source",
          delivered: [],
          outputPaths: ["C:\\private.txt"],
        }),
      }),
    ]);

    expect(records).toEqual([
      {
        deliveryMode: "outbox",
        delivered: ["session-1/final.xlsx"],
        outputPaths: ["final.xlsx"],
      },
      {
        deliveryMode: "legacy",
        delivered: ["session-1/old.pdf"],
        outputPaths: ["old.pdf"],
      },
      {
        deliveryMode: "source",
        delivered: [],
        outputPaths: ["C:\\private.txt"],
      },
    ]);
  });

  test("忽略非 result_file、运行中和不可解析输出", () => {
    const records = collectResultFileRecords([
      {
        info: { id: "assistant-1", sessionID: "session-1", role: "assistant" },
        parts: [
          { id: "1", messageID: "assistant-1", sessionID: "session-1", type: "tool", tool: "bash", state: { status: "completed", output: "{}" } },
          { id: "2", messageID: "assistant-1", sessionID: "session-1", type: "tool", tool: "result_file", state: { status: "running", output: "{}" } },
          { id: "3", messageID: "assistant-1", sessionID: "session-1", type: "tool", tool: "result_file", state: { status: "completed", output: "not-json" } },
        ],
      },
    ]);

    expect(records).toEqual([]);
  });
});
