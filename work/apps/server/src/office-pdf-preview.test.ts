import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import type { BigIntStats, PathLike, StatOptions, Stats } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createOfficePdfConverter } from "./office-pdf-converter.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";
import { workspaceIdForPath } from "./workspaces.js";

type Served = { port: number; stop: (closeActiveConnections?: boolean) => void | Promise<void> };

const stops: Array<() => void | Promise<void>> = [];
const roots: string[] = [];

afterEach(async () => {
  while (stops.length) await stops.pop()?.();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
  delete process.env.FAKE_SOFFICE_COUNTER;
});

// 假 soffice:模拟 `--convert-to pdf --outdir <dir> <input>` 的产出,
// 每次被 spawn 往 FAKE_SOFFICE_COUNTER 文件追加一行,用于断言缓存命中不再起进程。
const FAKE_SOFFICE_SCRIPT = `#!/bin/sh
echo spawn >> "$FAKE_SOFFICE_COUNTER"
outdir=""
input=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--outdir" ]; then outdir="$arg"; fi
  prev="$arg"
  input="$arg"
done
base=$(basename "$input")
printf '%s\n' '%PDF-1.4 fake' > "$outdir/\${base%.*}.pdf"
`;

async function createWorkspaceRoot(withFakeSoffice: boolean) {
  const root = await mkdtemp(join(tmpdir(), "openwork-pdf-preview-"));
  roots.push(root);
  await writeFile(join(root, "deck.pptx"), new Uint8Array([80, 75, 3, 4, 5, 6, 7, 8]));
  await writeFile(join(root, "report.doc"), Buffer.from("d0cf11e0a1b11ae1", "hex"));
  await writeFile(join(root, "notes.md"), "# Notes\n", "utf8");
  let sofficeBin: string | null = null;
  let counterPath: string | null = null;
  if (withFakeSoffice) {
    const binDir = join(root, "bin");
    await mkdir(binDir, { recursive: true });
    sofficeBin = join(binDir, "soffice");
    await writeFile(sofficeBin, FAKE_SOFFICE_SCRIPT, "utf8");
    await chmod(sofficeBin, 0o755);
    counterPath = join(root, "spawn-count.log");
    process.env.FAKE_SOFFICE_COUNTER = counterPath;
  }
  return { root, sofficeBin, counterPath };
}

