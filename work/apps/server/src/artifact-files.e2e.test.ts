import { afterEach, describe, expect, test } from "bun:test";
import iconv from "iconv-lite";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startServer } from "./server.js";
import { SESSION_SUBDIR_MAP_FILE, SessionSubdirStore } from "./session-subdir-map.js";
import type { ServerConfig } from "./types.js";

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

/** 历史会话夹具：随机 dirId / 复合路径映射只存在于既有映射文件（老版本代码分配），直接写文件模拟。 */
async function seedMapping(root: string, sessions: Record<string, string>) {
  await writeFile(join(root, SESSION_SUBDIR_MAP_FILE), JSON.stringify({ version: 1, sessions, pending: [] }), "utf8");
}

async function createWorkspaceRoot() {
  const root = await mkdtemp(join(tmpdir(), "openwork-artifacts-"));
  roots.push(root);
  await mkdir(join(root, "reports"), { recursive: true });
  await writeFile(join(root, "reports", "artifact-eval.md"), "# Artifact Eval\n\nHello markdown.\n", "utf8");
  await writeFile(join(root, "reports", "artifact-eval.csv"), "name,revenue\nAda,10\nGrace,20\n", "utf8");
  await writeFile(join(root, "reports", "index.html"), "<!doctype html><h1>Artifact site</h1>", "utf8");
  await writeFile(join(root, "reports", "artifact-eval.xlsx"), new Uint8Array([80, 75, 3, 4, 1, 2, 3, 4]));
  await writeFile(join(root, "reports", "artifact-eval.pptx"), new Uint8Array([80, 75, 3, 4, 5, 6, 7, 8]));
  return root;
}

async function startOpenworkServer(workspaceRoot: string, options?: {
  isDefault?: boolean;
  opencodeBaseUrl?: string;
  resultFileDeliveryMode?: "source" | "outbox";
}) {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{
      id: "ws_1",
      name: "Workspace",
      path: workspaceRoot,
      preset: "starter",
      workspaceType: "local",
      ...(options?.isDefault ? { isDefault: true } : {}),
      ...(options?.opencodeBaseUrl ? { baseUrl: options.opencodeBaseUrl } : {}),
    }],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    ...(options?.opencodeBaseUrl ? { opencodeBaseUrl: options.opencodeBaseUrl } : {}),
    ...(options?.resultFileDeliveryMode ? { resultFileDeliveryMode: options.resultFileDeliveryMode } : {}),
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, token: config.token };
}

function startResultFileTranscriptServer(sessionId: string, delivered: string[], outputPaths: string[]) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === `/session/${sessionId}/message`) {
        return Response.json([{
          info: { id: "msg_source", sessionID: sessionId, role: "assistant", time: { created: 100 } },
          parts: [{
            id: "part_source",
            messageID: "msg_source",
            sessionID: sessionId,
            type: "tool",
            tool: "result_file",
            state: {
              status: "completed",
              input: { output_paths: outputPaths },
              output: JSON.stringify({
                ok: true,
                deliveryMode: "source",
                delivered,
                outputPaths,
              }),
              time: { start: 100, end: 101 },
            },
          }],
        }]);
      }
      return Response.json({ code: "not_found", message: "Not found" }, { status: 404 });
    },
  }) as Served;
  stops.push(() => server.stop(true));
  return `http://127.0.0.1:${server.port}`;
}

function auth(token: string) {
  // No keep-alive: every server here binds port 0 and is torn down in afterEach,
  // so the OS hands the same port to a later server while fetch's global pool
  // still holds the dead connection for that host:port — reusing it surfaces as
  // a random ECONNRESET in whichever test draws the poisoned entry.
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Connection: "close" };
}

