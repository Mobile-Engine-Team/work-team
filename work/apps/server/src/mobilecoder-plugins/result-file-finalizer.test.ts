import { describe, expect, it } from "bun:test";

function user(id: string) {
  return { info: { id, role: "user" }, parts: [] };
}

function assistant(id: string, parts: unknown[] = []) {
  return { info: { id, role: "assistant" }, parts };
}

function textPart(text: string) {
  return { type: "text", text };
}

function resultFilePart(
  id: string,
  input: unknown,
  metadata: Record<string, unknown> = {},
) {
  return {
    id,
    type: "tool",
    tool: "result_file",
    state: {
      status: "completed",
      input,
      output: "{}",
      title: "result_file",
      metadata,
      time: { start: 1, end: 2 },
    },
  };
}

function fileWritePart(
  tool: "write" | "write_file" | "edit" | "edit_file" | "bash",
  path: string,
  status: "completed" | "error" | "pending" = "completed",
) {
  return {
    type: "tool",
    tool,
    state: {
      status,
      input: tool === "edit" || tool === "edit_file"
        ? { filePath: path, oldString: "old", newString: "new" }
        : { filePath: path, content: "content" },
      output: "ok",
      title: tool,
      time: { start: 1, end: 2 },
    },
  };
}

describe("result file finalizer", () => {
  it("只扫描当前轮全部 assistant/tool 消息，不受最后纯文本总结影响", async () => {
    const {
      collectRoundResultFilePaths,
      currentResultFileRound,
    } = await import("./result-file-finalizer.js");

    const messages = [];
    for (let index = 1; index <= 9; index += 1) {
      messages.push(user(`u${index}`), assistant(`a${index}`, [textPart(`round ${index}`)]));
    }
    messages.push(
      user("u10"),
      assistant("a10-tools", [
        resultFilePart("p1", { path: "report.docx" }),
        resultFilePart("p2", { paths: ["data.xlsx", "chart.png"] }),
      ]),
      assistant("a10-summary", [textPart("全部交付物已经完成。")]),
    );

    const round = currentResultFileRound(messages);

    expect(round?.userMessageId).toBe("u10");
    expect(round?.lastAssistantMessageId).toBe("a10-summary");
    expect(round ? collectRoundResultFilePaths(round) : []).toEqual([
      "report.docx",
      "data.xlsx",
      "chart.png",
    ]);
  });

  it("当前轮已有匹配的持久化结束兜底 part 时直接判定完成", async () => {
    const {
      currentResultFileRound,
      hasPersistedResultFileFinalizer,
    } = await import("./result-file-finalizer.js");

    const round = currentResultFileRound([
      user("u1"),
      assistant("a1", [
        resultFilePart(
          "final",
          { output_paths: ["report.docx"] },
          { mobileworkFinalizer: true, roundUserMessageID: "u1" },
        ),
      ]),
    ]);

    expect(round && hasPersistedResultFileFinalizer(round)).toBe(true);
  });

  it("收集当前轮成功 write/edit 的交付文件并与主动登记去重", async () => {
    const {
      collectRoundResultFilePaths,
      currentResultFileRound,
    } = await import("./result-file-finalizer.js");

    const desktopHtml = "/Users/mobilework/Desktop/广州美食.html";
    const round = currentResultFileRound([
      user("u1"),
      assistant("a1-tools", [
        fileWritePart("write", desktopHtml),
        fileWritePart("edit", desktopHtml),
        fileWritePart("write_file", "reports/final.pdf"),
        resultFilePart("explicit", { output_paths: ["reports/final.pdf"] }),
      ]),
      assistant("a1-summary", [textPart("已完成。")]),
    ]);

    expect(round ? collectRoundResultFilePaths(round) : []).toEqual([
      desktopHtml,
      "reports/final.pdf",
    ]);
  });

  it("不从失败写入、bash、正文或非交付文件收集路径", async () => {
    const {
      collectRoundResultFilePaths,
      currentResultFileRound,
    } = await import("./result-file-finalizer.js");

    const round = currentResultFileRound([
      user("u1"),
      assistant("a1-tools", [
        fileWritePart("write", "/Users/mobilework/Desktop/failed.html", "error"),
        fileWritePart("edit_file", "/Users/mobilework/Desktop/pending.pdf", "pending"),
        fileWritePart("bash", "/Users/mobilework/Desktop/from-stdout.html"),
        fileWritePart("write", "/Users/mobilework/Desktop/run.log"),
        fileWritePart("edit", "/Users/mobilework/Desktop/cache.tmp"),
        textPart("已生成 /Users/mobilework/Desktop/from-text.html"),
      ]),
    ]);

    expect(round ? collectRoundResultFilePaths(round) : []).toEqual([]);
  });

  it("把快照差异和部分主动登记合并为一个持久化汇总 part", async () => {
    const { createResultFileFinalizer } = await import("./result-file-finalizer.js");
    const persisted: unknown[] = [];
    const registrations: string[][] = [];
    const snapshots = [
      new Map([["existing.pdf", { size: 1, mtimeMs: 1 }]]),
      new Map([
        ["existing.pdf", { size: 2, mtimeMs: 2 }],
        ["data.xlsx", { size: 3, mtimeMs: 3 }],
      ]),
    ];

    const finalizer = createResultFileFinalizer({
      worktree: "/workspace",
      captureSnapshot: async () => snapshots.shift() ?? new Map(),
      loadMessages: async () => [
        user("u1"),
        assistant("a1-tools", [
          resultFilePart("active", { output_path: "existing.pdf" }),
        ]),
        assistant("a1-summary", [textPart("已完成。")]),
      ],
      registerFiles: async (input) => {
        registrations.push(input.outputPaths);
        return {
          ok: true,
          deliveryMode: "source",
          delivered: input.outputPaths.map((path) => `s1/${path}`),
          outputPaths: input.outputPaths,
          skipped: [],
          label: input.label,
        };
      },
      persistPart: async (input) => {
        persisted.push(input);
      },
      warn: () => undefined,
    });

    await finalizer.startRound("s1", "u1");
    await finalizer.finishRound("s1");

    expect(registrations).toEqual([["existing.pdf", "data.xlsx"]]);
    expect(persisted).toHaveLength(1);

    const persistence = persisted[0];
    const part = persistence && typeof persistence === "object"
      ? Reflect.get(persistence, "part")
      : undefined;
    const state = part && typeof part === "object" ? Reflect.get(part, "state") : undefined;
    const input = state && typeof state === "object" ? Reflect.get(state, "input") : undefined;
    const metadata = state && typeof state === "object" ? Reflect.get(state, "metadata") : undefined;

    expect(input).toEqual({
      output_paths: ["existing.pdf", "data.xlsx"],
      label: "本轮交付文件",
    });
    expect(metadata).toEqual({
      mobileworkFinalizer: true,
      roundUserMessageID: "u1",
      resultFileDeliveryMode: "source",
    });
  });

  it("把工作区外可信写入登记为 source 并持久化精确源路径", async () => {
    const { createResultFileFinalizer } = await import("./result-file-finalizer.js");
    const desktopHtml = "/Users/mobilework/Desktop/广州美食.html";
    const registrations: string[][] = [];
    const persisted: unknown[] = [];

    const finalizer = createResultFileFinalizer({
      worktree: "/workspace",
      captureSnapshot: async () => new Map(),
      loadMessages: async () => [
        user("u1"),
        assistant("a1-tools", [fileWritePart("write", desktopHtml)]),
        assistant("a1-summary", [textPart("桌面文件已生成。")]),
      ],
      registerFiles: async (input) => {
        registrations.push(input.outputPaths);
        return {
          ok: true,
          deliveryMode: "source",
          delivered: input.outputPaths,
          outputPaths: input.outputPaths,
          skipped: [],
        };
      },
      persistPart: async (input) => {
        persisted.push(input.part);
      },
      warn: () => undefined,
    });

    await finalizer.startRound("s1", "u1");
    await finalizer.finishRound("s1");

    expect(registrations).toEqual([[desktopHtml]]);
    expect(persisted).toHaveLength(1);
    const part = persisted[0];
    const state = part && typeof part === "object" ? Reflect.get(part, "state") : undefined;
    expect(state && typeof state === "object" ? Reflect.get(state, "input") : undefined).toEqual({
      output_paths: [desktopHtml],
      label: "本轮交付文件",
    });
    expect(state && typeof state === "object" ? Reflect.get(state, "metadata") : undefined).toEqual({
      mobileworkFinalizer: true,
      roundUserMessageID: "u1",
      resultFileDeliveryMode: "source",
    });
  });

  it("重复 idle 串行化并且只持久化一次", async () => {
    const { createResultFileFinalizer } = await import("./result-file-finalizer.js");
    let registrations = 0;
    let persisted = 0;
    const snapshots = [
      new Map(),
      new Map([["report.docx", { size: 1, mtimeMs: 1 }]]),
    ];

    const finalizer = createResultFileFinalizer({
      worktree: "/workspace",
      captureSnapshot: async () => snapshots.shift() ?? new Map([["report.docx", { size: 1, mtimeMs: 1 }]]),
      loadMessages: async () => [
        user("u1"),
        assistant("a1", [textPart("已完成 report.docx")]),
      ],
      registerFiles: async (input) => {
        registrations += 1;
        return {
          ok: true,
          deliveryMode: "outbox",
          delivered: ["s1/report.docx"],
          outputPaths: input.outputPaths,
          skipped: [],
        };
      },
      persistPart: async () => {
        persisted += 1;
      },
      warn: () => undefined,
    });

    await finalizer.startRound("s1", "u1");
    await Promise.all([
      finalizer.finishRound("s1"),
      finalizer.finishRound("s1"),
    ]);

    expect(registrations).toBe(1);
    expect(persisted).toBe(1);
  });
});
