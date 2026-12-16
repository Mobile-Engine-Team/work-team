import { describe, expect, test } from "bun:test";

import OpenWorkCompactionPruner from "./mobilework-compaction-pruner.js";
import {
  prunableBoundary,
  pruneToolOutput,
  pruneWindow,
} from "./compaction-pruner-core.js";

const THRESHOLD = 8192;
const HEAD = 4096;
const TAIL = 1024;
const KEEP_RECENT = 8;

type ToolPartState = { status?: string; output?: string };
type MessagePart = { type: string; tool?: string; state?: ToolPartState; text?: string };
type WindowMessage = { info: { role: string }; parts?: MessagePart[] };

function toolPart(tool: string, output: string, status = "completed"): MessagePart {
  return { type: "tool", tool, state: { status, output } };
}

function assistant(...parts: MessagePart[]): WindowMessage {
  return { info: { role: "assistant" }, parts };
}

/** 造一个长度确定、内容可定位的工具输出：前 HEAD 个 A、中间 B、末 TAIL 个 C。 */
function longOutput(length = THRESHOLD + 5000): string {
  const middleLength = length - HEAD - TAIL;
  return "A".repeat(HEAD) + "B".repeat(middleLength) + "C".repeat(TAIL);
}

/** 填满到指定条数，使目标索引落在可剪区间内。 */
function windowOf(count: number, factory: (index: number) => WindowMessage): WindowMessage[] {
  return Array.from({ length: count }, (_unused, index) => factory(index));
}

async function messagesHook() {
  const plugin = await OpenWorkCompactionPruner();
  return plugin["experimental.chat.messages.transform"];
}

describe("pruneToolOutput", () => {
  test("超阈值时按 DSH 格式保留头 4096 + 尾 1024", () => {
    const pruned = pruneToolOutput(longOutput());
    expect(pruned).toBeDefined();
    const text = pruned as string;
    expect(text.startsWith("A".repeat(HEAD))).toBe(true);
    expect(text.endsWith("C".repeat(TAIL))).toBe(true);
    expect(text).toContain("工具结果中段已省略");
    expect(text).not.toContain("B".repeat(100));
    // 剪完必须显著短于原文，且落回阈值之下（保证幂等，见下一个用例）。
    expect(text.length).toBeLessThan(THRESHOLD);
  });

  test("恰好等于阈值 / 低于阈值时不动", () => {
    expect(pruneToolOutput("x".repeat(THRESHOLD))).toBeUndefined();
    expect(pruneToolOutput("x".repeat(THRESHOLD - 1))).toBeUndefined();
    expect(pruneToolOutput("")).toBeUndefined();
  });

  test("剪枝是幂等的：对已剪结果再剪不再变化", () => {
    const once = pruneToolOutput(longOutput()) as string;
    expect(pruneToolOutput(once)).toBeUndefined();
  });

  test("原文共多少字符写进省略标记", () => {
    const source = longOutput(THRESHOLD + 1234);
    expect(pruneToolOutput(source)).toContain(`原文共 ${source.length} 字符`);
  });

  test("不把 emoji 的代理对劈开", () => {
    // 头部切点正好落在一个 emoji 中间：头 4096 个字符处放 emoji。
    const source = "a".repeat(HEAD - 1) + "🙂" + "b".repeat(THRESHOLD) + "c".repeat(TAIL);
    const pruned = pruneToolOutput(source) as string;
    expect(pruned).toBeDefined();
    // 结果里不得出现孤立代理码元（形如 \uD800-\uDFFF 单独出现）。
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(pruned)).toBe(
      false,
    );
  });
});

describe("prunableBoundary", () => {
  test("消息数不足时无可剪区间", () => {
    expect(prunableBoundary(0)).toBe(0);
    expect(prunableBoundary(KEEP_RECENT)).toBe(0);
    expect(prunableBoundary(KEEP_RECENT + 1)).toBe(0);
  });

  test("边界按步长跳变而非逐条滑动（保住 provider 端前缀缓存）", () => {
    // 16..23 条都停在 8：中间这 8 步里前缀完全不变。
    for (let count = 2 * KEEP_RECENT; count < 3 * KEEP_RECENT; count += 1) {
      expect(prunableBoundary(count)).toBe(KEEP_RECENT);
    }
    expect(prunableBoundary(3 * KEEP_RECENT)).toBe(2 * KEEP_RECENT);
  });

  test("边界单调不退（已剪过的消息不会又变回未剪）", () => {
    let previous = 0;
    for (let count = 0; count < 200; count += 1) {
      const boundary = prunableBoundary(count);
      expect(boundary).toBeGreaterThanOrEqual(previous);
      previous = boundary;
    }
  });
});

