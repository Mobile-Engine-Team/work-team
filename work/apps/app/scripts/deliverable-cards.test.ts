import { describe, expect, it } from "bun:test";
import type { UIMessage } from "ai";

import {
  isDeliverablesMessage,
  withDeliverableCards,
} from "../src/react-app/domains/session/artifacts/deliverable-cards";
import { fileTargetFromCatalogPath, type OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";
import { resultFileInputPaths } from "../src/lib/build-in-tools";

/** A server-verified, previewable file target (exists: true). */
function verified(...paths: string[]): OpenTarget[] {
  return paths.map(fileTargetFromCatalogPath);
}

function userMessage(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text, state: "done" }] };
}

function writeMessage(id: string, filePath: string): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "write",
        toolCallId: `${id}_tool`,
        state: "output-available",
        input: { filePath },
        output: { filePath },
      },
    ],
  } as UIMessage;
}

function resultFileMessage(id: string, paths: string[]): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "result_file",
        toolCallId: `${id}_tool`,
        state: "output-available",
        input: { output_paths: paths, label: "综合交付文件" },
        output: "done",
      },
    ],
  } as UIMessage;
}

function finalizerResultFileMessage(id: string, paths: string[]): UIMessage {
  return {
    id,
    role: "assistant",
    parts: [
      {
        type: "dynamic-tool",
        toolName: "result_file",
        toolCallId: `${id}_finalizer`,
        state: "output-available",
        input: { output_paths: paths, label: "本轮交付文件" },
        output: "done",
        callProviderMetadata: {
          opencode: { partId: `${id}_finalizer`, mobileworkFinalizer: true },
        },
      },
    ],
  } as UIMessage;
}

function assistantText(id: string, text: string): UIMessage {
  return { id, role: "assistant", parts: [{ type: "text", text, state: "done" }] };
}

/** Pull the synthesized result_file part's output_paths out of a deliverables message. */
function deliverablePaths(message: UIMessage): string[] {
  const part = message.parts.find(
    (p) => p.type === "dynamic-tool" && p.toolName === "result_file",
  );
  if (!part || part.type !== "dynamic-tool") return [];
  const input = part.input as { output_paths?: string[] };
  return input.output_paths ?? [];
}

