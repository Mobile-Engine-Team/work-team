import { describe, expect, test } from "bun:test";

import { buildComposerAttachments } from "./attachments";

describe("buildComposerAttachments", () => {
  test("id 形态：name-lastModified-random36", () => {
    const [attachment] = buildComposerAttachments([
      new File(["abc"], "note.txt", { type: "text/plain", lastModified: 1234 }),
    ]);
    expect(attachment?.id).toMatch(/^note\.txt-1234-[a-z0-9]+$/);
  });

  test("name/size/file 原样透传", () => {
    const file = new File(["hello"], "report.pdf", { type: "application/pdf" });
    const [attachment] = buildComposerAttachments([file]);
    expect(attachment?.name).toBe("report.pdf");
    expect(attachment?.size).toBe(5);
    expect(attachment?.file).toBe(file);
  });

  test("image/* 分派 kind=image 并生成 previewUrl", () => {
    const [attachment] = buildComposerAttachments([
      new File(["x"], "a.png", { type: "image/png" }),
    ]);
    expect(attachment?.kind).toBe("image");
    expect(attachment?.mimeType).toBe("image/png");
    expect(attachment?.previewUrl).toMatch(/^blob:/);
  });

  test("非图片分派 kind=file 且无 previewUrl", () => {
    const [attachment] = buildComposerAttachments([
      new File(["x"], "a.pdf", { type: "application/pdf" }),
    ]);
    expect(attachment?.kind).toBe("file");
    expect(attachment?.previewUrl).toBeUndefined();
  });

  test("空 mimeType 兜底为 application/octet-stream，且不当作图片", () => {
    const [attachment] = buildComposerAttachments([new File(["x"], "mystery")]);
    expect(attachment?.mimeType).toBe("application/octet-stream");
    expect(attachment?.kind).toBe("file");
    expect(attachment?.previewUrl).toBeUndefined();
  });

  test("空输入返回空数组", () => {
    expect(buildComposerAttachments([])).toEqual([]);
  });
});
