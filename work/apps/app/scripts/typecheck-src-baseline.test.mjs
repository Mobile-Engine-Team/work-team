// 棘轮闸门自身的回归测试：判定逻辑一旦失效，已登记豁免就会变成「什么都不挡」。
// 覆盖四类：解析、干净放行、未登记文件、已登记条数上涨、条数下降提示收紧。
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";

test("真实 TypeScript 入口可由 Node 执行，不依赖 Windows cmd", () => {
  const result = spawnSync("node", [resolveTsc(), "--version"], { encoding: "utf8", windowsHide: true, timeout: 10000 });
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/^Version \d+\.\d+\.\d+/);
});

import {
  TOLERATED,
  TOLERATED_TEST,
  evaluateBaseline,
  parseTypecheckErrors,
  resolveTsc,
} from "./typecheck-src-baseline.mjs";

const TS_OUTPUT = [
  "src/react-app/domains/browser/BrowserPlaceholder.tsx(258,20): error TS18048: 'smallRect' is possibly 'undefined'.",
  "src/react-app/domains/browser/BrowserPlaceholder.tsx(259,20): error TS18048: 'smallRect' is possibly 'undefined'.",
  "src/react-app/domains/knowledge/model-select-data.ts(105,32): error TS2554: Expected 0 arguments, but got 1.",
  "",
  "Found 3 errors in 2 files.",
  "Errors  Files",
  "     2  src/react-app/domains/browser/BrowserPlaceholder.tsx:258",
].join("\n");

const TOLERATED_FIXTURE = new Map([
  ["src/react-app/domains/browser/BrowserPlaceholder.tsx", { count: 2, owner: "浏览器团队" }],
  ["src/react-app/domains/knowledge/model-select-data.ts", { count: 1, owner: "知识中心团队" }],
]);

describe("parseTypecheckErrors", () => {
  test("按文件汇总错误，忽略汇总行与空行", () => {
    const parsed = parseTypecheckErrors(TS_OUTPUT);
    expect(parsed.size).toBe(2);
    expect(parsed.get("src/react-app/domains/browser/BrowserPlaceholder.tsx")).toBe(2);
    expect(parsed.get("src/react-app/domains/knowledge/model-select-data.ts")).toBe(1);
  });

  test("无错误时返回空表", () => {
    expect(parseTypecheckErrors("").size).toBe(0);
  });
});

describe("evaluateBaseline", () => {
  test("全部命中已登记条数：放行，且不需要收紧", () => {
    const verdict = evaluateBaseline(parseTypecheckErrors(TS_OUTPUT), TOLERATED_FIXTURE);
    expect(verdict.failed).toBe(false);
    expect(verdict.unexpected).toEqual([]);
    expect(verdict.grown).toEqual([]);
    expect(verdict.actualTotal).toBe(3);
    expect(verdict.toleratedTotal).toBe(3);
    expect(verdict.canTighten).toBe(false);
  });

  test("未登记文件出现错误：失败（任何人引入新错误都会挡）", () => {
    const errors = parseTypecheckErrors(
      `${TS_OUTPUT}\nsrc/react-app/domains/session/surface/session-surface.tsx(1,1): error TS2554: boom.`,
    );
    const verdict = evaluateBaseline(errors, TOLERATED_FIXTURE);
    expect(verdict.failed).toBe(true);
    expect(verdict.unexpected).toEqual([
      { file: "src/react-app/domains/session/surface/session-surface.tsx", count: 1 },
    ]);
  });

  test("已登记文件条数上涨：失败，并带出归属团队", () => {
    const errors = parseTypecheckErrors(
      `${TS_OUTPUT}\nsrc/react-app/domains/browser/BrowserPlaceholder.tsx(279,31): error TS18047: 'containerRef.current' is possibly 'null'.`,
    );
    const verdict = evaluateBaseline(errors, TOLERATED_FIXTURE);
    expect(verdict.failed).toBe(true);
    expect(verdict.grown).toEqual([
      {
        file: "src/react-app/domains/browser/BrowserPlaceholder.tsx",
        count: 3,
        allowed: 2,
        owner: "浏览器团队",
      },
    ]);
  });

  test("条数下降：放行但提示收紧白名单", () => {
    const errors = parseTypecheckErrors(
      "src/react-app/domains/browser/BrowserPlaceholder.tsx(258,20): error TS18048: 'smallRect' is possibly 'undefined'.",
    );
    const verdict = evaluateBaseline(errors, TOLERATED_FIXTURE);
    expect(verdict.failed).toBe(false);
    expect(verdict.actualTotal).toBe(1);
    expect(verdict.toleratedTotal).toBe(3);
    expect(verdict.canTighten).toBe(true);
  });

  test("白名单只保留自动化域 6 条豁免，已修好的浏览器与知识中心文件不得回流", () => {
    const total = [...TOLERATED.values()].reduce((sum, item) => sum + item.count, 0);
    expect(total).toBe(6);
    expect([...TOLERATED.keys()]).toHaveLength(3);
    for (const fixedFile of [
      "src/react-app/domains/browser/BrowserPlaceholder.tsx",
      "src/react-app/domains/browser/ThinkingMessage.tsx",
      "src/react-app/domains/browser/WebviewArea.tsx",
      "src/react-app/domains/knowledge/model-select-data.ts",
      "src/react-app/domains/knowledge/knowledge-source-panel.tsx",
    ]) {
      expect(TOLERATED.has(fixedFile)).toBe(false);
      expect(evaluateBaseline(new Map([[fixedFile, 1]]), TOLERATED).failed).toBe(true);
    }
    for (const [file, item] of TOLERATED) {
      expect(file.startsWith("src/react-app/domains/")).toBe(true);
      expect(item.owner.length).toBeGreaterThan(0);
    }
  });

  test("测试工程白名单只登记自动化团队 8 条，且每条都有归属", () => {
    const total = [...TOLERATED_TEST.values()].reduce((sum, item) => sum + item.count, 0);
    expect(total).toBe(8);
    expect([...TOLERATED_TEST.keys()]).toHaveLength(6);
    for (const [file, item] of TOLERATED_TEST) {
      expect(file.startsWith("src/react-app/domains/automation/")).toBe(true);
      expect(item.owner.length).toBeGreaterThan(0);
    }
  });
});
