import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { UIMessage } from "ai";

import { opencodeGenerationTime, readOpencodeGenerationTime } from "./opencode-part-metadata";

const partMapperSource = readFileSync(resolve(import.meta.dir, "./part-mapper.ts"), "utf8");
const adapterSource = readFileSync(resolve(import.meta.dir, "./usechat-adapter.ts"), "utf8");
const toolPartsSource = readFileSync(resolve(import.meta.dir, "./parse-tool-parts.ts"), "utf8");

function textPart(opencode: Record<string, string | number | boolean | null>): UIMessage["parts"][number] {
  return { type: "text", text: "t", state: "done", providerMetadata: { opencode } };
}

function dynamicToolPart(opencode: Record<string, string | number | boolean | null>): UIMessage["parts"][number] {
  return {
    type: "dynamic-tool",
    toolName: "write",
    toolCallId: "call_1",
    state: "input-streaming",
    input: {},
    callProviderMetadata: { opencode },
  };
}

describe("part 生成时刻的写入与读取", () => {
  test("正文/思维链 part：两端时刻写进 providerMetadata.opencode", () => {
    const part = textPart({ partId: "p1", ...opencodeGenerationTime({ start: 100, end: 400 }) });
    expect(readOpencodeGenerationTime(part)).toEqual({ start: 100, end: 400 });
  });

  test("工具调用 part：只带生成结束时刻（参数生成完、开始执行），走 callProviderMetadata", () => {
    const part = dynamicToolPart({ partId: "call_1", ...opencodeGenerationTime({ end: 500 }) });
    expect(readOpencodeGenerationTime(part)).toEqual({ start: null, end: 500 });
  });

  test("缺失与非法值都读成 null（0 / NaN 不算时刻）", () => {
    expect(readOpencodeGenerationTime(textPart({ partId: "p2" }))).toEqual({ start: null, end: null });
    expect(readOpencodeGenerationTime(dynamicToolPart({ partId: "c2" }))).toEqual({ start: null, end: null });
    expect(opencodeGenerationTime({ start: 0, end: Number.NaN })).toEqual({});
    expect(opencodeGenerationTime(undefined)).toEqual({});
  });

  test("两个映射路径都带上 part 时刻（只改一处会让历史轮与实时轮口径分叉）", () => {
    expect(partMapperSource).toContain("opencodeGenerationTime(part.time)");
    expect(adapterSource).toContain("opencodeGenerationTime(part.time)");
    expect(toolPartsSource).toContain('"time" in part.state ? part.state.time.start : undefined');
  });
});