describe("artifact file routes", () => {
  test("resolve, read, write, and download markdown/csv/xlsx/pptx/html artifacts", async () => {
    const root = await createWorkspaceRoot();
    const { base, token } = await startOpenworkServer(root);

    const resolveResponse = await fetch(`${base}/workspace/ws_1/artifacts/resolve`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        targets: [
          { kind: "file", value: join(root, "reports", "artifact-eval.md"), confidence: 95 },
          { kind: "file", value: "Workspace/32423/reports/artifact-eval.md", confidence: 80 },
          { kind: "file", value: "reports/artifact-eval.csv", confidence: 80 },
          { kind: "file", value: "reports/artifact-eval.xlsx", confidence: 80 },
          { kind: "file", value: "reports/artifact-eval.pptx", confidence: 80 },
          { kind: "file", value: "reports/index.html", confidence: 80 },
          { kind: "file", value: "reports/missing.md", confidence: 80 },
          { kind: "url", value: "http://localhost:4321", confidence: 80 },
          { kind: "url", value: "ws://localhost:4321/socket", confidence: 80 },
        ],
      }),
    });
    expect(resolveResponse.status).toBe(200);
    const resolved = await resolveResponse.json() as { items: Array<any> };
    expect(resolved.items.find((item) => item.value === "reports/artifact-eval.md")).toMatchObject({ exists: true, preview: "markdown", confidence: 95 });
    expect(resolved.items.find((item) => item.value === "reports/artifact-eval.csv")).toMatchObject({ exists: true, preview: "sheet" });
    expect(resolved.items.find((item) => item.value === "reports/artifact-eval.xlsx")).toMatchObject({ exists: true, preview: "sheet" });
    expect(resolved.items.find((item) => item.value === "reports/artifact-eval.pptx")).toMatchObject({ exists: true, preview: "slides", contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
    expect(resolved.items.find((item) => item.value === "reports/index.html")).toMatchObject({ exists: true, preview: "html" });
    expect(resolved.items.find((item) => item.value === "reports/missing.md")).toMatchObject({ exists: false });
    expect(resolved.items.find((item) => item.value === "http://localhost:4321/")).toMatchObject({ kind: "url", preview: "browser" });
    expect(resolved.items.find((item) => item.value === "ws://localhost:4321/socket")).toMatchObject({ kind: "url", preview: "browser" });

    const csvRead = await fetch(`${base}/workspace/ws_1/files/content?path=${encodeURIComponent("reports/artifact-eval.csv")}`, { headers: auth(token) });
    expect(await csvRead.json()).toMatchObject({ content: "name,revenue\nAda,10\nGrace,20\n" });

    const mdWrite = await fetch(`${base}/workspace/ws_1/files/content`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ path: "reports/artifact-eval.md", content: "# Updated\n" }),
    });
    expect(mdWrite.status).toBe(200);
    expect(await readFile(join(root, "reports", "artifact-eval.md"), "utf8")).toBe("# Updated\n");

    const xlsxWrite = await fetch(`${base}/workspace/ws_1/files/raw`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ path: "reports/artifact-eval.xlsx", dataBase64: Buffer.from([80, 75, 9, 9]).toString("base64") }),
    });
    expect(xlsxWrite.status).toBe(200);

    const xlsxDownload = await fetch(`${base}/workspace/ws_1/files/raw?path=${encodeURIComponent("reports/artifact-eval.xlsx")}`, { headers: auth(token) });
    expect(xlsxDownload.status).toBe(200);
    expect(Array.from(new Uint8Array(await xlsxDownload.arrayBuffer()))).toEqual([80, 75, 9, 9]);
  });

  // GBK 编码的中文 CSV（中文 Windows / Excel 遗产编码，无 BOM）：读取必须按探测到的
  // 编码解码（而非写死 UTF-8 得到 �），响应带 encoding；编辑保存回传 encoding 后
  // 按原编码写回，磁盘字节保持 GBK——否则保存一次就把文件悄悄转成 UTF-8，Excel 再
  // 打开反而乱码。修复前 GET 对 GBK 字节 toString("utf8")，工作台表格预览整屏乱码。
  test("gbk csv: read decodes via detected encoding, write round-trips in the original encoding", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-artifacts-gbk-"));
    roots.push(root);
    await mkdir(join(root, "reports"), { recursive: true });
    const gbkContent = "用例分类,用例编号,用例名称\n权限验证,TC-PERM-001,uap管理员访问权限验证\n";
    const gbkBytes = iconv.encode(gbkContent, "gb18030");
    await writeFile(join(root, "reports", "cases.csv"), gbkBytes);

    const { base, token } = await startOpenworkServer(root);

    const read = await fetch(`${base}/workspace/ws_1/files/content?path=${encodeURIComponent("reports/cases.csv")}`, { headers: auth(token) });
    expect(read.status).toBe(200);
    const snapshot = await read.json() as { content: string; encoding: string; updatedAt: number };
    expect(snapshot.content).toBe(gbkContent);
    expect(snapshot.encoding).toBe("gb18030");

    const edited = `${gbkContent}界面验证,TC-UI-001,登录页中文显示验证\n`;
    const write = await fetch(`${base}/workspace/ws_1/files/content`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        path: "reports/cases.csv",
        content: edited,
        encoding: snapshot.encoding,
        baseUpdatedAt: snapshot.updatedAt,
      }),
    });
    expect(write.status).toBe(200);
    expect(iconv.decode(await readFile(join(root, "reports", "cases.csv")), "gb18030")).toBe(edited);

    // 缺省（不带 encoding）保持历史行为：按 UTF-8 写回。
    const utf8Write = await fetch(`${base}/workspace/ws_1/files/content`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ path: "reports/cases.csv", content: gbkContent, force: true }),
    });
    expect(utf8Write.status).toBe(200);
    expect(await readFile(join(root, "reports", "cases.csv"), "utf8")).toBe(gbkContent);

    // 非法 encoding 值被拒绝，而不是静默落盘。
    const badWrite = await fetch(`${base}/workspace/ws_1/files/content`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ path: "reports/cases.csv", content: "x", encoding: "latin1", force: true }),
    });
    expect(badWrite.status).toBe(400);
  });

  // 默认(scratch)工作空间对每个会话做物理隔离:文件落在 `<root>/<dirId>/`,
  // sessionId→dirId 记录在 .mobilework-sessions.json。文件路由必须带 sessionId
  // 才能命中会话子目录,否则只按根解析会 404(见 preview-panels-merge 404 修复)。
  test("default workspace: file routes resolve a legacy session subdir via sessionId", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-scratch-"));
    roots.push(root);
    // 历史会话（扁平化前的随机目录形态）。
    const dirId = "dir_legacy_1";
    await mkdir(join(root, dirId), { recursive: true });
    await seedMapping(root, { ses_scratch_1: dirId });
    await writeFile(join(root, dirId, "notes.txt"), "hello from subdir\n", "utf8");

    const { base, token } = await startOpenworkServer(root, { isDefault: true });

    // 不带 sessionId:只解析到工作区根,子目录文件命不中 → 404。
    const miss = await fetch(`${base}/workspace/ws_1/files/content?path=notes.txt`, { headers: auth(token) });
    expect(miss.status).toBe(404);

    // 带 sessionId:解析到该会话子目录 → 命中。
    const readHit = await fetch(`${base}/workspace/ws_1/files/content?path=notes.txt&sessionId=ses_scratch_1`, { headers: auth(token) });
    expect(readHit.status).toBe(200);
    expect(await readHit.json()).toMatchObject({ content: "hello from subdir\n" });

    const statHit = await fetch(`${base}/workspace/ws_1/files/stat?path=notes.txt&sessionId=ses_scratch_1`, { headers: auth(token) });
    expect(await statHit.json()).toMatchObject({ exists: true, kind: "file" });

    const rawHit = await fetch(`${base}/workspace/ws_1/files/raw?path=notes.txt&sessionId=ses_scratch_1`, { headers: auth(token) });
    expect(rawHit.status).toBe(200);
    expect(new TextDecoder().decode(await rawHit.arrayBuffer())).toBe("hello from subdir\n");

    // 写回也须落到同一会话子目录,而非工作区根。
    const write = await fetch(`${base}/workspace/ws_1/files/content`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ path: "notes.txt", content: "edited in subdir\n", sessionId: "ses_scratch_1" }),
    });
    expect(write.status).toBe(200);
    expect(await readFile(join(root, dirId, "notes.txt"), "utf8")).toBe("edited in subdir\n");
  });

  // 历史复合形态会话（扁平化前默认空间：会话目录 = <容器>/<ts>，inbox 在容器内，
  // resolveSessionInbox 的 relPrefix 带 ../），上传附件在消息里写作
  // `../.mobilework/inbox/<sid>/<file>`。文件路由必须对会话目录解绝对并做容纳
  // 校验——修复前 normalizeWorkspaceRelativePath 对任何 `..` 一律 invalid_path
  // （MW209110040），附件预览/大小全挂。扁平新会话的 inbox 已回到会话目录内
  // （相对路径无 ../），该用例继续守住历史形态与越界判据。
  test("session-CWD-relative paths (../.mobilework/inbox/...) resolve against the session dir with containment checks", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-relpath-"));
    roots.push(root);
    const dirId = "c0";
    const tsDir = "2026-09-04-10-31-00";
    await mkdir(join(root, dirId, tsDir), { recursive: true });
    await seedMapping(root, { ses_ts_1: `${dirId}/${tsDir}` });
    await mkdir(join(root, dirId, ".mobilework", "inbox", "ses_ts_1"), { recursive: true });
    await writeFile(join(root, dirId, ".mobilework", "inbox", "ses_ts_1", "说明.md"), "# 附件内容\n", "utf8");

    const { base, token } = await startOpenworkServer(root);

    const relPath = "../.mobilework/inbox/ses_ts_1/说明.md";
    const readHit = await fetch(`${base}/workspace/ws_1/files/content?path=${encodeURIComponent(relPath)}&sessionId=ses_ts_1`, { headers: auth(token) });
    expect(readHit.status).toBe(200);
    expect(await readHit.json()).toMatchObject({ path: `${dirId}/.mobilework/inbox/ses_ts_1/说明.md`, content: "# 附件内容\n" });

    const statHit = await fetch(`${base}/workspace/ws_1/files/stat?path=${encodeURIComponent(relPath)}&sessionId=ses_ts_1`, { headers: auth(token) });
    expect(await statHit.json()).toMatchObject({ exists: true, kind: "file" });

    const rawHit = await fetch(`${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(relPath)}&sessionId=ses_ts_1`, { headers: auth(token) });
    expect(rawHit.status).toBe(200);
    expect(new TextDecoder().decode(await rawHit.arrayBuffer())).toBe("# 附件内容\n");

    // 越界不变：跳出工作区根的 `..` 仍 invalid_path。
    const escapeAttempt = await fetch(`${base}/workspace/ws_1/files/content?path=${encodeURIComponent("../../etc/passwd")}&sessionId=ses_ts_1`, { headers: auth(token) });
    expect(escapeAttempt.status).toBe(400);
    // 无 sessionId 时以工作区根为基准，`../` 出根 → 同样拒绝。
    const noSession = await fetch(`${base}/workspace/ws_1/files/content?path=${encodeURIComponent(relPath)}`, { headers: auth(token) });
    expect(noSession.status).toBe(400);
  });

  // HTML 预览的 <base href> 需要文件**所在目录**的绝对路径。默认工作空间下这个目录
  // 是 per-session 子目录（模型 CWD），渲染层只有 sessionId、算不出 dirId，故由服务端
  // 解析。两种工作空间的差异全落在 resolveWorkspaceFileAbsPath 里。
  test("preview-base resolves the containing directory for both workspace kinds", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-preview-base-"));
    roots.push(root);
    // 历史会话（扁平化前的随机目录形态）。
    const dirId = "dir_preview_1";
    await seedMapping(root, { ses_preview_1: dirId });
    await mkdir(join(root, dirId, "site"), { recursive: true });
    await writeFile(join(root, dirId, "site", "index.html"), "<h1>in subdir</h1>", "utf8");
    // 同名文件也放一份在工作区根，用来证明「带 sessionId 时子目录优先」不是巧合。
    await mkdir(join(root, "site"), { recursive: true });
    await writeFile(join(root, "site", "index.html"), "<h1>at root</h1>", "utf8");

    const { base, token } = await startOpenworkServer(root, { isDefault: true });
    const query = (extra = "") =>
      `${base}/workspace/ws_1/files/preview-base?path=${encodeURIComponent("site/index.html")}${extra}`;

    // 默认空间 + sessionId → 会话子目录。
    const scoped = await fetch(query("&sessionId=ses_preview_1"), { headers: auth(token) });
    expect(scoped.status).toBe(200);
    expect(await scoped.json()).toMatchObject({
      ok: true,
      path: "site/index.html",
      directory: join(root, dirId, "site"),
    });

    // 默认空间不带 sessionId → 回落工作区根（老会话的文件确实在根上）。
    const rooted = await fetch(query(), { headers: auth(token) });
    expect(await rooted.json()).toMatchObject({ directory: join(root, "site") });

    // 未知 sessionId 无映射 → 同样回落根，而不是报错。
    const unmapped = await fetch(query("&sessionId=ses_does_not_exist"), { headers: auth(token) });
    expect(await unmapped.json()).toMatchObject({ directory: join(root, "site") });

    // 文件不存在 → 404（不能凭空签发一个目录 handle）。
    const missing = await fetch(
      `${base}/workspace/ws_1/files/preview-base?path=${encodeURIComponent("site/nope.html")}`,
      { headers: auth(token) },
    );
    expect(missing.status).toBe(404);

    // 路径穿越 → 400，不泄漏工作区外的目录。
    const traversal = await fetch(
      `${base}/workspace/ws_1/files/preview-base?path=${encodeURIComponent("../outside.html")}`,
      { headers: auth(token) },
    );
    expect(traversal.status).toBe(400);
  });

  // 「在文件夹中显示 / 用系统程序打开」需要文件**本身**的绝对路径。渲染层曾用
  // `${workspaceRoot}/${relativePath}` 朴素拼接，在默认工作空间下必然指向不存在的路径，
  // 而 shell.showItemInFolder 对不存在路径静默 no-op —— 表现为「按钮点了没反应」。
  test("resolve-path returns the file's own absolute path, honouring the session subdir", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-resolve-path-"));
    roots.push(root);
    // 历史会话（扁平化前的随机目录形态）。
    const dirId = "dir_resolve_1";
    await seedMapping(root, { ses_resolve_1: dirId });
    await mkdir(join(root, dirId, "site"), { recursive: true });
    await writeFile(join(root, dirId, "site", "index.html"), "<h1>in subdir</h1>", "utf8");
    await mkdir(join(root, "site"), { recursive: true });
    await writeFile(join(root, "site", "index.html"), "<h1>at root</h1>", "utf8");

    const { base, token } = await startOpenworkServer(root, { isDefault: true });
    const query = (extra = "") =>
      `${base}/workspace/ws_1/files/resolve-path?path=${encodeURIComponent("site/index.html")}${extra}`;

    // 关键用例：带 sessionId 时必须落到会话子目录，而不是朴素拼接的工作区根。
    const scoped = await fetch(query("&sessionId=ses_resolve_1"), { headers: auth(token) });
    expect(scoped.status).toBe(200);
    expect(await scoped.json()).toMatchObject({
      ok: true,
      path: "site/index.html",
      absolutePath: join(root, dirId, "site", "index.html"),
    });

    // 不带 sessionId → 回落工作区根，与 preview-base 同口径。
    const rooted = await fetch(query(), { headers: auth(token) });
    expect(await rooted.json()).toMatchObject({ absolutePath: join(root, "site", "index.html") });

    // 文件不存在 → 404，而不是回一个指向空气的路径让桌面端静默失败。
    const missing = await fetch(
      `${base}/workspace/ws_1/files/resolve-path?path=${encodeURIComponent("site/nope.html")}`,
      { headers: auth(token) },
    );
    expect(missing.status).toBe(404);

    // 路径穿越 → 400。
    const traversal = await fetch(
      `${base}/workspace/ws_1/files/resolve-path?path=${encodeURIComponent("../outside.html")}`,
      { headers: auth(token) },
    );
    expect(traversal.status).toBe(400);
  });

  test("preview-base on a non-default workspace always resolves against the root", async () => {
    const root = await createWorkspaceRoot();
    const { base, token } = await startOpenworkServer(root);

    // 非默认工作空间没有 per-session 子目录：即便带 sessionId 也恒为工作区根。
    const withSession = await fetch(
      `${base}/workspace/ws_1/files/preview-base?path=${encodeURIComponent("reports/index.html")}&sessionId=ses_anything`,
      { headers: auth(token) },
    );
    expect(withSession.status).toBe(200);
    expect(await withSession.json()).toMatchObject({ directory: join(root, "reports") });
  });

  // result_file 交付物写入 <会话子目录>/.mobilework/outbox（与 inbox 同一约定）。
  // artifacts 路由不带 sessionId 只列工作区根 outbox 会漏掉它们 → 交付卡预览
  // File not found。带 sessionId 时子目录 outbox 优先、根 outbox 兜底。
  test("default workspace: artifacts routes resolve a legacy session subdir outbox via sessionId", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-outbox-"));
    roots.push(root);
    // 历史会话（扁平化前的随机目录形态）。
    const dirId = "dir_outbox_1";
    await seedMapping(root, { ses_scratch_outbox: dirId });
    const subdirOutbox = join(root, dirId, ".mobilework", "outbox", "ses_scratch_outbox");
    await mkdir(subdirOutbox, { recursive: true });
    await writeFile(join(subdirOutbox, "交付报告.pptx"), Buffer.from([80, 75, 3, 4]));

    const { base, token } = await startOpenworkServer(root, { isDefault: true });

    // 不带 sessionId:只列工作区根 outbox → 空。
    const miss = await fetch(`${base}/workspace/ws_1/artifacts`, { headers: auth(token) });
    expect(await miss.json()).toMatchObject({ items: [] });

    // 带 sessionId:命中会话子目录 outbox,path 带 .mobilework/outbox/ 前缀。
    const hit = await fetch(`${base}/workspace/ws_1/artifacts?sessionId=ses_scratch_outbox`, { headers: auth(token) });
    const listed = await hit.json() as { items: Array<{ id: string; path: string }> };
    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]!.path).toBe(".mobilework/outbox/ses_scratch_outbox/交付报告.pptx");

    // 列出的 path 可直接经 /files/raw（带 sessionId）预览命中。
    const raw = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(listed.items[0]!.path)}&sessionId=ses_scratch_outbox`,
      { headers: auth(token) },
    );
    expect(raw.status).toBe(200);

    // 下载路由同样按 sessionId 解析子目录 outbox。
    const download = await fetch(
      `${base}/workspace/ws_1/artifacts/${encodeURIComponent(listed.items[0]!.id)}?sessionId=ses_scratch_outbox`,
      { headers: auth(token) },
    );
    expect(download.status).toBe(200);
    expect(Array.from(new Uint8Array(await download.arrayBuffer()))).toEqual([80, 75, 3, 4]);

    // resolve 路由带 sessionId 时,相对路径的存在性检查命中会话子目录。
    await writeFile(join(root, dirId, "notes.md"), "# notes\n", "utf8");
    const resolveResponse = await fetch(`${base}/workspace/ws_1/artifacts/resolve`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ targets: [{ kind: "file", value: "notes.md", confidence: 80 }], sessionId: "ses_scratch_outbox" }),
    });
    const resolved = await resolveResponse.json() as { items: Array<{ value: string; exists: boolean }> };
    expect(resolved.items.find((item) => item.value === "notes.md")).toMatchObject({ exists: true });
  });

  // 过渡期形态的兼容覆盖（映射 = 裸 dirId、时间目录嵌套其内、交付物复制进 <ts>/）：
  // listing 把时间目录作为第一优先根，path 带 <ts>/ 前缀（以会话子目录为基准）→
  // /files/raw 预览与下载路由直接命中；旧位置（会话子目录直下的 outbox）继续兜底
  // 列出。新会话已改为复合映射（见下个测试），此路径仅服务过渡期数据。
  test("default workspace: artifacts routes cover the nested timestamp artifact dir (transition-era data)", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-ts-artifacts-"));
    roots.push(root);
    // 过渡期夹具：映射 = 裸 dirId、时间目录嵌套其内（首版实现的数据形态），
    // 手工建目录 + 直写映射模拟。
    const dirId = "dir_ts_nested";
    const tsDir = "2026-08-31-10-00-00";
    await mkdir(join(root, dirId, tsDir), { recursive: true });
    await seedMapping(root, { ses_ts_nested: dirId });
    const tsOutbox = join(root, dirId, tsDir, ".mobilework", "outbox", "ses_ts_nested");
    await mkdir(tsOutbox, { recursive: true });
    await writeFile(join(tsOutbox, "新交付.pptx"), Buffer.from([80, 75, 3, 4]));
    // 历史位置（时间目录之前的旧会话行为）里的交付物仍要列出（兜底根）。
    const legacyOutbox = join(root, dirId, ".mobilework", "outbox", "ses_ts_nested");
    await mkdir(legacyOutbox, { recursive: true });
    await writeFile(join(legacyOutbox, "旧交付.md"), "legacy", "utf8");

    const { base, token } = await startOpenworkServer(root, { isDefault: true });

    const hit = await fetch(`${base}/workspace/ws_1/artifacts?sessionId=ses_ts_nested`, { headers: auth(token) });
    const listed = await hit.json() as { items: Array<{ id: string; path: string }> };
    const paths = listed.items.map((item) => item.path).sort();
    expect(paths).toEqual([
      `${tsDir}/.mobilework/outbox/ses_ts_nested/新交付.pptx`,
      ".mobilework/outbox/ses_ts_nested/旧交付.md",
    ].sort());

    // 时间目录批次的 path（带 <ts>/ 前缀、以会话子目录为基准）可直接经 /files/raw
    // （带 sessionId）预览命中。
    const tsItem = listed.items.find((item) => item.path.startsWith(`${tsDir}/`))!;
    const raw = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(tsItem.path)}&sessionId=ses_ts_nested`,
      { headers: auth(token) },
    );
    expect(raw.status).toBe(200);

    // 下载路由按同一根序列（时间目录优先）解析。
    const download = await fetch(
      `${base}/workspace/ws_1/artifacts/${encodeURIComponent(tsItem.id)}?sessionId=ses_ts_nested`,
      { headers: auth(token) },
    );
    expect(download.status).toBe(200);
    expect(Array.from(new Uint8Array(await download.arrayBuffer()))).toEqual([80, 75, 3, 4]);
  });

  // 默认空间历史复合映射会话（扁平化前形态 `<容器>/<ts>`，引擎 CWD 即时间目录）：
  // source 产物与 outbox 副本都直接落 <ts>/ 内。listing 以时间目录为会话目录基准
  // （path 无 <ts>/ 前缀），预览/下载直接命中。扁平化后老数据照常列出（回归）。
  test("default workspace: legacy composite mapping sessions list artifacts inside the timestamp dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-composite-ts-"));
    roots.push(root);
    const composite = "c0/2026-08-31-18-05-33";
    await mkdir(join(root, composite), { recursive: true });
    await seedMapping(root, { ses_composite: composite });
    const sessionDir = join(root, composite);
    const sessionOutbox = join(sessionDir, ".mobilework", "outbox", "ses_composite");
    await mkdir(sessionOutbox, { recursive: true });
    await writeFile(join(sessionOutbox, "交付.pptx"), Buffer.from([80, 75, 3, 4]));

    const { base, token } = await startOpenworkServer(root, { isDefault: true });

    const hit = await fetch(`${base}/workspace/ws_1/artifacts?sessionId=ses_composite`, { headers: auth(token) });
    const listed = await hit.json() as { items: Array<{ id: string; path: string }> };
    const paths = listed.items.map((item) => item.path).sort();
    expect(paths).toEqual([".mobilework/outbox/ses_composite/交付.pptx"]);

    const raw = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(".mobilework/outbox/ses_composite/交付.pptx")}&sessionId=ses_composite`,
      { headers: auth(token) },
    );
    expect(raw.status).toBe(200);

    const download = await fetch(
      `${base}/workspace/ws_1/artifacts/${encodeURIComponent(listed.items[0]!.id)}?sessionId=ses_composite`,
      { headers: auth(token) },
    );
    expect(download.status).toBe(200);
    expect(Array.from(new Uint8Array(await download.arrayBuffer()))).toEqual([80, 75, 3, 4]);
  });

  // 共享根 local 工作区（本地文件夹/自动化）：时间目录即会话子目录（dirId = ts）。
  // 之前此类工作区无映射、产物只落工作区根；现在新会话经映射解析到时间目录，
  // listing/预览/下载全部命中（工作区根 outbox 继续兜底）。
  test("non-default workspace: timestamp dirId sessions resolve outbox via the mapping", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-shared-ts-"));
    roots.push(root);
    const store = new SessionSubdirStore(root);
    const tsDir = store.allocateTimestampDir();
    store.bind("ses_shared_ts", tsDir);
    const sessionOutbox = join(root, tsDir, ".mobilework", "outbox", "ses_shared_ts");
    await mkdir(sessionOutbox, { recursive: true });
    await writeFile(join(sessionOutbox, "任务产物.xlsx"), Buffer.from([80, 75, 3, 4]));
    // 工作区根的旧数据（无映射时代的会话产物）继续列出。
    const rootOutbox = join(root, ".mobilework", "outbox", "ses_legacy_root");
    await mkdir(rootOutbox, { recursive: true });
    await writeFile(join(rootOutbox, "旧产物.md"), "legacy", "utf8");

    const { base, token } = await startOpenworkServer(root);

    const hit = await fetch(`${base}/workspace/ws_1/artifacts?sessionId=ses_shared_ts`, { headers: auth(token) });
    const listed = await hit.json() as { items: Array<{ id: string; path: string }> };
    const paths = listed.items.map((item) => item.path).sort();
    expect(paths).toEqual([
      ".mobilework/outbox/ses_legacy_root/旧产物.md",
      ".mobilework/outbox/ses_shared_ts/任务产物.xlsx",
    ].sort());

    const tsItem = listed.items.find((item) => item.path.endsWith("任务产物.xlsx"))!;
    const raw = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(tsItem.path)}&sessionId=ses_shared_ts`,
      { headers: auth(token) },
    );
    expect(raw.status).toBe(200);
  });

  // 默认空间新会话（扁平映射 `<ts>`，引擎 CWD 即时间目录，顶层无随机容器）：
  // source 产物与 outbox 副本都落 <ts>/ 内——「产物按任务时间目录存放」的落点。
  // listing 以时间目录为会话目录基准（path 无前缀），预览/下载直接命中。
  test("default workspace: flat timestamp mapping sessions list artifacts inside the timestamp dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-flat-ts-"));
    roots.push(root);
    const store = new SessionSubdirStore(root);
    const tsDir = store.allocateTimestampDir(new Date(2026, 8, 15, 10, 0, 0));
    store.bind("ses_flat", tsDir);
    const sessionOutbox = join(root, tsDir, ".mobilework", "outbox", "ses_flat");
    await mkdir(sessionOutbox, { recursive: true });
    await writeFile(join(sessionOutbox, "交付.pptx"), Buffer.from([80, 75, 3, 4]));

    const { base, token } = await startOpenworkServer(root, { isDefault: true });

    const hit = await fetch(`${base}/workspace/ws_1/artifacts?sessionId=ses_flat`, { headers: auth(token) });
    const listed = await hit.json() as { items: Array<{ id: string; path: string }> };
    const paths = listed.items.map((item) => item.path).sort();
    expect(paths).toEqual([".mobilework/outbox/ses_flat/交付.pptx"]);

    const raw = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(".mobilework/outbox/ses_flat/交付.pptx")}&sessionId=ses_flat`,
      { headers: auth(token) },
    );
    expect(raw.status).toBe(200);

    const download = await fetch(
      `${base}/workspace/ws_1/artifacts/${encodeURIComponent(listed.items[0]!.id)}?sessionId=ses_flat`,
      { headers: auth(token) },
    );
    expect(download.status).toBe(200);
    expect(Array.from(new Uint8Array(await download.arrayBuffer()))).toEqual([80, 75, 3, 4]);
  });

  // 中文(非 ASCII)文件名过去会让 /files/raw 返回 500:basename 里的非 latin1
  // 字符无法编成 ByteString,`Headers.set("Content-Disposition", ...)` 直接抛错。
  // 现在用 RFC 6266 的 filename*=UTF-8'' 承载,应正常 200 并保留原始文件名。
  test("raw route serves non-ascii (中文) filenames instead of 500", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-cjk-"));
    roots.push(root);
    const filename = "封面图.png";
    const bytes = [0x89, 0x50, 0x4e, 0x47];
    await writeFile(join(root, filename), Buffer.from(bytes));

    const { base, token } = await startOpenworkServer(root, { isDefault: true });

    const raw = await fetch(`${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(filename)}`, {
      headers: auth(token),
    });
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-type")).toBe("image/png");
    const disposition = raw.headers.get("content-disposition") ?? "";
    expect(disposition).toContain(`filename*=UTF-8''${encodeURIComponent(filename)}`);
    expect(Array.from(new Uint8Array(await raw.arrayBuffer()))).toEqual(bytes);
  });

  test("source 模式从任务记录列出并访问工作区内外源文件，且拒绝未成功登记的绝对路径", async () => {
    const root = await mkdtemp(join(tmpdir(), "openwork-source-artifacts-"));
    const outside = await mkdtemp(join(tmpdir(), "openwork-source-outside-"));
    roots.push(root, outside);
    const sessionId = "ses_source_files";
    const workspaceSource = "reports/source.md";
    const workspaceSourceAbs = join(root, workspaceSource);
    const outsideSource = join(outside, "outside.md");
    const skippedOutside = join(outside, "skipped.md");
    await mkdir(join(root, "reports"), { recursive: true });
    await writeFile(workspaceSourceAbs, "# workspace source\n", "utf8");
    await writeFile(outsideSource, "# outside source\n", "utf8");
    await writeFile(skippedOutside, "# must stay private\n", "utf8");

    // 模拟升级前留下的同名 outbox。source 记录存在后不能再把 UI 切回这些副本。
    const staleOutbox = join(root, ".mobilework", "outbox", sessionId);
    await mkdir(staleOutbox, { recursive: true });
    await writeFile(join(staleOutbox, "source.md"), "stale workspace copy", "utf8");
    await writeFile(join(staleOutbox, "outside.md"), "stale outside copy", "utf8");

    const opencodeBaseUrl = startResultFileTranscriptServer(
      sessionId,
      [workspaceSource, outsideSource],
      [workspaceSource, outsideSource, skippedOutside],
    );
    const { base, token } = await startOpenworkServer(root, {
      opencodeBaseUrl,
      resultFileDeliveryMode: "source",
    });
    const sessionQuery = `sessionId=${encodeURIComponent(sessionId)}`;

    const list = await fetch(`${base}/workspace/ws_1/artifacts?${sessionQuery}`, { headers: auth(token) });
    expect(list.status).toBe(200);
    const listed = await list.json() as { items: Array<{ path: string }> };
    expect(listed.items.map((item) => item.path).sort()).toEqual([outsideSource, workspaceSource].sort());
    expect(listed.items.some((item) => item.path.includes(".mobilework"))).toBe(false);

    const resolveResponse = await fetch(`${base}/workspace/ws_1/artifacts/resolve`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({
        sessionId,
        targets: [
          { kind: "file", value: outsideSource, confidence: 100 },
          { kind: "file", value: skippedOutside, confidence: 100 },
        ],
      }),
    });
    const resolved = await resolveResponse.json() as { items: Array<{ value: string; exists: boolean }> };
    expect(resolved.items).toEqual([expect.objectContaining({ value: outsideSource, exists: true })]);

    const raw = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(outsideSource)}&${sessionQuery}`,
      { headers: auth(token) },
    );
    expect(raw.status).toBe(200);
    expect(await raw.text()).toBe("# outside source\n");

    const previewBase = await fetch(
      `${base}/workspace/ws_1/files/preview-base?path=${encodeURIComponent(outsideSource)}&${sessionQuery}`,
      { headers: auth(token) },
    );
    expect(await previewBase.json()).toMatchObject({ directory: outside });

    const resolvePathResponse = await fetch(
      `${base}/workspace/ws_1/files/resolve-path?path=${encodeURIComponent(outsideSource)}&${sessionQuery}`,
      { headers: auth(token) },
    );
    expect(await resolvePathResponse.json()).toMatchObject({ absolutePath: outsideSource });

    const edit = await fetch(`${base}/workspace/ws_1/files/content`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ path: outsideSource, content: "# edited source\n", sessionId }),
    });
    expect(edit.status).toBe(200);
    expect(await readFile(outsideSource, "utf8")).toBe("# edited source\n");

    const unauthorized = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(skippedOutside)}&${sessionQuery}`,
      { headers: auth(token) },
    );
    expect(unauthorized.status).toBe(400);

    const missingSession = await fetch(
      `${base}/workspace/ws_1/files/raw?path=${encodeURIComponent(outsideSource)}`,
      { headers: auth(token) },
    );
    expect(missingSession.status).toBe(400);
  });
});
