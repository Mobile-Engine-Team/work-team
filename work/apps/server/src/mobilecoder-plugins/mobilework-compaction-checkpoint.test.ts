import { describe, expect, test } from "bun:test";

import OpenWorkCompactionCheckpoint from "./mobilework-compaction-checkpoint.js";
import { renderTodoContext } from "./compaction-checkpoint-core.js";

type Todo = { content?: string; status?: string };
type TodoParams = { sessionID: string; directory?: string };
type ReadOptions = { signal?: AbortSignal };

function clientWith(todos: Todo[], calls: string[] = [], seenOptions: ReadOptions[] = []) {
  return {
    session: {
      todo: async (params: TodoParams, options?: ReadOptions) => {
        // 钉住 SDK v2 扁平参数：旧式 `{ path: { id } }` 会被引擎忽略并打 400（本目录 2026-11-04 修复）。
        expect(params).not.toHaveProperty("path");
        expect(params).not.toHaveProperty("query");
        expect(typeof params.sessionID).toBe("string");
        calls.push(params.sessionID);
        seenOptions.push(options ?? {});
        return { data: todos };
      },
    },
  };
}

async function compactingHook(client?: Parameters<typeof OpenWorkCompactionCheckpoint>[0]) {
  const plugin = await OpenWorkCompactionCheckpoint(client);
  return plugin["experimental.session.compacting"];
}

const TODOS: Todo[] = [
  { content: "输出完整 outline.json（10 内容页）", status: "completed" },
  { content: "validate_outline + validate_layout", status: "in_progress" },
  { content: "scaffold_all_pages 生成 SVG 页面", status: "pending" },
];

describe("renderTodoContext", () => {
  test("按 [状态] 内容 渲染每一项", () => {
    const rendered = renderTodoContext(TODOS) as string;
    expect(rendered).toContain("- [completed] 输出完整 outline.json（10 内容页）");
    expect(rendered).toContain("- [in_progress] validate_outline + validate_layout");
    expect(rendered).toContain("- [pending] scaffold_all_pages 生成 SVG 页面");
    expect(rendered).toContain("逐条保留其内容与状态");
  });

  test("空清单 / 全空白内容 → undefined（不往上下文塞空段）", () => {
    expect(renderTodoContext([])).toBeUndefined();
    expect(renderTodoContext([{ content: "   " }, { content: undefined }])).toBeUndefined();
  });

  test("缺 status 时不产出 undefined 字面量", () => {
    expect(renderTodoContext([{ content: "写方案" }])).toContain("- [unknown] 写方案");
  });
});

describe("OpenWorkCompactionCheckpoint plugin", () => {
  test("总是追加内容契约：Done 只增不删 + 四类逐字保留", async () => {
    const output = { context: [] as string[] };
    await (await compactingHook())({ sessionID: "ses_1" }, output);
    const text = output.context.join("\n");
    expect(text).toContain("只增不删");
    expect(text).toContain("已经尝试过并且失败的方案");
    expect(text).toContain("绝对路径");
    expect(text).toContain("已加载技能的名称");
  });

  test("有 client 时把权威清单一并放进压缩上下文", async () => {
    const calls: string[] = [];
    const seenOptions: ReadOptions[] = [];
    const output = { context: [] as string[] };
    await (await compactingHook({ client: clientWith(TODOS, calls, seenOptions) }))({ sessionID: "ses_2" }, output);
    expect(calls).toEqual(["ses_2"]);
    // 超时 signal 必须走 SDK v2 的第二个 options 参数，不能塞进第一个参数。
    expect(seenOptions[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(output.context.length).toBe(2);
    expect(output.context[1]).toContain("- [in_progress] validate_outline + validate_layout");
  });

  test("清单为空时只推契约，不推空清单段", async () => {
    const output = { context: [] as string[] };
    await (await compactingHook({ client: clientWith([]) }))({ sessionID: "ses_3" }, output);
    expect(output.context.length).toBe(1);
  });

  test("todo API 抛错时 fail-open：契约仍在，不抛出", async () => {
    const failing = {
      session: {
        todo: async () => {
          throw new Error("engine unreachable");
        },
      },
    };
    const output = { context: [] as string[] };
    const hook = await compactingHook({ client: failing });
    await expect(hook({ sessionID: "ses_4" }, output)).resolves.toBeUndefined();
    expect(output.context.length).toBe(1);
    expect(output.context[0]).toContain("只增不删");
  });

  test("无 client 时不抛错、不调 API", async () => {
    const output = { context: [] as string[] };
    await (await compactingHook())({ sessionID: "ses_5" }, output);
    expect(output.context.length).toBe(1);
  });

  test("不覆盖已有 context（与 language 插件共用同一数组）", async () => {
    const output = { context: ["语言要求：摘要正文使用简体中文"] };
    await (await compactingHook({ client: clientWith(TODOS) }))({ sessionID: "ses_6" }, output);
    expect(output.context[0]).toContain("语言要求");
    expect(output.context.length).toBe(3);
  });

  test("不接管 prompt（保留引擎模板）", async () => {
    const output: { context: string[]; prompt?: string } = { context: [] };
    await (await compactingHook({ client: clientWith(TODOS) }))({ sessionID: "ses_7" }, output);
    expect(output.prompt).toBeUndefined();
  });
});
