import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";

import { OpenWorkResultFile } from "./mobilework-result-file.js";
import { registerResultFiles } from "./result-file-register.js";
import { SessionSubdirStore } from "../session-subdir-map.js";

/**
 * 回归：`result_file` 工具暴露的参数名必须是 `output_paths`，与渲染端契约一致
 * （卡片渲染 ResultFileTool / 隐式刮取 deriveOpenTargets 全部读
 * `output_paths`）。历史上曾用 `paths`，导致模型传参与前端读取字段错位，交付物
 * 卡片拿不到路径 → 预览按钮不显示、右侧工作台灰屏。
 */
describe("OpenWorkResultFile tool", () => {
  let worktree = "";

  beforeEach(async () => {
    worktree = await mkdtemp(join(tmpdir(), "mw-result-file-"));
  });

  afterEach(async () => {
    if (worktree) await rm(worktree, { recursive: true, force: true });
  });

  async function tool() {
    const plugin = await OpenWorkResultFile();
    return plugin.tool.result_file;
  }

  it("idle 只完成交付登记，不在 worker 内独立收起绑定目录", async () => {
    const store = new SessionSubdirStore(worktree);
    const name = store.allocateTimestampDir();
    store.bind("ses_source", name);
    const directory = join(worktree, name);
    const plugin = await OpenWorkResultFile({ directory, worktree: directory, deliveryMode: "source" });
    await plugin.event({ event: { type: "session.idle", properties: { sessionID: "ses_source" } } });
    expect(existsSync(directory)).toBe(true);
    expect(store.resolveDir("ses_source")).toBe(name);
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
  });

  it("暴露的参数名是 output_paths（渲染端契约），不是 paths", async () => {
    const keys = Object.keys((await tool()).args);
    expect(keys).toContain("output_paths");
    expect(keys).not.toContain("paths");
  });

  it("把 output_paths 里的文件复制进工作区 outbox 并返回相对交付路径", async () => {
    await writeFile(join(worktree, "报告.xlsx"), "data");
    const raw = await (await tool()).execute(
      { output_paths: ["报告.xlsx"], label: "最终交付文件" },
      { worktree, sessionID: "ses_abc" },
    );
    const result = JSON.parse(raw);

    expect(result.ok).toBe(true);
    expect(result.deliveryMode).toBe("outbox");
    expect(result.delivered).toEqual(["ses_abc/报告.xlsx"]);
    expect(result.outputPaths).toEqual(["报告.xlsx"]);
    expect(result.skipped).toBeUndefined();

    const outbox = join(worktree, ".mobilework", "outbox", "ses_abc");
    expect(await readdir(outbox)).toEqual(["报告.xlsx"]);
  });

  it("source 模式只登记工作空间内源文件，不创建 outbox 副本", async () => {
    await writeFile(join(worktree, "源文件.xlsx"), "data");
    const plugin = await OpenWorkResultFile({ deliveryMode: "source" });
    const raw = await plugin.tool.result_file.execute(
      { output_paths: ["源文件.xlsx"] },
      { directory: worktree, worktree, sessionID: "ses_source" },
    );
    const result = JSON.parse(raw);

    expect(result).toMatchObject({
      ok: true,
      deliveryMode: "source",
      delivered: ["源文件.xlsx"],
      outputPaths: ["源文件.xlsx"],
    });
    await expect(readdir(join(worktree, ".mobilework"))).rejects.toThrow();
  });

  it("source 模式只登记工作空间外绝对源文件，不创建 outbox 副本", async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), "mw-result-file-source-outside-"));
    try {
      const outsideFile = join(outsideDir, "外部源文件.pptx");
      await writeFile(outsideFile, "data");
      const plugin = await OpenWorkResultFile({ deliveryMode: "source" });
      const raw = await plugin.tool.result_file.execute(
        { output_paths: [outsideFile] },
        { directory: worktree, worktree, sessionID: "ses_source_outside" },
      );
      const result = JSON.parse(raw);

      expect(result).toMatchObject({
        ok: true,
        deliveryMode: "source",
        delivered: [outsideFile],
        outputPaths: [outsideFile],
      });
      await expect(readdir(join(worktree, ".mobilework"))).rejects.toThrow();
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("拒绝越界的相对路径（../ 穿越），记入 skipped 而非抛出", async () => {
    const raw = await (await tool()).execute(
      { output_paths: ["../escape.txt"] },
      { worktree, sessionID: "ses_abc" },
    );
    const result = JSON.parse(raw);

    expect(result.ok).toBe(false);
    expect(result.delivered).toEqual([]);
    expect(result.skipped).toHaveLength(1);
  });

  it("允许工作区外的绝对路径作为来源，复制进 outbox", async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), "mw-result-file-outside-"));
    try {
      const outsideFile = join(outsideDir, "桌面产出.pptx");
      await writeFile(outsideFile, "data");
      const raw = await (await tool()).execute(
        { output_paths: [outsideFile] },
        { worktree, sessionID: "ses_abc" },
      );
      const result = JSON.parse(raw);

      expect(result.ok).toBe(true);
      expect(result.delivered).toEqual(["ses_abc/桌面产出.pptx"]);
      expect(result.outputPaths).toEqual([outsideFile]);
      expect(result.skipped).toBeUndefined();

      const outbox = join(worktree, ".mobilework", "outbox", "ses_abc");
      expect(await readdir(outbox)).toEqual(["桌面产出.pptx"]);
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("工作区外绝对路径指向不存在的文件时记入 skipped", async () => {
    const missing = join(tmpdir(), "mw-result-file-not-exist-xyz.pptx");
    const raw = await (await tool()).execute(
      { output_paths: [missing] },
      { worktree, sessionID: "ses_abc" },
    );
    const result = JSON.parse(raw);

    expect(result.ok).toBe(false);
    expect(result.delivered).toEqual([]);
    expect(result.skipped).toHaveLength(1);
  });

  it("worktree 是文件系统根（非 git 目录的 global project）时回退到 directory", async () => {
    // 回归：opencode 对不在 git 仓库内的会话目录上报 worktree: "/"，若直接当作
    // 工作区根会把 outbox 解析成 /.mobilework/outbox，mkdir 抛 EROFS（macOS）。
    await writeFile(join(worktree, "汇总报告.pptx"), "data");
    const raw = await (await tool()).execute(
      { output_paths: ["汇总报告.pptx"], label: "最终交付文件" },
      { worktree: "/", directory: worktree, sessionID: "ses_root" },
    );
    const result = JSON.parse(raw);

    expect(result.ok).toBe(true);
    expect(result.delivered).toEqual(["ses_root/汇总报告.pptx"]);

    const outbox = join(worktree, ".mobilework", "outbox", "ses_root");
    expect(await readdir(outbox)).toEqual(["汇总报告.pptx"]);
  });

  it("directory（会话 CWD）优先于 git 派生的 worktree", async () => {
    // 系统性约定：outbox 根 = 会话 CWD（与 inbox、/files/raw 的会话子目录约定
    // 同源）。worktree 是 git 派生的——工作区嵌套在仓库里时是仓库根，写入那里
    // server 侧 listing（读 workspace 根/会话子目录）永远看不到。
    const gitRoot = await mkdtemp(join(tmpdir(), "mw-result-file-gitroot-"));
    try {
      await writeFile(join(worktree, "交付.docx"), "data");
      const raw = await (await tool()).execute(
        { output_paths: ["交付.docx"] },
        { worktree: gitRoot, directory: worktree, sessionID: "ses_pref" },
      );
      const result = JSON.parse(raw);

      expect(result.ok).toBe(true);
      expect(await readdir(join(worktree, ".mobilework", "outbox", "ses_pref"))).toEqual(["交付.docx"]);
      // git 根下不得出现 outbox。
      await expect(readdir(join(gitRoot, ".mobilework"))).rejects.toThrow();
    } finally {
      await rm(gitRoot, { recursive: true, force: true });
    }
  });

  it("执行边界兼容历史单文件 path 字段，但公开 schema 仍只使用 output_paths", async () => {
    await writeFile(join(worktree, "历史报告.pdf"), "data");
    const resultTool = await tool();

    expect(Object.keys(resultTool.args)).toEqual(["output_paths", "label", "title"]);

    const raw = await resultTool.execute(
      { path: "历史报告.pdf", label: "本轮交付文件" },
      { worktree, sessionID: "ses_legacy" },
    );
    const result = JSON.parse(raw);

    expect(result.ok).toBe(true);
    expect(result.outputPaths).toEqual(["历史报告.pdf"]);
    expect(result.delivered).toEqual(["ses_legacy/历史报告.pdf"]);
  });

  it("CWD 内含任务产物时间目录时，outbox 复制进时间目录，source 解析基准仍是 CWD", async () => {
    const tsDir = "2026-08-31-18-05-33";
    await mkdir(join(worktree, tsDir), { recursive: true });
    // 模型遵守引导：交付物写进时间目录（相对 CWD 带 ts 前缀）。
    await writeFile(join(worktree, tsDir, "交付报告.pptx"), "data");
    // 模型没遵守引导：写在 CWD 根。source 路径解析基准仍为 CWD，须照样能登记。
    await writeFile(join(worktree, "根目录文件.md"), "data");

    const plugin = await OpenWorkResultFile({ directory: worktree, worktree, deliveryMode: "outbox" });
    const raw = await plugin.tool.result_file.execute(
      { output_paths: [`${tsDir}/交付报告.pptx`, "根目录文件.md"] },
      { directory: worktree, worktree, sessionID: "ses_ts" },
    );
    const result = JSON.parse(raw);

    expect(result.ok).toBe(true);
    // 复制目标 = <CWD>/<ts>/.mobilework/outbox/<sid>/；交付物集中在时间目录。
    // readdir 返回序依赖文件系统（非字典序），排序后比较。
    expect((await readdir(join(worktree, tsDir, ".mobilework", "outbox", "ses_ts"))).sort()).toEqual([
      "交付报告.pptx",
      "根目录文件.md",
    ]);
    // CWD 根不得再出现 outbox。
    await expect(readdir(join(worktree, ".mobilework"))).rejects.toThrow();
  });

  it("source 模式：CWD 含时间目录时工具描述引导写入该目录；共享根形态（CWD 即时间目录）不引导", async () => {
    const tsDir = "2026-08-31-18-05-33";
    await mkdir(join(worktree, tsDir));

    const plugin = await OpenWorkResultFile({ directory: worktree, worktree, deliveryMode: "source" });
    expect(plugin.tool.result_file.description).toContain(tsDir);

    // 共享根 local 工作区：CWD 自身就是时间目录，无嵌套子目录 → 不追加引导语。
    const shared = await mkdtemp(join(tmpdir(), "mw-result-file-shared-"));
    try {
      const sharedSessionDir = join(shared, tsDir);
      await mkdir(sharedSessionDir);
      const pluginShared = await OpenWorkResultFile({
        directory: sharedSessionDir,
        worktree: sharedSessionDir,
        deliveryMode: "source",
      });
      expect(pluginShared.tool.result_file.description).not.toContain("产物目录");
    } finally {
      await rm(shared, { recursive: true, force: true });
    }
  });

  it("sessionId 缺失时不抛 TypeError,交付到 outbox 根目录", async () => {
    // 回归:opencode v1.16.2 下部分 hook 触发时 input.sessionId 为 undefined,
    // 旧代码 `input.sessionId.replace` 直接抛 "undefined is not an object" 导致
    // 插件加载失败。缺失时行为与 `sessionId: ""` 一致(outbox 根目录,无前缀)。
    await writeFile(join(worktree, "无会话报告.md"), "data");
    const registration = await registerResultFiles({
      worktree,
      outputPaths: ["无会话报告.md"],
    });

    expect(registration.ok).toBe(true);
    expect(registration.delivered).toEqual(["无会话报告.md"]);
    expect(await readdir(join(worktree, ".mobilework", "outbox"))).toEqual(["无会话报告.md"]);

    const raw = await (await tool()).execute(
      { output_paths: ["无会话报告.md"] },
      { worktree },
    );
    const result = JSON.parse(raw);
    expect(result.ok).toBe(true);
    expect(result.delivered).toEqual(["无会话报告.md"]);
  });

  it("chat.message 缺少 sessionID 时静默跳过,不污染后续正常轮次", async () => {
    const updates: unknown[] = [];
    const messages = [
      { info: { id: "u1", role: "user" }, parts: [] },
      {
        info: { id: "a1", role: "assistant" },
        parts: [{ type: "text", text: "已完成。" }],
      },
    ];
    const fakeClient = {
      session: {
        messages: async () => ({ data: messages }),
      },
      part: {
        update: async (input: unknown) => {
          updates.push(input);
          return { data: true };
        },
      },
    };
    const plugin = await OpenWorkResultFile(
      {
        serverUrl: new URL("http://127.0.0.1:4096"),
        directory: worktree,
        worktree,
      },
      {
        createClient: () => fakeClient,
        warn: () => undefined,
      },
    );
    if (!plugin["chat.message"] || !plugin.event) return;

    // 缺 sessionID 的 hook 触发:不得抛错,也不得在 rounds 里留下 undefined 键。
    await plugin["chat.message"]({}, { message: { id: "u0", role: "user" } });

    await plugin["chat.message"](
      { sessionID: "s1" },
      { message: { id: "u1", role: "user" } },
    );
    await writeFile(join(worktree, "正常轮次.docx"), "content");
    await plugin.event({
      event: { type: "session.idle", properties: { sessionID: "s1" } },
    });

    expect(updates).toHaveLength(1);
    const update = updates[0];
    expect(update && typeof update === "object" ? Reflect.get(update, "sessionID") : undefined).toBe("s1");
  });

  it("chat.message 捕获快照，session.idle 持久化一次规范汇总 part", async () => {
    const updates: unknown[] = [];
    const messages = [
      { info: { id: "u1", role: "user" }, parts: [] },
      {
        info: { id: "a1", role: "assistant" },
        parts: [{ type: "text", text: "已完成。" }],
      },
    ];
    const fakeClient = {
      session: {
        messages: async () => ({ data: messages }),
      },
      part: {
        update: async (input: unknown) => {
          updates.push(input);
          return { data: true };
        },
      },
    };
    const plugin = await OpenWorkResultFile(
      {
        serverUrl: new URL("http://127.0.0.1:4096"),
        directory: worktree,
        worktree,
      },
      {
        createClient: () => fakeClient,
        warn: () => undefined,
      },
    );

    expect(typeof plugin["chat.message"]).toBe("function");
    expect(typeof plugin.event).toBe("function");
    if (!plugin["chat.message"] || !plugin.event) return;

    await plugin["chat.message"](
      { sessionID: "s1" },
      { message: { id: "u1", role: "user" } },
    );
    await writeFile(join(worktree, "自动汇总.docx"), "content");
    await plugin.event({
      event: { type: "session.idle", properties: { sessionID: "s1" } },
    });
    await plugin.event({
      event: { type: "session.idle", properties: { sessionID: "s1" } },
    });

    expect(updates).toHaveLength(1);
    const update = updates[0];
    const part = update && typeof update === "object" ? Reflect.get(update, "part") : undefined;
    const state = part && typeof part === "object" ? Reflect.get(part, "state") : undefined;
    const input = state && typeof state === "object" ? Reflect.get(state, "input") : undefined;
    expect(input).toEqual({
      output_paths: ["自动汇总.docx"],
      label: "本轮交付文件",
    });
  });

  it("source 模式在 idle 时自动登记工作区外成功 write 的源文件", async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), "mw-result-finalizer-source-outside-"));
    try {
      const outsideFile = join(outsideDir, "桌面页面.html");
      const updates: unknown[] = [];
      const messages = [
        { info: { id: "u1", role: "user" }, parts: [] },
        {
          info: { id: "a1", role: "assistant" },
          parts: [{
            type: "tool",
            tool: "write",
            state: {
              status: "completed",
              input: { filePath: outsideFile, content: "<html></html>" },
              output: "Wrote file successfully.",
              time: { start: 1, end: 2 },
            },
          }],
        },
      ];
      const plugin = await OpenWorkResultFile(
        {
          serverUrl: new URL("http://127.0.0.1:4096"),
          directory: worktree,
          worktree,
          deliveryMode: "source",
        },
        {
          createClient: () => ({
            session: { messages: async () => ({ data: messages }) },
            part: {
              update: async (input: unknown) => {
                updates.push(input);
                return { data: true };
              },
            },
          }),
          warn: () => undefined,
        },
      );
      if (!plugin["chat.message"] || !plugin.event) return;

      await plugin["chat.message"](
        { sessionID: "s1" },
        { message: { id: "u1", role: "user" } },
      );
      await writeFile(outsideFile, "<html></html>");
      await plugin.event({
        event: { type: "session.idle", properties: { sessionID: "s1" } },
      });

      expect(updates).toHaveLength(1);
      const update = updates[0];
      const part = update && typeof update === "object" ? Reflect.get(update, "part") : undefined;
      const state = part && typeof part === "object" ? Reflect.get(part, "state") : undefined;
      const output = state && typeof state === "object" ? Reflect.get(state, "output") : undefined;
      expect(state && typeof state === "object" ? Reflect.get(state, "input") : undefined).toEqual({
        output_paths: [outsideFile],
        label: "本轮交付文件",
      });
      expect(typeof output === "string" ? JSON.parse(output) : null).toMatchObject({
        ok: true,
        deliveryMode: "source",
        delivered: [outsideFile],
        outputPaths: [outsideFile],
      });
      await expect(readdir(join(worktree, ".mobilework"))).rejects.toThrow();
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });

  it("outbox 模式在 idle 时把工作区外成功 edit 的文件复制到会话 outbox", async () => {
    const outsideDir = await mkdtemp(join(tmpdir(), "mw-result-finalizer-outbox-outside-"));
    try {
      const outsideFile = join(outsideDir, "远程页面.htm");
      const updates: unknown[] = [];
      const messages = [
        { info: { id: "u1", role: "user" }, parts: [] },
        {
          info: { id: "a1", role: "assistant" },
          parts: [{
            type: "tool",
            tool: "edit_file",
            state: {
              status: "completed",
              input: { filePath: outsideFile, oldString: "old", newString: "new" },
              output: "Edit applied successfully.",
              time: { start: 1, end: 2 },
            },
          }],
        },
      ];
      const plugin = await OpenWorkResultFile(
        {
          serverUrl: new URL("http://127.0.0.1:4096"),
          directory: worktree,
          worktree,
          deliveryMode: "outbox",
        },
        {
          createClient: () => ({
            session: { messages: async () => ({ data: messages }) },
            part: {
              update: async (input: unknown) => {
                updates.push(input);
                return { data: true };
              },
            },
          }),
          warn: () => undefined,
        },
      );
      if (!plugin["chat.message"] || !plugin.event) return;

      await plugin["chat.message"](
        { sessionID: "s1" },
        { message: { id: "u1", role: "user" } },
      );
      await writeFile(outsideFile, "new");
      await plugin.event({
        event: { type: "session.idle", properties: { sessionID: "s1" } },
      });

      expect(updates).toHaveLength(1);
      expect(await readdir(join(worktree, ".mobilework", "outbox", "s1"))).toEqual([
        "远程页面.htm",
      ]);
      const update = updates[0];
      const part = update && typeof update === "object" ? Reflect.get(update, "part") : undefined;
      const state = part && typeof part === "object" ? Reflect.get(part, "state") : undefined;
      const output = state && typeof state === "object" ? Reflect.get(state, "output") : undefined;
      expect(typeof output === "string" ? JSON.parse(output) : null).toMatchObject({
        ok: true,
        deliveryMode: "outbox",
        delivered: ["s1/远程页面.htm"],
        outputPaths: [outsideFile],
      });
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }
  });
});
