import { describe, expect, test } from "bun:test";
import { realpathSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  classifyOpencodeSessionRequest,
  createGlobalEventSseTransform,
  directoryWithinWorkspace,
  isOpencodeEventStreamRequest,
  mergeSessionLists,
  hasDirectoryQueryParam,
  overrideDirectoryQueryParam,
  realpathBestEffort,
  splitSseFrames,
  transformGlobalEventFrame,
} from "./session-aggregate.js";
import type { SessionInfoReadModel } from "./session-read-model.js";

function session(id: string, updated?: number, created?: number): SessionInfoReadModel {
  return { id, time: { created, updated } };
}

describe("classifyOpencodeSessionRequest", () => {
  test("POST /session is a create", () => {
    expect(classifyOpencodeSessionRequest("POST", "/session")).toEqual({ kind: "create" });
  });

  test("GET /session is a list", () => {
    expect(classifyOpencodeSessionRequest("GET", "/session")).toEqual({ kind: "list" });
  });

  test("a per-session path carries the session id", () => {
    expect(classifyOpencodeSessionRequest("POST", "/session/ses_abc/prompt_async")).toEqual({
      kind: "session",
      sessionId: "ses_abc",
    });
    expect(classifyOpencodeSessionRequest("GET", "/session/ses_abc")).toEqual({
      kind: "session",
      sessionId: "ses_abc",
    });
  });

  test("non-session paths are other", () => {
    expect(classifyOpencodeSessionRequest("GET", "/config").kind).toBe("other");
    expect(classifyOpencodeSessionRequest("POST", "/find").kind).toBe("other");
  });

  test("a trailing-slash or query is tolerated", () => {
    expect(classifyOpencodeSessionRequest("POST", "/session/")).toEqual({ kind: "create" });
    expect(classifyOpencodeSessionRequest("GET", "/session/ses_x/message?limit=5")).toEqual({
      kind: "session",
      sessionId: "ses_x",
    });
  });
});

describe("mergeSessionLists", () => {
  test("merges multiple lists sorted by updated time, newest first", () => {
    const merged = mergeSessionLists([
      [session("a", 100)],
      [session("b", 300), session("c", 200)],
    ]);
    expect(merged.map((s) => s.id)).toEqual(["b", "c", "a"]);
  });

  test("falls back to created time when updated is missing", () => {
    const merged = mergeSessionLists([[session("a", undefined, 50)], [session("b", undefined, 90)]]);
    expect(merged.map((s) => s.id)).toEqual(["b", "a"]);
  });

  test("applies start offset and limit on the merged result", () => {
    const merged = mergeSessionLists(
      [[session("a", 10), session("b", 40)], [session("c", 30), session("d", 20)]],
      { start: 1, limit: 2 },
    );
    // sorted: b(40), c(30), d(20), a(10) -> start 1, limit 2 => c, d
    expect(merged.map((s) => s.id)).toEqual(["c", "d"]);
  });

  test("dedups by id, keeping the newest occurrence", () => {
    const merged = mergeSessionLists([[session("a", 10)], [session("a", 99)]]);
    expect(merged.map((s) => s.id)).toEqual(["a"]);
    expect(merged[0].time?.updated).toBe(99);
  });
});

describe("overrideDirectoryQueryParam", () => {
  function directoryOf(search: string): string | null {
    return new URLSearchParams(search).get("directory");
  }

  test("replaces an existing directory query param with the subdir", () => {
    const out = overrideDirectoryQueryParam("?directory=/ws/root", "/ws/root/dir_abc");
    expect(directoryOf(out)).toBe("/ws/root/dir_abc");
  });

  test("adds the directory param when the request had none", () => {
    const out = overrideDirectoryQueryParam("", "/ws/root/dir_abc");
    expect(directoryOf(out)).toBe("/ws/root/dir_abc");
    expect(out.startsWith("?")).toBe(true);
  });

  test("preserves other query params", () => {
    const out = overrideDirectoryQueryParam("?directory=/ws/root&limit=5", "/ws/root/dir_abc");
    const params = new URLSearchParams(out);
    expect(params.get("directory")).toBe("/ws/root/dir_abc");
    expect(params.get("limit")).toBe("5");
  });

  test("encodes paths containing spaces (e.g. Application Support)", () => {
    const dir = "/Users/x/Library/Application Support/com.app/home/MobileWork/dir_abc";
    const out = overrideDirectoryQueryParam("?directory=/old", dir);
    expect(out).toContain("Application%20Support");
    expect(directoryOf(out)).toBe(dir);
  });

  test("returns a leading-? search string", () => {
    expect(overrideDirectoryQueryParam("?a=1", "/d")).toMatch(/^\?/);
  });
});

