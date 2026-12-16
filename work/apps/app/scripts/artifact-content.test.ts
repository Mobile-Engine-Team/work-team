import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { OpenworkServerError, type OpenworkServerClient } from "../src/app/lib/openwork-server";
import { artifactSourceKey, loadArtifactContent } from "../src/react-app/domains/session/artifacts/artifact-content";

/**
 * 统一取数原语 loadArtifactContent（Phase 1）:两套预览面板共用此函数取字节/文本。
 * 覆盖 url / workspace 两来源 × text / binary 两模式,并锁定 workspace 二进制的
 * updatedAt 恒为 null（由调用方回填,保 ArtifactPanel 保存的乐观并发语义不变）。
 */
function client(overrides: Partial<OpenworkServerClient> = {}): OpenworkServerClient {
  return overrides as OpenworkServerClient;
}

describe("loadArtifactContent", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("workspace + text:经 client 读文本,带回 updatedAt", async () => {
    const c = client({
      readWorkspaceFile: async (workspaceId: string, path: string) => {
        expect(workspaceId).toBe("ws1");
        expect(path).toBe(".mobilework/outbox/ses/report.md");
        // path / bytes 是 OpenworkWorkspaceFileContent 的必填字段（mock 早于它们
        // 加入）。本用例只断言 content 与 updatedAt，其余给出与之自洽的值即可。
        return { content: "hello", updatedAt: 123, path, bytes: 5 };
      },
    });
    const result = await loadArtifactContent(
      { kind: "workspace", client: c, workspaceId: "ws1", path: ".mobilework/outbox/ses/report.md" },
      "text",
    );
    expect(result).toEqual({ kind: "text", data: "hello", encoding: null, contentType: null, updatedAt: 123 });
  });

  it("workspace + text 且 .markmap:服务端文本接口白名单不含 markmap,走二进制接口再解码", async () => {
    const bytes = new TextEncoder().encode("# Mindmap\n- node").buffer;
    const c = client({
      readWorkspaceFile: async () => {
        throw new Error("markmap 不应走 readWorkspaceFile(/files/content)");
      },
      downloadWorkspaceFile: async () => ({ data: bytes, contentType: "application/octet-stream", filename: null }),
    });
    const result = await loadArtifactContent(
      { kind: "workspace", client: c, workspaceId: "ws1", path: ".mobilework/outbox/ses/mind.markmap" },
      "text",
    );
    expect(result).toEqual({ kind: "text", data: "# Mindmap\n- node", encoding: "utf-8", contentType: null, updatedAt: null });
  });

  it("workspace + text 且服务端返回 file_too_large:回落 /files/raw 流式接口再解码", async () => {
    // 复刻服务器对超过 FILE_SESSION_MAX_FILE_BYTES(5MB) 的产物的真实响应：413 + causeCode=file_too_large。
    const bytes = new TextEncoder().encode("<html><body>大报告</body></html>").buffer;
    const c = client({
      readWorkspaceFile: async () => {
        throw new OpenworkServerError(
          413,
          "file_too_large",
          "File exceeds size limit",
          { maxBytes: 5_000_000, size: 6_026_460 },
          { causeCode: "file_too_large" },
        );
      },
      downloadWorkspaceFile: async (workspaceId: string, path: string) => {
        expect(workspaceId).toBe("ws1");
        expect(path).toBe("tmp/trading-workspace/20260910-1742/40-report.html");
        return { data: bytes, contentType: "text/html", filename: null };
      },
    });
    const result = await loadArtifactContent(
      {
        kind: "workspace",
        client: c,
        workspaceId: "ws1",
        path: "tmp/trading-workspace/20260910-1742/40-report.html",
      },
      "text",
    );
    // 回落路径带回二进制接口的 contentType 而非文本接口的 null。
    expect(result).toEqual({ kind: "text", data: "<html><body>大报告</body></html>", encoding: "utf-8", contentType: "text/html", updatedAt: null });
  });

  it("workspace + text:非 file_too_large 的错误原样抛出,不回落", async () => {
    const notFound = new OpenworkServerError(404, "file_not_found", "File not found");
    const c = client({
      readWorkspaceFile: async () => {
        throw notFound;
      },
      downloadWorkspaceFile: async () => {
        throw new Error("非 file_too_large 不应回落 downloadWorkspaceFile");
      },
    });
    await expect(
      loadArtifactContent(
        { kind: "workspace", client: c, workspaceId: "ws1", path: "missing.md" },
        "text",
      ),
    ).rejects.toBe(notFound);
  });

  it("workspace + binary:带回 contentType,updatedAt 恒 null（由调用方回填）", async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const c = client({
      // filename 是签名里的必填字段（可为 null），mock 此前缺它。
      downloadWorkspaceFile: async () => ({ data: bytes, contentType: "image/png", filename: null }),
    });
    const result = await loadArtifactContent(
      { kind: "workspace", client: c, workspaceId: "ws1", path: "a.png" },
      "binary",
    );
    expect(result.kind).toBe("binary");
    expect(result.contentType).toBe("image/png");
    expect(result.updatedAt).toBeNull();
    expect((result.data as ArrayBuffer).byteLength).toBe(3);
  });

  it("url + text:直接 fetch 并解码", async () => {
    globalThis.fetch = (async () => new Response("remote text")) as typeof fetch;
    const result = await loadArtifactContent({ kind: "url", url: "https://cos.example/x.md" }, "text");
    expect(result).toEqual({ kind: "text", data: "remote text", encoding: "utf-8", contentType: null, updatedAt: null });
  });

  it("url + binary:直接 fetch 取字节", async () => {
    globalThis.fetch = (async () => new Response(new Uint8Array([7, 8, 9, 10]))) as typeof fetch;
    const result = await loadArtifactContent({ kind: "url", url: "https://cos.example/x.bin" }, "binary");
    expect(result.kind).toBe("binary");
    expect(result.updatedAt).toBeNull();
    expect(new Uint8Array(result.data as ArrayBuffer)).toEqual(new Uint8Array([7, 8, 9, 10]));
  });

  it("url:非 2xx 抛错", async () => {
    globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    await expect(
      loadArtifactContent({ kind: "url", url: "https://cos.example/missing" }, "text"),
    ).rejects.toThrow();
  });
});

