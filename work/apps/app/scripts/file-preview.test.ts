import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  classifyFilePreview,
  previewBlobMime,
  resolveMarkdownPreviewUrl,
  resultFilePreviewUrl,
} from "../src/react-app/domains/session/artifacts/file-preview";
import { MarkdownPreview } from "../src/react-app/domains/session/artifacts/preview";
import { MarkdownBlock } from "../src/components/markdown/markdown";


describe("resultFilePreviewUrl", () => {
  it("退役的案例协议和公共资源路径不再获得预览豁免", () => {
    expect(resultFilePreviewUrl("mobilework-case://0123456789abcdef0123456789abcdef/result_file/a.pdf")).toBeNull();
    expect(resultFilePreviewUrl("/replay-cases/demo/a.pdf")).toBeNull();
  });

  it("keeps absolute http URLs previewable", () => {
    expect(resultFilePreviewUrl("https://example.com/report.html")).toBe("https://example.com/report.html");
  });


  it("leaves ordinary workspace-relative paths to OpenTarget matching", () => {
    expect(resultFilePreviewUrl("reports/final.pdf")).toBeNull();
  });

  it("does not treat arbitrary app routes as file previews", () => {
    expect(resultFilePreviewUrl("/api/files/final.pdf")).toBeNull();
    expect(resultFilePreviewUrl("//example.com/final.pdf")).toBeNull();
    expect(resultFilePreviewUrl("../final.pdf")).toBeNull();
  });

  it("classifies resolved public assets by extension", () => {
    const url = resultFilePreviewUrl("http://localhost:5173/files/demo/final.mp4");
    expect(url).toBe("http://localhost:5173/files/demo/final.mp4");
    expect(classifyFilePreview(url ?? "")).toBe("video");
  });



});

describe("previewBlobMime", () => {
  it("PDF 固定 application/pdf，不看扩展名", () => {
    expect(previewBlobMime("pdf", "static-resource")).toBe("application/pdf");
    expect(previewBlobMime("pdf", "poster.jpg")).toBe("application/pdf");
  });

  it("无扩展名下载 URL 时用展示名判 MIME", () => {
    const download = "https://example.com/download?id=abc";
    expect(previewBlobMime("image", "海报.png", download)).toBe("image/png");
    expect(previewBlobMime("video", "短片.mp4", download)).toBe("video/mp4");
    expect(previewBlobMime("audio", "旁白.mp3", download)).toBe("audio/mpeg");
  });

  it("展示名也无扩展名时回退默认 MIME", () => {
    expect(previewBlobMime("image", "static-resource")).toBe("image/png");
    expect(previewBlobMime("video", "static-resource")).toBe("video/mp4");
    expect(previewBlobMime("audio", "static-resource")).toBe("audio/mpeg");
  });
});

describe("resolveMarkdownPreviewUrl", () => {
  const sourceUrl = "http://localhost:5173/files/demo/files/article.md";

  it("resolves markdown relative images from the source file directory", () => {
    expect(resolveMarkdownPreviewUrl("imgs/cover.png", sourceUrl)).toBe(
      "http://localhost:5173/files/demo/files/imgs/cover.png",
    );
    expect(resolveMarkdownPreviewUrl("./imgs/cover.png", sourceUrl)).toBe(
      "http://localhost:5173/files/demo/files/imgs/cover.png",
    );
    expect(resolveMarkdownPreviewUrl("../cover.png", sourceUrl)).toBe(
      "http://localhost:5173/files/demo/cover.png",
    );
  });

  it("keeps safe absolute and anchor URLs", () => {
    expect(resolveMarkdownPreviewUrl("https://example.com/a.png", sourceUrl)).toBe("https://example.com/a.png");
    expect(resolveMarkdownPreviewUrl("mailto:test@example.com", sourceUrl)).toBe("mailto:test@example.com");
    expect(resolveMarkdownPreviewUrl("#section", sourceUrl)).toBe("#section");
  });

  it("rejects unsafe markdown resource protocols", () => {
    expect(resolveMarkdownPreviewUrl("javascript:alert(1)", sourceUrl)).toBe("#");
    expect(resolveMarkdownPreviewUrl("data:text/html,boom", sourceUrl)).toBe("#");
  });




  it("keeps http-resolved relative links in-page (no target=_blank) too", () => {
    const httpSource = "http://localhost:5173/files/demo/files/article.md";
    const html = renderToStaticMarkup(createElement(MarkdownPreview, {
      content: "[同目录](./readme.md)\n\n[外链](https://example.com/x)",
      sourceUrl: httpSource,
    }));

    expect(html).toContain(
      'href="http://localhost:5173/files/demo/files/readme.md"',
    );
    expect(html).not.toContain(
      'href="http://localhost:5173/files/demo/files/readme.md" target=',
    );
    expect(html).toContain('href="https://example.com/x" target="_blank"');
  });

  it("rejects retired resource protocols even after a markdown URL transform", () => {
    const html = renderToStaticMarkup(createElement(MarkdownBlock, {
      text: "![封面](cover.png)",
      urlTransform: () => "mobilework-case://0123456789abcdef0123456789abcdef/result_file/cover.png",
    }));

    expect(html).toContain('src="#"');
    expect(html).not.toContain("mobilework-case://0123456789abcdef0123456789abcdef");
  });
});
