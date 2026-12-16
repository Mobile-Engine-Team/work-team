/** @jsxImportSource react */
import { describe, expect, it } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";

import { createOpenworkServerClient } from "../src/app/lib/openwork-server";
import { t } from "../src/i18n";
import { fileTargetFromCatalogPath, isCollectibleArtifactTarget } from "../src/react-app/domains/session/artifacts/open-target";
import { renderKindForPreview } from "../src/react-app/domains/session/artifacts/artifact-render-kind";
import { renderArtifactContent } from "../src/react-app/domains/session/artifacts/remote-file-preview";

const sessionId = "ses_doc_preview";
const path = `../.mobilework/inbox/${sessionId}/中文附件.doc`;
const client = createOpenworkServerClient({ baseUrl: "http://127.0.0.1:1", token: "test" });
const key = ["workspace-office-pdf", "ws_doc", sessionId, path];

function renderPreview(queryClient: QueryClient, sourcePath = path) {
  const target = fileTargetFromCatalogPath(sourcePath);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      {renderArtifactContent(renderKindForPreview(target.preview), { kind: "binary", data: new ArrayBuffer(8) }, {
        name: target.name,
        workspaceSource: { client, workspaceId: "ws_doc", sessionId, path: sourcePath },
      })}
    </QueryClientProvider>,
  );
}

describe("DOC 工作区预览", () => {
  it("附件卡片和生成文件均可通过打开门禁，并进入转换进度", () => {
    for (const sourcePath of [path, "中文交付物.doc", "REPORT.DOC"]) {
      expect(isCollectibleArtifactTarget(fileTargetFromCatalogPath(sourcePath))).toBe(true);
      const queryClient = new QueryClient();
      const markup = renderPreview(queryClient, sourcePath);
      expect(markup).toContain(t("preview.converting_document_elapsed", { seconds: "0" }));
      expect(markup).not.toContain("mw-docx-host");
      queryClient.clear();
    }
  });

  it("转换失败时展示可操作的提示，不把 DOC 字节交给 docx-preview", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });
    await queryClient.fetchQuery({ queryKey: key, queryFn: () => Promise.reject(new Error("converter unavailable")) }).catch(() => undefined);
    const markup = renderPreview(queryClient);
    expect(markup).toContain(t("preview.document_conversion_failed"));
    expect(markup).not.toContain("mw-docx-host");
    queryClient.clear();
  });

  it("已有 PDF 响应但 object URL 尚未建立时继续显示进度", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(key, new ArrayBuffer(8));
    const markup = renderPreview(queryClient);
    expect(markup).toContain(t("preview.converting_document_elapsed", { seconds: "0" }));
    expect(markup).not.toContain("0 B");
    expect(markup).not.toContain(t("preview.document_conversion_failed"));
    queryClient.clear();
  });

  it("DOCX 和 DOCM 保留原有本地渲染，不请求 PDF 转换", () => {
    for (const ext of ["docx", "docm"]) {
      const queryClient = new QueryClient();
      expect(renderPreview(queryClient, `report.${ext}`)).toContain("mw-docx-host");
      expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
      queryClient.clear();
    }
  });
});