describe("withDeliverableCards", () => {
  it("inserts a deliverables card after a round that produced artifacts", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "make a report"),
      writeMessage("a1", "reports/revenue.xlsx"),
      assistantText("a2", "Created reports/revenue.xlsx for you."),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("reports/revenue.xlsx"),
    });
    const cards = result.filter(isDeliverablesMessage);

    expect(cards).toHaveLength(1);
    expect(deliverablePaths(cards[0]!)).toEqual(["reports/revenue.xlsx"]);
    // Card lands at the end (after the round's last message).
    expect(isDeliverablesMessage(result[result.length - 1]!)).toBe(true);
  });

  it("maps an absolute derived path to the verified workspace-relative value", () => {
    // Write tools often report absolute paths; the card must emit the verified
    // relative value so ResultFileRow can match it and show a preview button.
    const messages: UIMessage[] = [
      userMessage("u1", "make a note"),
      writeMessage("a1", "/Users/me/ws/lgqiw762/test-hello.md"),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("test-hello.md"),
    });
    const cards = result.filter(isDeliverablesMessage);

    expect(cards).toHaveLength(1);
    expect(deliverablePaths(cards[0]!)).toEqual(["test-hello.md"]);
  });

  it("skips files that are not verified (missing / not previewable)", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "write two files"),
      writeMessage("a1", "kept.md"),
      writeMessage("a2", "gone.md"),
    ];

    // Only kept.md is verified — gone.md must not appear as a dead row.
    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("kept.md"),
    });
    const cards = result.filter(isDeliverablesMessage);

    expect(cards).toHaveLength(1);
    expect(deliverablePaths(cards[0]!)).toEqual(["kept.md"]);
  });

  it("skips rounds that produced no deliverables", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "what is 2+2?"),
      assistantText("a1", "It is 4."),
    ];

    const result = withDeliverableCards(messages, { runFinished: true, verifiedTargets: [] });
    expect(result.filter(isDeliverablesMessage)).toHaveLength(0);
    expect(result).toHaveLength(messages.length);
  });

  it("does not repeat a prior round's file in a later round's card", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "make report"),
      writeMessage("a1", "reports/revenue.xlsx"),
      assistantText("a2", "Created reports/revenue.xlsx."),
      userMessage("u2", "now make a deck"),
      writeMessage("a3", "decks/pitch.pptx"),
      assistantText("a4", "Created decks/pitch.pptx."),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("reports/revenue.xlsx", "decks/pitch.pptx"),
    });
    const cards = result.filter(isDeliverablesMessage);

    expect(cards).toHaveLength(2);
    expect(deliverablePaths(cards[0]!)).toEqual(["reports/revenue.xlsx"]);
    // Second card must NOT re-list the first round's file.
    expect(deliverablePaths(cards[1]!)).toEqual(["decks/pitch.pptx"]);
  });

  it("withholds the last round's card until the run has finished", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "make report"),
      writeMessage("a1", "reports/revenue.xlsx"),
      assistantText("a2", "Created reports/revenue.xlsx."),
    ];

    const streaming = withDeliverableCards(messages, {
      runFinished: false,
      verifiedTargets: verified("reports/revenue.xlsx"),
    });
    expect(streaming.filter(isDeliverablesMessage)).toHaveLength(0);

    const finished = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("reports/revenue.xlsx"),
    });
    expect(finished.filter(isDeliverablesMessage)).toHaveLength(1);
  });

  it("still shows an earlier round's card while the latest round streams", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "make report"),
      writeMessage("a1", "reports/revenue.xlsx"),
      assistantText("a2", "Created reports/revenue.xlsx."),
      userMessage("u2", "now a deck"),
      writeMessage("a3", "decks/pitch.pptx"),
    ];

    // Last round still running: its card is withheld, but the first round's card stays.
    const result = withDeliverableCards(messages, {
      runFinished: false,
      verifiedTargets: verified("reports/revenue.xlsx", "decks/pitch.pptx"),
    });
    const cards = result.filter(isDeliverablesMessage);
    expect(cards).toHaveLength(1);
    expect(deliverablePaths(cards[0]!)).toEqual(["reports/revenue.xlsx"]);
  });

  it("returns the input unchanged when there are no messages", () => {
    expect(withDeliverableCards([], { runFinished: true, verifiedTargets: [] })).toEqual([]);
  });

  it("does not synthesize a duplicate card when the round already has result_file", () => {
    const paths = [
      "https://files.example.com/deliverables/article.html",
      "https://files.example.com/deliverables/article.md",
      "https://files.example.com/deliverables/report.pptx",
      "https://files.example.com/deliverables/report.pdf",
      "https://files.example.com/deliverables/poster.png",
      "https://files.example.com/deliverables/final.mp4",
    ];
    const messages: UIMessage[] = [
      userMessage("u1", "整理正式交付文件"),
      writeMessage("a1", "delivery-notes.md"),
      resultFileMessage("a2", paths),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("delivery-notes.md", ...paths),
    });

    expect(result).toHaveLength(messages.length);
    expect(result.filter(isDeliverablesMessage)).toHaveLength(0);
  });

  // issue#187: outbox (result_file) explicit deliverables.
  it("adds outbox deliverables into the last round even without message scrape", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "做个报告"),
      assistantText("a1", "已完成。"), // no scraped write/path
    ];
    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: [],
      catalogTargets: verified("sess1/final_report.md"),
    });
    const cards = result.filter(isDeliverablesMessage);
    expect(cards).toHaveLength(1);
    expect(deliverablePaths(cards[0]!)).toEqual(["sess1/final_report.md"]);
  });

  it("dedupes a file present in both scrape and outbox (no duplicate row)", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "做个报告"),
      writeMessage("a1", "reports/revenue.xlsx"),
      assistantText("a2", "Created reports/revenue.xlsx."),
    ];
    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("reports/revenue.xlsx"),
      catalogTargets: verified("reports/revenue.xlsx"),
    });
    const cards = result.filter(isDeliverablesMessage);
    expect(cards).toHaveLength(1);
    expect(deliverablePaths(cards[0]!)).toEqual(["reports/revenue.xlsx"]);
  });

  it("dedupes scrape workspace path against outbox .mobilework/outbox path (production identity)", () => {
    const messages: UIMessage[] = [
      userMessage("u1", "写个故事"),
      writeMessage("a1", "story.md"),
      assistantText("a2", "故事已完成，文件保存在 story.md。"),
    ];
    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("story.md"),
      catalogTargets: verified(".mobilework/outbox/ses_1/story.md"),
    });
    const cards = result.filter(isDeliverablesMessage);
    expect(cards).toHaveLength(1);
    // outbox 优先：卡片路径用可预览的 outbox 相对工作区路径
    expect(deliverablePaths(cards[0]!)).toEqual([".mobilework/outbox/ses_1/story.md"]);
  });

  it("withholds outbox deliverables while the last round is still streaming", () => {
    const messages: UIMessage[] = [userMessage("u1", "做个报告")];
    const result = withDeliverableCards(messages, {
      runFinished: false,
      verifiedTargets: [],
      catalogTargets: verified("sess1/final_report.md"),
    });
    expect(result.filter(isDeliverablesMessage)).toHaveLength(0);
  });

  it("后端明确支持结束兜底时不再生成前端补卡", () => {
    const messages = [
      userMessage("u1", "做个报告"),
      writeMessage("a1", "reports/revenue.xlsx"),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("reports/revenue.xlsx"),
      backendFinalizer: true,
    });

    expect(result).toEqual(messages);
    expect(result.filter(isDeliverablesMessage)).toHaveLength(0);
  });

  it("旧后端未声明结束兜底能力时继续保留前端补卡", () => {
    const messages = [
      userMessage("u1", "做个报告"),
      writeMessage("a1", "reports/revenue.xlsx"),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("reports/revenue.xlsx"),
      backendFinalizer: false,
    });

    expect(result.filter(isDeliverablesMessage)).toHaveLength(1);
  });

  it("持久化汇总存在时隐藏同轮早先的主动登记，只显示一个 result_file", () => {
    const messages = [
      userMessage("u1", "整理交付物"),
      resultFileMessage("a1", ["report.docx"]),
      finalizerResultFileMessage("a2", ["report.docx", "deck.pptx"]),
    ];

    const result = withDeliverableCards(messages, {
      runFinished: true,
      verifiedTargets: verified("report.docx", "deck.pptx"),
      backendFinalizer: true,
    });
    // 带类型谓词，否则 filter 的结果仍是 UIMessagePart 联合，取 toolCallId 会撞上
    // TextUIPart 没有该字段。
    const resultFileParts = result.flatMap((message) => message.parts).filter(
      (part): part is Extract<typeof part, { type: "dynamic-tool" }> =>
        part.type === "dynamic-tool" && part.toolName === "result_file",
    );

    expect(resultFileParts).toHaveLength(1);
    expect(resultFileParts[0]?.toolCallId).toBe("a2_finalizer");
  });
});

describe("resultFileInputPaths", () => {
  it("依次兼容 output_paths、output_path、paths 和 path", () => {
    expect(resultFileInputPaths({ output_paths: ["a.pdf", " b.docx "] })).toEqual([
      "a.pdf",
      "b.docx",
    ]);
    expect(resultFileInputPaths({ output_path: "single.xlsx" })).toEqual(["single.xlsx"]);
    expect(resultFileInputPaths({ paths: ["legacy.pptx"] })).toEqual(["legacy.pptx"]);
    expect(resultFileInputPaths({ path: "oldest.png" })).toEqual(["oldest.png"]);
  });

  it("兼容历史消息把多文件字段保存成单个字符串", () => {
    expect(resultFileInputPaths({ output_paths: "legacy-single.pdf" })).toEqual([
      "legacy-single.pdf",
    ]);
    expect(resultFileInputPaths({ paths: " legacy-path.docx " })).toEqual([
      "legacy-path.docx",
    ]);
  });
});