describe("isOpencodeEventStreamRequest", () => {
  test("GET /event is the event stream", () => {
    expect(isOpencodeEventStreamRequest("GET", "/event")).toBe(true);
  });

  test("tolerates trailing slash and query", () => {
    expect(isOpencodeEventStreamRequest("GET", "/event/")).toBe(true);
    expect(isOpencodeEventStreamRequest("GET", "/event?foo=1")).toBe(true);
  });

  test("non-GET or other paths are not the event stream", () => {
    expect(isOpencodeEventStreamRequest("POST", "/event")).toBe(false);
    expect(isOpencodeEventStreamRequest("GET", "/global/event")).toBe(false);
    expect(isOpencodeEventStreamRequest("GET", "/session")).toBe(false);
  });
});

describe("directoryWithinWorkspace", () => {
  const root = "/ws/root";

  test("the workspace root itself belongs", () => {
    expect(directoryWithinWorkspace("/ws/root", root, "/")).toBe(true);
    expect(directoryWithinWorkspace("/ws/root/", root, "/")).toBe(true);
  });

  test("a subdir of the workspace belongs", () => {
    expect(directoryWithinWorkspace("/ws/root/dir_abc", root, "/")).toBe(true);
  });

  test("a sibling that merely shares a prefix does NOT belong", () => {
    expect(directoryWithinWorkspace("/ws/root-other", root, "/")).toBe(false);
  });

  test("an unrelated directory does not belong", () => {
    expect(directoryWithinWorkspace("/other/ws/dir", root, "/")).toBe(false);
  });

  test("empty / missing directory does not belong", () => {
    expect(directoryWithinWorkspace("", root, "/")).toBe(false);
    expect(directoryWithinWorkspace(null, root, "/")).toBe(false);
    expect(directoryWithinWorkspace(undefined, root, "/")).toBe(false);
  });

  test("honors a custom separator (windows-style)", () => {
    expect(directoryWithinWorkspace("C:\\ws\\root\\dir", "C:\\ws\\root", "\\")).toBe(true);
    expect(directoryWithinWorkspace("C:\\ws\\root-other", "C:\\ws\\root", "\\")).toBe(false);
  });

  test("realpath 归一：符号链接指向工作区内 → 命中（裸字符串比较丢）", async () => {
    const base = await mkdtemp(join(tmpdir(), "ow-agg-within-"));
    try {
      const root = join(base, "root");
      await mkdir(join(root, "sub"), { recursive: true });
      const linkInto = join(base, "link-into");
      symlinkSync(join(root, "sub"), linkInto);

      // 无 realpath：符号链接路径与工作区根无字符串前缀关系，静默丢失配
      expect(directoryWithinWorkspace(linkInto, root, "/")).toBe(false);
      // realpath 归一后命中
      expect(directoryWithinWorkspace(linkInto, root, "/", { realpath: realpathBestEffort })).toBe(true);

      // 工作区根本身穿过符号链接（macOS /var→/private/var 场景）
      const rootLink = join(base, "root-link");
      symlinkSync(root, rootLink);
      expect(
        directoryWithinWorkspace(join(root, "sub"), rootLink, "/", { realpath: realpathBestEffort }),
      ).toBe(true);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("realpath 归一：符号链接指向工作区外 → 失配并告警（raw 路径）", async () => {
    const base = await mkdtemp(join(tmpdir(), "ow-agg-outside-"));
    try {
      const root = join(base, "root");
      const outside = join(base, "outside");
      await mkdir(root, { recursive: true });
      await mkdir(outside, { recursive: true });
      const linkOut = join(root, "link-out");
      symlinkSync(outside, linkOut);

      const missed: string[] = [];
      expect(directoryWithinWorkspace(linkOut, root, "/", {
        realpath: realpathBestEffort,
        onMismatch: (directory) => missed.push(directory),
      })).toBe(false);
      expect(missed).toEqual([linkOut]);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  test("大小写按平台语义归一，可显式覆盖", () => {
    expect(directoryWithinWorkspace("/WS/ROOT/DIR", "/ws/root", "/", { caseSensitive: false })).toBe(true);
    expect(directoryWithinWorkspace("/WS/ROOT/DIR", "/ws/root", "/", { caseSensitive: true })).toBe(false);
    // 缺省跟随平台：darwin（默认 APFS）/ win32 不敏感，其余敏感
    const expectInsensitive = process.platform === "darwin" || process.platform === "win32";
    expect(directoryWithinWorkspace("/WS/ROOT/DIR", "/ws/root", "/")).toBe(expectInsensitive);
  });

  test("失配触发 onMismatch，命中不触发（warn-and-proceed，不抛错）", () => {
    const missed: string[] = [];
    const onMismatch = (directory: string) => missed.push(directory);
    expect(directoryWithinWorkspace("/other/ws", "/ws/root", "/", { onMismatch })).toBe(false);
    expect(missed).toEqual(["/other/ws"]);
    expect(directoryWithinWorkspace("/ws/root/sub", "/ws/root", "/", { onMismatch })).toBe(true);
    expect(missed).toEqual(["/other/ws"]);
  });

  test("realpathBestEffort：解析失败回退原路径（不抛错）", () => {
    expect(realpathBestEffort("/definitely/not/exists-ow-agg")).toBe("/definitely/not/exists-ow-agg");
  });

  test("realpathBestEffort：不存在的尾部接回已解析祖先（根与子目录归一不对称会断裂）", async () => {
    const base = await mkdtemp(join(tmpdir(), "ow-agg-missing-"));
    try {
      const missing = join(base, "deleted-subdir");
      expect(realpathBestEffort(missing)).toBe(join(realpathSync(base), "deleted-subdir"));
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe("splitSseFrames", () => {
  test("splits complete frames and keeps the trailing partial as rest", () => {
    const { frames, rest } = splitSseFrames("a\n\nb\n\nc");
    expect(frames).toEqual(["a", "b"]);
    expect(rest).toBe("c");
  });

  test("a buffer ending in a separator yields an empty rest", () => {
    const { frames, rest } = splitSseFrames("a\n\n");
    expect(frames).toEqual(["a"]);
    expect(rest).toBe("");
  });

  test("tolerates CRLF separators", () => {
    const { frames, rest } = splitSseFrames("a\r\n\r\nb");
    expect(frames).toEqual(["a"]);
    expect(rest).toBe("b");
  });

  test("an incomplete buffer is all rest", () => {
    const { frames, rest } = splitSseFrames("event: message\ndata: {");
    expect(frames).toEqual([]);
    expect(rest).toBe("event: message\ndata: {");
  });
});

describe("transformGlobalEventFrame", () => {
  test("账号级模型和技能通知到达所有工作区，不放行无目录的会话事件", () => {
    for (const type of ["provider.changed", "skill.updated"]) {
      const payload = { type, properties: {} };
      const frame = `data: ${JSON.stringify({ directory: "global", payload })}`;
      expect(transformGlobalEventFrame(frame, "/ws/root", "/", { ownerFilter: () => false }))
        .toBe(`data: ${JSON.stringify(payload)}`);
    }
    const frame = `data: ${JSON.stringify({ directory: "global", payload: { type: "message.updated" } })}`;
    expect(transformGlobalEventFrame(frame, "/ws/root", "/")).toBeNull();
  });
  const root = "/ws/root";

  function globalFrame(directory: string, payload: unknown): string {
    return `event: message\ndata: ${JSON.stringify({ directory, payload })}`;
  }

  test("unwraps payload for an in-workspace directory and preserves the event name", () => {
    const out = transformGlobalEventFrame(
      globalFrame("/ws/root/dir_abc", { type: "message.updated", properties: { foo: 1 } }),
      root,
      "/",
    );
    expect(out).not.toBeNull();
    const lines = out!.split("\n");
    expect(lines).toContain("event: message");
    const dataLine = lines.find((l) => l.startsWith("data:"))!;
    expect(JSON.parse(dataLine.slice(5).trim())).toEqual({
      type: "message.updated",
      properties: { foo: 1 },
    });
  });

  test("drops events for directories outside the workspace", () => {
    const out = transformGlobalEventFrame(
      globalFrame("/other/ws/dir", { type: "message.updated", properties: {} }),
      root,
      "/",
    );
    expect(out).toBeNull();
  });

  test("passes through heartbeat / comment frames unchanged", () => {
    expect(transformGlobalEventFrame(": keep-alive", root, "/")).toBe(": keep-alive");
  });

  test("passes through non-GlobalEvent data unchanged (defensive)", () => {
    const frame = `event: message\ndata: ${JSON.stringify({ type: "server.connected", properties: {} })}`;
    expect(transformGlobalEventFrame(frame, root, "/")).toBe(frame);
  });

  test("passes through unparseable data unchanged", () => {
    const frame = "event: message\ndata: {not json";
    expect(transformGlobalEventFrame(frame, root, "/")).toBe(frame);
  });

  test("ownerFilter：子树内但归属嵌套子工作区的帧被丢弃并告警一次", () => {
    const nested: string[] = [];
    const ownerFilter = (directory: string) => !directory.startsWith("/ws/root/child-ws");
    const options = { ownerFilter, onOwnedElsewhere: (d: string) => nested.push(d) };
    expect(
      transformGlobalEventFrame(globalFrame("/ws/root/child-ws/ses", { type: "x", properties: {} }), root, "/", options),
    ).toBeNull();
    expect(
      transformGlobalEventFrame(globalFrame("/ws/root/own-ses", { type: "x", properties: {} }), root, "/", options),
    ).not.toBeNull();
    expect(nested).toEqual(["/ws/root/child-ws/ses"]);
  });
});

describe("createGlobalEventSseTransform", () => {
  const root = "/ws/root";

  async function run(chunks: string[]): Promise<string> {
    const stream = new ReadableStream<string>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }).pipeThrough(createGlobalEventSseTransform(root, "/"));

    let out = "";
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out += value;
    }
    return out;
  }

  function global(directory: string, payload: unknown): string {
    return `event: message\ndata: ${JSON.stringify({ directory, payload })}\n\n`;
  }

  test("filters out-of-workspace events and unwraps in-workspace ones", async () => {
    const out = await run([
      global("/ws/root/dir_a", { type: "message.updated", properties: { n: 1 } }),
      global("/other/ws", { type: "message.updated", properties: { n: 2 } }),
      global("/ws/root", { type: "session.idle", properties: { sessionID: "s1" } }),
    ]);
    const frames = out.split("\n\n").filter((f) => f.trim());
    expect(frames.length).toBe(2);
    const payloads = frames.map((f) => {
      const dataLine = f.split("\n").find((l) => l.startsWith("data:"))!;
      return JSON.parse(dataLine.slice(5).trim());
    });
    expect(payloads).toEqual([
      { type: "message.updated", properties: { n: 1 } },
      { type: "session.idle", properties: { sessionID: "s1" } },
    ]);
  });

  test("reassembles a frame split across chunk boundaries", async () => {
    const frame = global("/ws/root/dir_a", { type: "message.part.delta", properties: { delta: "hi" } });
    const mid = Math.floor(frame.length / 2);
    const out = await run([frame.slice(0, mid), frame.slice(mid)]);
    const dataLine = out.split("\n").find((l) => l.startsWith("data:"))!;
    expect(JSON.parse(dataLine.slice(5).trim())).toEqual({
      type: "message.part.delta",
      properties: { delta: "hi" },
    });
  });

  test("flushes a final frame that arrives without a trailing blank line", async () => {
    const out = await run([
      `event: message\ndata: ${JSON.stringify({
        directory: "/ws/root",
        payload: { type: "session.idle", properties: {} },
      })}`,
    ]);
    expect(out).toContain('"type":"session.idle"');
  });

  test("保留下来的帧会通知 onKept，流外的帧不会", async () => {
    const kept: Array<{ directory: string; type: unknown }> = [];
    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue(global("/ws/root/dir_a", { type: "session.idle", properties: { sessionID: "s1" } }));
        controller.enqueue(global("/other/ws", { type: "session.idle", properties: { sessionID: "s2" } }));
        controller.close();
      },
    }).pipeThrough(createGlobalEventSseTransform(root, "/", {
      onKept: (directory, payload) => {
        const type = payload && typeof payload === "object" ? Reflect.get(payload, "type") : undefined;
        kept.push({ directory, type });
      },
    }));
    const reader = stream.getReader();
    for (;;) {
      const { done } = await reader.read();
      if (done) break;
    }
    expect(kept).toEqual([{ directory: "/ws/root/dir_a", type: "session.idle" }]);
  });

  test("失配告警按目录去重（同一外部目录每条流只 warn 一次）", async () => {
    const missed: string[] = [];
    const stream = new ReadableStream<string>({
      start(controller) {
        controller.enqueue(global("/other/ws", { type: "message.updated", properties: { n: 1 } }));
        controller.enqueue(global("/other/ws", { type: "message.updated", properties: { n: 2 } }));
        controller.enqueue(global("/third/ws", { type: "message.updated", properties: { n: 3 } }));
        controller.enqueue(global("/ws/root/dir_a", { type: "session.idle", properties: {} }));
        controller.close();
      },
    }).pipeThrough(createGlobalEventSseTransform(root, "/", {
      onMismatch: (directory) => missed.push(directory),
    }));

    let out = "";
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      out += value;
    }
    expect(missed).toEqual(["/other/ws", "/third/ws"]);
    expect(out).toContain('"type":"session.idle"');
  });
});

describe("hasDirectoryQueryParam（缺席才注入的前置判定，F3）", () => {
  test("已带 directory= → true（渲染层已定向，不得覆写）", () => {
    expect(hasDirectoryQueryParam("?directory=/ws/root/dir_abc")).toBe(true);
    expect(hasDirectoryQueryParam("?limit=5&directory=%2Fws%2Froot")).toBe(true);
  });

  test("未带 directory= → false（缺席才注入）", () => {
    expect(hasDirectoryQueryParam("")).toBe(false);
    expect(hasDirectoryQueryParam("?limit=5")).toBe(false);
    // 相似前缀不误判
    expect(hasDirectoryQueryParam("?directoryx=/ws")).toBe(false);
  });
});
