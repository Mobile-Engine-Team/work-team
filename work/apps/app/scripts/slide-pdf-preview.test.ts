import { describe, expect, it } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { slidePdfDownloadName } from "../src/react-app/domains/session/artifacts/file-preview";
import { PdfPreview } from "../src/react-app/domains/session/artifacts/preview";

describe("slidePdfDownloadName", () => {
  it("derives the PDF download name from the workspace source path", () => {
    expect(slidePdfDownloadName("reports/汇报.pptx")).toBe("汇报.pdf");
    expect(slidePdfDownloadName("季度总结.v2.pptm")).toBe("季度总结.v2.pdf");
    expect(slidePdfDownloadName("deck.ppt")).toBe("deck.pdf");
  });

  it("appends .pdf when the source file has no extension", () => {
    expect(slidePdfDownloadName("reports/slides")).toBe("slides.pdf");
  });

  it("ignores query/hash suffixes and trailing slashes", () => {
    expect(slidePdfDownloadName("reports/slides.pptx?download=1")).toBe("slides.pdf");
    expect(slidePdfDownloadName("reports/")).toBe("reports.pdf");
  });
});

describe("PdfPreview hideToolbar", () => {
  // `#view=FitH`（按页宽适配）两种情形都带，`toolbar=0` 只在 hideToolbar 时追加。
  it("appends #toolbar=0 only when hideToolbar is set", () => {
    const withToolbar = renderToStaticMarkup(createElement(PdfPreview, { title: "a", url: "blob:x" }));
    expect(withToolbar).toContain('src="blob:x#view=FitH"');
    expect(withToolbar).not.toContain("toolbar=0");

    const hidden = renderToStaticMarkup(
      createElement(PdfPreview, { title: "a", url: "blob:x", hideToolbar: true }),
    );
    expect(hidden).toContain('src="blob:x#toolbar=0&amp;view=FitH"');
  });
});