/**
 * 来源 → queryKey（Phase 3b）:渲染层的 useQuery 用它做缓存键,以脱离「直接以 URL 作
 * key」的耦合。同一交付物无论来自远端直链还是工作区路径都能被独立缓存、互不串味。
 */
describe("artifactSourceKey", () => {
  it("本地与远端相同 API 编号的同名文件仍使用独立业务缓存", () => {
    const source = { kind: "workspace", client: client(), workspaceId: "ws_same", path: "result.html" } as const;
    expect(artifactSourceKey({ ...source, localWorkspaceId: "ws_same" })).not.toBe(
      artifactSourceKey({ ...source, localWorkspaceId: "rem_ws_same" }),
    );
  });
  it("url 源用直链", () => {
    expect(artifactSourceKey({ kind: "url", url: "https://cos.example/x.md" })).toBe("url:https://cos.example/x.md");
  });

  it("workspace 源用 workspaceId:sessionId:path（与 client 实例无关）", () => {
    const key = artifactSourceKey({
      kind: "workspace",
      client: client(),
      workspaceId: "ws1",
      path: ".mobilework/outbox/ses/report.md",
    });
    // sessionId 缺省时为空段,不改变无隔离工作区的既有行为。
    expect(key).toBe("workspace:ws1::.mobilework/outbox/ses/report.md");
  });

  it("同路径不同工作区 key 不同", () => {
    const base = { kind: "workspace" as const, client: client(), path: "a.md" };
    expect(artifactSourceKey({ ...base, workspaceId: "ws1" })).not.toBe(
      artifactSourceKey({ ...base, workspaceId: "ws2" }),
    );
  });

  it("默认工作空间:同工作区同路径不同会话 key 不同（子目录隔离）", () => {
    const base = { kind: "workspace" as const, client: client(), workspaceId: "ws1", path: "notes.txt" };
    expect(artifactSourceKey({ ...base, sessionId: "ses_a" })).not.toBe(
      artifactSourceKey({ ...base, sessionId: "ses_b" }),
    );
  });

  it("url 源与 workspace 源即便字面相近也不撞 key", () => {
    expect(artifactSourceKey({ kind: "url", url: "ws1:a.md" })).not.toBe(
      artifactSourceKey({ kind: "workspace", client: client(), workspaceId: "ws1", path: "a.md" }),
    );
  });
});