async function startOpenworkServer(workspaceRoot: string, officeConverterBin?: string | null, workspaceId = "ws_1") {
  const config: ServerConfig = {
    host: "127.0.0.1",
    port: 0,
    token: "owt_test_token",
    hostToken: "owt_host_token",
    corsOrigins: ["*"],
    workspaces: [{ id: workspaceId, name: "Workspace", path: workspaceRoot, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [workspaceRoot],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "cli",
    hostTokenSource: "cli",
    logFormat: "pretty",
    logRequests: false,
    officeConverterBin: officeConverterBin ?? null,
  };
  const server = await startServer(config) as Served;
  stops.push(() => server.stop(true));
  return { base: `http://127.0.0.1:${server.port}`, token: config.token };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function countSpawns(counterPath: string): Promise<number> {
  try {
    const raw = await readFile(counterPath, "utf8");
    return raw.trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

describe("GET /workspace/:id/files/pdf-preview", () => {
  test("未配置 soffice 时返回 501 converter_unavailable", async () => {
    const { root } = await createWorkspaceRoot(false);
    const { base, token } = await startOpenworkServer(root);

    for (const path of ["deck.pptx", "report.doc"]) {
      const response = await fetch(`${base}/workspace/ws_1/files/pdf-preview?path=${encodeURIComponent(path)}`, { headers: auth(token) });
      expect(response.status).toBe(501);
      expect(await response.json()).toMatchObject({ causeCode: "converter_unavailable" });
    }
  });

  test("DOC 预览支持生成文件及会话相对附件，保留原文件并拒绝越界", async () => {
    const { root } = await createWorkspaceRoot(false);
    const sessionId = "ses_doc_preview";
    // 历史复合形态（扁平化前默认空间）：会话目录 = <容器>/<ts>，inbox 在容器内，
    // 附件按 `../.mobilework/inbox/<sid>/` 相对读取——../ 越界判据由该形态守住
    //（扁平新会话的 inbox 在会话目录内，无 ../，不经过此路径形态）。
    const dirId = "dir_doc";
    const sessionDir = join(dirId, "2026-09-09-11-39-33");
    await mkdir(join(root, sessionDir), { recursive: true });
    await writeFile(
      join(root, ".mobilework-sessions.json"),
      JSON.stringify({ version: 1, sessions: { [sessionId]: sessionDir }, pending: [] }),
      "utf8",
    );
    const inbox = join(root, dirId, ".mobilework", "inbox", sessionId);
    await mkdir(inbox, { recursive: true });
    const original = await readFile(join(root, "report.doc"));
    const cacheRoot = join(root, ".mobilework", "cache", "pdf-preview");
    await mkdir(cacheRoot, { recursive: true });
    // 此测试验证真实 HTTP 路由和缓存读取；实际转换由 soffice 冒烟测试覆盖。
    // process.execPath 不接受 soffice 参数，若错误地重启转换会使测试失败。
    const { base, token } = await startOpenworkServer(root, process.execPath);
    for (const [path, absolutePath, scopedSession] of [
      ["report.doc", join(root, "report.doc"), ""],
      ["REPORT.DOC", join(root, sessionDir, "REPORT.DOC"), sessionId],
      [`../.mobilework/inbox/${sessionId}/中文附件.doc`, join(inbox, "中文附件.doc"), sessionId],
    ]) {
      await writeFile(absolutePath, original);
      const info = await stat(absolutePath);
      const key = createHash("sha1").update(`${absolutePath}|${info.mtimeMs}|${info.size}`).digest("hex");
      const pdf = Buffer.from("%PDF-1.4 cached DOC preview\n");
      await writeFile(join(cacheRoot, `${key}.pdf`), pdf);
      const query = new URLSearchParams({ path, sessionId: scopedSession });
      const response = await fetch(`${base}/workspace/ws_1/files/pdf-preview?${query}`, { headers: auth(token) });
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("application/pdf");
      expect(response.headers.get("Content-Disposition")).toContain(".pdf");
      expect(Buffer.from(await response.arrayBuffer())).toEqual(pdf);
      expect(await readFile(absolutePath)).toEqual(original);
      const raw = await fetch(`${base}/workspace/ws_1/files/raw?${query}`, { headers: auth(token) });
      expect(raw.headers.get("Content-Type")).toBe("application/msword");
      expect(Buffer.from(await raw.arrayBuffer())).toEqual(original);
    }
    for (const query of [
      // 复合形态会话目录在根下两层，跳出工作区根需三级 ../。
      new URLSearchParams({ path: "../../../outside.doc", sessionId }),
      new URLSearchParams({ path: `../.mobilework/inbox/${sessionId}/中文附件.doc` }),
    ]) {
      const denied = await fetch(`${base}/workspace/ws_1/files/pdf-preview?${query}`, { headers: auth(token) });
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({ causeCode: "invalid_path" });
    }
  });

  test("配置 soffice 后转换 pptx 为 PDF,缓存命中第二次不再 spawn", async () => {
    const { root, sofficeBin, counterPath } = await createWorkspaceRoot(true);
    const { base, token } = await startOpenworkServer(root, sofficeBin);

    const url = `${base}/workspace/ws_1/files/pdf-preview?path=${encodeURIComponent("deck.pptx")}`;
    const first = await fetch(url, { headers: auth(token) });
    expect(first.status).toBe(200);
    expect(first.headers.get("Content-Type")).toBe("application/pdf");
    expect(first.headers.get("Content-Disposition")).toContain("inline");
    expect(Buffer.from(await first.arrayBuffer()).toString("utf8")).toContain("%PDF-1.4 fake");
    expect(await countSpawns(counterPath!)).toBe(1);

    // 第二次命中 <workspace>/.mobilework/cache/pdf-preview 缓存,不再起 soffice。
    const second = await fetch(url, { headers: auth(token) });
    expect(second.status).toBe(200);
    expect(Buffer.from(await second.arrayBuffer()).toString("utf8")).toContain("%PDF-1.4 fake");
    expect(await countSpawns(counterPath!)).toBe(1);
  });

  test("文件不存在返回 404,非白名单扩展与路径穿越返回 400", async () => {
    const { root, sofficeBin } = await createWorkspaceRoot(true);
    const { base, token } = await startOpenworkServer(root, sofficeBin);

    const missing = await fetch(`${base}/workspace/ws_1/files/pdf-preview?path=${encodeURIComponent("missing.pptx")}`, { headers: auth(token) });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ causeCode: "file_not_found" });

    const wrongExt = await fetch(`${base}/workspace/ws_1/files/pdf-preview?path=${encodeURIComponent("notes.md")}`, { headers: auth(token) });
    expect(wrongExt.status).toBe(400);
    expect(await wrongExt.json()).toMatchObject({ causeCode: "invalid_path" });

    const traversal = await fetch(`${base}/workspace/ws_1/files/pdf-preview?path=${encodeURIComponent("../deck.pptx")}`, { headers: auth(token) });
    expect(traversal.status).toBe(400);
    expect(await traversal.json()).toMatchObject({ causeCode: "invalid_path" });
  });
});

describe("createOfficePdfConverter", () => {
  test("sofficeBin 为 null 时返回 null", () => {
    expect(createOfficePdfConverter({ sofficeBin: null, cacheRoot: "/tmp/x" })).toBeNull();
  });

  test("同 key 并发转换去重,只 spawn 一次", async () => {
    const { root, sofficeBin, counterPath } = await createWorkspaceRoot(true);
    const converter = createOfficePdfConverter({ sofficeBin, cacheRoot: join(root, "cache") });
    expect(converter).not.toBeNull();

    const absPath = join(root, "deck.pptx");
    const [first, second] = await Promise.all([converter!.convertToPdf(absPath), converter!.convertToPdf(absPath)]);
    expect(first).toBe(second);
    expect(await countSpawns(counterPath!)).toBe(1);

    // 已落缓存,再次转换直接命中。
    const third = await converter!.convertToPdf(absPath);
    expect(third).toBe(first);
    expect(await countSpawns(counterPath!)).toBe(1);
  });
});


async function registeredOfficeFixture() {
  const f = await createWorkspaceRoot(true);
  const workspaceId = workspaceIdForPath(f.root);
  const { base, token } = await startOpenworkServer(f.root, f.sofficeBin, workspaceId);
  const request = (path: string, method = "GET", body?: unknown) => fetch(`${base}${path}`, {
    method, headers: { ...auth(token), "X-OpenWork-Host-Token": "owt_host_token", "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const preview = () => request(`/workspace/${workspaceId}/files/pdf-preview?path=deck.pptx`);
  const reregister = async () => {
    expect((await request(`/workspaces/${workspaceId}`, "DELETE")).status).toBe(200);
    expect((await request("/workspaces/local", "POST", { folderPath: f.root, name: "重新登记" })).status).toBe(201);
  };
  return { ...f, request, preview, reregister };
}

test("工作区删除后同路径重新登记，新 PDF 转换继续成功并保留同登记单飞", async () => {
  const f = await registeredOfficeFixture();
  const first = await f.preview();
  expect(first.status).toBe(200);
  await first.arrayBuffer();
  await f.reregister();
  await writeFile(join(f.root, "deck.pptx"), "重新登记后更新的文件内容");
  const before = await countSpawns(f.counterPath!);
  const responses = await Promise.all([f.preview(), f.preview()]);
  for (const response of responses) {
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("%PDF-1.4 fake");
  }
  expect(await countSpawns(f.counterPath!)).toBe(before + 1);
});


function pauseStatOnce(matches: (path: PathLike) => boolean) {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = fs.stat;
  let captured = false;
  function delayedStat(path: PathLike, options?: StatOptions & { bigint?: false }): Promise<Stats>;
  function delayedStat(path: PathLike, options: StatOptions & { bigint: true }): Promise<BigIntStats>;
  function delayedStat(path: PathLike, options?: StatOptions): Promise<Stats | BigIntStats>;
  async function delayedStat(path: PathLike, options?: StatOptions): Promise<Stats | BigIntStats> {
    if (!captured && matches(path)) {
      captured = true;
      entered.resolve();
      await release.promise;
    }
    return original(path, options);
  }
  const stat = spyOn(fs, "stat").mockImplementation(delayedStat);
  return { entered: entered.promise, release: () => release.resolve(), restore: () => stat.mockRestore() };
}

test("首次 PDF 预览读取源文件期间删除重建，旧请求不能取得新登记的转换器", async () => {
  const f = await registeredOfficeFixture();
  const pause = pauseStatOnce(path => path === join(f.root, "deck.pptx"));
  const pending = f.preview();
  try {
    await pause.entered;
    await f.reregister();
    pause.release();
    const response = await pending;
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ causeCode: "workspace_changed" });
    expect(await countSpawns(f.counterPath!)).toBe(0);
  } finally { pause.release(); pause.restore(); await pending.catch(() => undefined); }
});


test("已开始的 PDF 转换在登记撤销后不能发布缓存，新请求可独立转换", async () => {
  const f = await registeredOfficeFixture();
  const pause = pauseStatOnce(path => String(path).endsWith("/out/deck.pdf"));
  const pending = f.preview();
  try {
    await pause.entered;
    await f.reregister();
    const current = await f.preview();
    expect(current.status).toBe(200);
    expect(await current.text()).toContain("%PDF-1.4 fake");
    pause.release();
    const old = await pending;
    expect(old.status).toBe(409);
    expect(await old.json()).toMatchObject({ causeCode: "workspace_changed" });
    expect(await countSpawns(f.counterPath!)).toBe(2);
  } finally { pause.release(); pause.restore(); await pending.catch(() => undefined); }
});
