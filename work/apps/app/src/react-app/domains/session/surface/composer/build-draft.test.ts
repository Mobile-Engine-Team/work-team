import { describe, expect, test } from "bun:test";

import type { ComposerAttachment } from "@/app/types";

import { buildComposerDraft } from "./build-draft";

function makeAttachment(name: string): ComposerAttachment {
  return {
    id: `${name}-1`,
    name,
    mimeType: "text/plain",
    size: 3,
    kind: "file",
    file: new File(["abc"], name, { type: "text/plain" }),
    previewUrl: undefined,
  };
}

describe("buildComposerDraft", () => {
  test("纯文本：单个 text part，resolvedText 与 text 一致", () => {
    const draft = buildComposerDraft({
      text: "帮我写个周报",
      attachments: [],
      mentions: {},
      pasteParts: [],
    });
    expect(draft.mode).toBe("prompt");
    expect(draft.parts).toEqual([{ type: "text", text: "帮我写个周报" }]);
    expect(draft.text).toBe("帮我写个周报");
    expect(draft.resolvedText).toBe("帮我写个周报");
    expect(draft.command).toBeUndefined();
  });

  test("paste token：命中 pastePart 时折叠成 paste part，resolvedText 展开为原文", () => {
    const draft = buildComposerDraft({
      text: "[pasted text 1] 帮我总结",
      attachments: [],
      mentions: {},
      pasteParts: [{ id: "p1", label: "1", text: "很长的内容", lines: 42 }],
    });
    expect(draft.parts).toEqual([
      { type: "paste", id: "p1", label: "1", text: "很长的内容", lines: 42 },
      { type: "text", text: " 帮我总结" },
    ]);
    expect(draft.resolvedText).toBe("很长的内容 帮我总结");
  });

  test("paste token：没有对应 pastePart 时原样保留为 text part", () => {
    const draft = buildComposerDraft({
      text: "[pasted text 9] 喂",
      attachments: [],
      mentions: {},
      pasteParts: [],
    });
    expect(draft.parts).toEqual([
      { type: "text", text: "[pasted text 9]" },
      { type: "text", text: " 喂" },
    ]);
    expect(draft.resolvedText).toBe("[pasted text 9] 喂");
  });

  test("skill token：折叠成 skill part", () => {
    const draft = buildComposerDraft({
      text: "[skill 写作] 写个周报",
      attachments: [],
      mentions: {},
      pasteParts: [],
    });
    expect(draft.parts).toEqual([
      { type: "skill", name: "写作" },
      { type: "text", text: " 写个周报" },
    ]);
  });

  test("mention agent：@token 折叠成 agent part", () => {
    const draft = buildComposerDraft({
      text: "@mobot 你好",
      attachments: [],
      mentions: { mobot: "agent" },
      pasteParts: [],
    });
    expect(draft.parts).toEqual([
      { type: "agent", name: "mobot" },
      { type: "text", text: " 你好" },
    ]);
    expect(draft.resolvedText).toBe("@mobot 你好");
  });

  test("mention file：编码后的 @token 解码成 file part，resolvedText 还原为原始值", () => {
    const draft = buildComposerDraft({
      text: "@docs%20report.md 总结它",
      attachments: [],
      mentions: { "docs report.md": "file" },
      pasteParts: [],
    });
    expect(draft.parts).toEqual([
      { type: "file", path: "docs report.md", label: "docs report.md" },
      { type: "text", text: " 总结它" },
    ]);
    expect(draft.resolvedText).toBe("@docs report.md 总结它");
  });

  test("未登记的 @token 按普通文本处理", () => {
    const draft = buildComposerDraft({
      text: "@nobody hi",
      attachments: [],
      mentions: {},
      pasteParts: [],
    });
    expect(draft.parts).toEqual([
      { type: "text", text: "@nobody" },
      { type: "text", text: " hi" },
    ]);
    expect(draft.resolvedText).toBe("@nobody hi");
  });

  test("slash command：resolvedText 解析出 command", () => {
    const draft = buildComposerDraft({
      text: "/commit 全部改动",
      attachments: [],
      mentions: {},
      pasteParts: [],
    });
    expect(draft.command).toEqual({ name: "commit", arguments: "全部改动" });
    expect(draft.parts).toEqual([{ type: "text", text: "/commit 全部改动" }]);
  });

  test("attachments 原样透传（同一引用）", () => {
    const attachments = [makeAttachment("note.txt")];
    const draft = buildComposerDraft({
      text: "看下这个",
      attachments,
      mentions: {},
      pasteParts: [],
    });
    expect(draft.attachments).toBe(attachments);
  });
});
