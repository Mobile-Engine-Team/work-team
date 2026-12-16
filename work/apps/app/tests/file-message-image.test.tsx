import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FileUIPart } from "ai";

import { FileMessage } from "../src/components/chat/message-list";
import { MessageListProvider } from "../src/components/chat/message-list-provider";
import { isImageFilePart } from "../src/components/chat/utils";

const IMAGE_PART: FileUIPart = {
  type: "file",
  mediaType: "image/png",
  filename: "photo.png",
  url: "data:image/png;base64,aGVsbG8=",
};

const DOC_PART: FileUIPart = {
  type: "file",
  mediaType: "application/pdf",
  filename: "report.pdf",
  url: "data:application/pdf;base64,aGVsbG8=",
};

function render(part: FileUIPart, tone: "user" | "assistant") {
  return renderToStaticMarkup(
    <MessageListProvider
      workspaceId="ws"
      sessionId="ses"
      showThinking={false}
      developerMode={false}
      providerConnectedCount={0}
      dispatchAction={() => {}}
      setPrompt={() => {}}
      onRevertToUserMessage={() => {}}
      onForkAtMessage={() => {}}
      skillDisplayNames={{}}
    >
      <FileMessage part={part} tone={tone} />
    </MessageListProvider>,
  );
}

describe("FileMessage 图片直传 file part", () => {
  test("user tone 不内嵌图片，按文件名渲染文件卡片（与 md/pdf 等同构）", () => {
    const html = render(IMAGE_PART, "user");
    expect(html).not.toContain("<img");
    expect(html).toContain("photo.png");
    expect(html).toContain("PNG");
  });

  test("assistant tone 维持跳过图片", () => {
    expect(render(IMAGE_PART, "assistant")).toBe("");
  });

  test("user tone 非图片文件仍渲染文件卡片", () => {
    const html = render(DOC_PART, "user");
    expect(html).not.toContain("<img");
    expect(html).toContain("report.pdf");
  });

  test("isImageFilePart 仅识别带 url 的 image/* part", () => {
    expect(isImageFilePart(IMAGE_PART)).toBe(true);
    expect(isImageFilePart(DOC_PART)).toBe(false);
    expect(isImageFilePart({ ...IMAGE_PART, url: "" })).toBe(false);
  });
});