describe("pruneWindow", () => {
  test("剪掉可剪区间里的超长工具结果", () => {
    const messages = windowOf(3 * KEEP_RECENT, () => assistant(toolPart("bash", longOutput())));
    const pruned = pruneWindow(messages);
    expect(pruned).toBe(2 * KEEP_RECENT);
    expect(messages[0].parts?.[0].state?.output).toContain("工具结果中段已省略");
  });

  test("最近 KEEP_RECENT 条以及未对齐的余量不剪", () => {
    const messages = windowOf(3 * KEEP_RECENT, () => assistant(toolPart("bash", longOutput())));
    pruneWindow(messages);
    for (let index = 2 * KEEP_RECENT; index < messages.length; index += 1) {
      expect(messages[index].parts?.[0].state?.output).not.toContain("已省略");
    }
  });

  test("skill 工具输出无论多长都豁免", () => {
    const messages = windowOf(3 * KEEP_RECENT, () => assistant(toolPart("skill", longOutput())));
    expect(pruneWindow(messages)).toBe(0);
    expect(messages[0].parts?.[0].state?.output).not.toContain("已省略");
  });

  test("未完成的工具调用不剪（输出还在写）", () => {
    const messages = windowOf(3 * KEEP_RECENT, () =>
      assistant(toolPart("bash", longOutput(), "running")),
    );
    expect(pruneWindow(messages)).toBe(0);
  });

  test("不动 part 的数量、顺序与非工具 part", () => {
    const messages = windowOf(3 * KEEP_RECENT, () =>
      assistant(
        { type: "step-start" },
        { type: "text", text: "读一下这个文件" },
        toolPart("read", longOutput()),
        { type: "step-finish" },
      ),
    );
    pruneWindow(messages);
    const parts = messages[0].parts as MessagePart[];
    expect(parts.length).toBe(4);
    expect(parts.map((part) => part.type)).toEqual(["step-start", "text", "tool", "step-finish"]);
    expect(parts[1].text).toBe("读一下这个文件");
    expect(parts[2].state?.output).toContain("已省略");
  });

  test("缺 parts / 缺 state 的消息不抛错", () => {
    const messages: WindowMessage[] = windowOf(3 * KEEP_RECENT, (index) =>
      index % 2 === 0
        ? { info: { role: "user" } }
        : assistant({ type: "tool", tool: "bash" }, { type: "tool", tool: "bash", state: {} }),
    );
    expect(() => pruneWindow(messages)).not.toThrow();
    expect(pruneWindow(messages)).toBe(0);
  });

  test("默认年龄剪枝也只复制请求目标，保持原记录及 info 引用", () => {
    const original = assistant(toolPart("read", longOutput()));
    const saved = structuredClone(original), view = windowOf(24, () => original);
    pruneWindow(view);
    expect(original).toEqual(saved);
    expect(view[0]).not.toBe(original);
    expect(view[0].info).toBe(original.info);
    expect(view[0].parts?.[0].state?.output).toContain("中段已省略");
  });
});

describe("OpenWorkCompactionPruner plugin", () => {
  test("hook 就地剪枝 output.messages", async () => {
    const messages = windowOf(3 * KEEP_RECENT, () => assistant(toolPart("bash", longOutput())));
    const output = { messages };
    await (await messagesHook())({}, output);
    // 就地改写：数组身份不变（引擎在 hook 之后继续用同一个数组）。
    expect(output.messages).toBe(messages);
    expect(messages[0].parts?.[0].state?.output).toContain("已省略");
  });

  test("短窗口下 hook 不改任何内容", async () => {
    const messages = windowOf(KEEP_RECENT, () => assistant(toolPart("bash", longOutput())));
    const before = messages.map((message) => message.parts?.[0].state?.output);
    await (await messagesHook())({}, { messages });
    expect(messages.map((message) => message.parts?.[0].state?.output)).toEqual(before);
  });
});
