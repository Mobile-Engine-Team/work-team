import { describe, expect, test } from "bun:test";

import {
  automationAutoModelAvailable,
  resolveAutomationAutoModel,
} from "./automation-model-availability";

const auto = { providerID: "mw-auto", modelID: "auto" };
const workspaceModel = { providerID: "ws-provider", modelID: "ws-model" };
const globalModel = { providerID: "global-provider", modelID: "global-model" };
const runtimeModel = { providerID: "runtime-provider", modelID: "runtime-model" };
const optionModel = { providerID: "option-provider", modelID: "option-model" };
/** 目录里不存在的历史产品默认值（旧实现会把这类死值直接发给引擎）。 */
const deadDefault = { providerID: "juzhi-dsv4", modelID: "dsv4" };

function resolve(
  overrides: Partial<Parameters<typeof resolveAutomationAutoModel>[0]> = {},
) {
  return resolveAutomationAutoModel({
    autoAllowed: true,
    autoAvailable: true,
    workspaceId: "ws_1",
    workspaceModel: null,
    globalDefault: null,
    runtimeDefault: null,
    options: [],
    ...overrides,
  });
}

describe("自动化「自动」的模型解析", () => {
  test("自动可用且允许时发引擎可见的自动身份，不再翻译成具体模型", () => {
    expect(resolve()).toEqual({ model: auto, kind: "auto" });
  });

  test("远程工作区不允许自动，回落到工作区已选模型", () => {
    expect(
      resolve({ autoAllowed: false, workspaceModel, options: [workspaceModel] }),
    ).toEqual({ model: workspaceModel, kind: "fallback" });
  });

  test("本机没有自动入口时回落，且跳过目录里不存在的历史默认值", () => {
    expect(
      resolve({
        autoAvailable: false,
        workspaceModel,
        globalDefault: deadDefault,
        options: [workspaceModel],
      }),
    ).toEqual({ model: workspaceModel, kind: "fallback" });
  });

  test("回落顺序与 MODEL-4 一致：全局默认 → 引擎默认 → 首个可选", () => {
    expect(
      resolve({
        autoAvailable: false,
        globalDefault: globalModel,
        options: [optionModel, globalModel],
      }),
    ).toEqual({ model: globalModel, kind: "fallback" });
    expect(
      resolve({
        autoAvailable: false,
        runtimeDefault: runtimeModel,
        options: [optionModel, runtimeModel],
      }),
    ).toEqual({ model: runtimeModel, kind: "fallback" });
    expect(resolve({ autoAvailable: false, options: [optionModel] })).toEqual({
      model: optionModel,
      kind: "fallback",
    });
  });

  test("没有任何可用候选时不指定模型，交给引擎默认（不发明可能失效的引用）", () => {
    expect(resolve({ autoAvailable: false })).toEqual({
      model: null,
      kind: "engine-default",
    });
    expect(
      resolve({ autoAllowed: false, globalDefault: deadDefault }),
    ).toEqual({ model: null, kind: "engine-default" });
  });

  test("工作区已选模型不在实时目录里时被跳过，继续回退（下架后不拿旧值执行）", () => {
    expect(
      resolve({
        autoAvailable: false,
        workspaceModel,
        globalDefault: globalModel,
        options: [globalModel],
      }),
    ).toEqual({ model: globalModel, kind: "fallback" });
  });
});

describe("本机自动入口是否可用", () => {
  test("存在且启用才算可用，停用/非内置/不存在的都不算", () => {
    expect(
      automationAutoModelAvailable([{ id: "mw-auto", builtin: true, enabled: true }]),
    ).toBe(true);
    expect(
      automationAutoModelAvailable([{ id: "mw-auto", builtin: true, enabled: false }]),
    ).toBe(false);
    expect(
      automationAutoModelAvailable([{ id: "mw-auto", builtin: false, enabled: true }]),
    ).toBe(false);
    expect(
      automationAutoModelAvailable([{ id: "moma-dsv4", builtin: true, enabled: true }]),
    ).toBe(false);
    expect(automationAutoModelAvailable([])).toBe(false);
  });
});
