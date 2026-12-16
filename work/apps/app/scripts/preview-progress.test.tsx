/** @jsxImportSource react */
import { describe, expect, it } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { t } from "../src/i18n";
import { PreviewProgress } from "../src/react-app/domains/session/artifacts/preview";
import { renderArtifactContent } from "../src/react-app/domains/session/artifacts/remote-file-preview";

describe("预览等待与下载进度", () => {
  it("处理阶段只显示等待提示，不显示字节数或比例进度", () => {
    const label = `${t("preview.converting_slides_elapsed", { seconds: "31" })} · ${t("preview.converting_slides_slow_hint")}`;
    const html = renderToStaticMarkup(<PreviewProgress mode="processing" label={label} />);
    expect(html.replace(/<[^>]*>/g, "")).toBe(label);
    expect(html).not.toContain("%");
    expect(html).not.toContain('role="progressbar"');
  });

  it("下载总量未知时显示真实已收字节，不显示比例进度", () => {
    const cases: [number, string][] = [[0, "0 B"], [1024, "1.0 KB"], [2097152, "2.0 MB"]];
    for (const [loaded, expected] of cases) {
      const html = renderToStaticMarkup(<PreviewProgress loaded={loaded} total={null} />);
      expect(html).toContain(expected);
      expect(html).not.toContain("%");
      expect(html).not.toContain('role="progressbar"');
    }
  });

  it("下载总量已知时显示真实百分比，且不超过百分之百", () => {
    for (const [loaded, percent] of [[0, 0], [1024, 50], [2048, 100], [4096, 100]]) {
      const html = renderToStaticMarkup(<PreviewProgress loaded={loaded} total={2048} />);
      expect(html).toContain(`${percent}%`);
      expect(html).toContain('role="progressbar"');
      expect(html).toContain(`aria-valuenow="${percent}"`);
    }
  });

  it("零总量不生成无效百分比", () => {
    const html = renderToStaticMarkup(<PreviewProgress loaded={1024} total={0} />);
    expect(html).toContain("1.0 KB");
    expect(html).not.toContain("%");
    expect(html).not.toContain('role="progressbar"');
  });
});

describe("各类预览的处理等待状态", () => {
  const client = createOpenworkServerClient({ baseUrl: "http://127.0.0.1:1", token: "test" });

  it.each(["pptx", "pptm", "doc"])("%s 转换时不伪造下载字节数", (extension) => {
    const queryClient = new QueryClient();
    const path = `附件.${extension}`;
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        {renderArtifactContent(extension === "doc" ? "doc" : "slide", { kind: "binary", data: new ArrayBuffer(8) }, {
          name: path,
          workspaceSource: { client, workspaceId: "ws_preview", sessionId: "ses_preview", path },
        })}
      </QueryClientProvider>,
    );
    expect(html).toContain(t(extension === "doc" ? "preview.converting_document_elapsed" : "preview.converting_slides_elapsed", { seconds: "0" }));
    expect(html).not.toContain("0 B");
    expect(html).not.toContain('role="progressbar"');
    queryClient.clear();
  });

  it("准备网页预览时不显示字节数，仍等资源地址就绪后再挂载", () => {
    const html = renderToStaticMarkup(<>{renderArtifactContent("html", { kind: "text", text: "<h1>预览</h1>" }, {
      name: "index.html",
      workspaceSource: { client, workspaceId: "ws_preview", sessionId: "ses_preview", path: "index.html" },
    })}</>);
    expect(html).toContain("正在准备预览…");
    expect(html).not.toContain("0 B");
    expect(html).not.toContain("<iframe");
  });

  it("表格字节已加载、正在解析时不显示下载字节数", () => {
    const html = renderToStaticMarkup(<>{renderArtifactContent("sheet", { kind: "binary", data: new ArrayBuffer(8) }, {
      name: "报表.xlsx",
    })}</>);
    expect(html).toContain("正在加载表格…");
    expect(html).not.toContain("0 B");
    expect(html).not.toContain('role="progressbar"');
  });
});
