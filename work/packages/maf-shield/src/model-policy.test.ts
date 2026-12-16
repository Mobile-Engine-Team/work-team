import { describe, expect, it } from "bun:test";

import {
  defaultMafModelPolicy,
  isMafEnabledForProvider,
  isMafEnabledForUnknownProvider,
  parseMafModelPolicy,
  resolveMafEnabled,
} from "./model-policy";

describe("parseMafModelPolicy", () => {
  it("缺省关闭：老的 models.json 没有这些字段", () => {
    const policy = parseMafModelPolicy({ _schema: 3, models: [{ id: "my-model" }], defaultDisabled: [] });
    expect(policy.officialMaf).toBe(false);
    expect(policy.byId.get("my-model")).toBe(false);
  });

  it("读出显式关掉的官方总开关与逐模型开关", () => {
    const policy = parseMafModelPolicy({
      officialMaf: false,
      models: [
        { id: "a", mafEnabled: false },
        { id: "b", mafEnabled: true },
      ],
    });
    expect(policy.officialMaf).toBe(false);
    expect(policy.byId.get("a")).toBe(false);
    expect(policy.byId.get("b")).toBe(true);
  });

  it("非法开关值使用默认关闭策略", () => {
    const policy = parseMafModelPolicy({
      officialMaf: "no",
      models: [{ id: "a", mafEnabled: 0 }, { id: "b", mafEnabled: null }],
    });
    expect(policy.officialMaf).toBe(false);
    expect(policy.byId.get("a")).toBe(false);
    expect(policy.byId.get("b")).toBe(false);
  });

  it("无效配置退回默认关闭策略", () => {
    for (const raw of [null, undefined, [], "x", 42]) {
      expect(parseMafModelPolicy(raw).officialMaf).toBe(false);
    }
    expect(parseMafModelPolicy({ models: "not-an-array" }).byId.size).toBe(0);
  });

  it("跳过没有可用 id 的条目", () => {
    const policy = parseMafModelPolicy({ models: [{ mafEnabled: false }, { id: "", mafEnabled: false }, null] });
    expect(policy.byId.size).toBe(0);
  });
});

describe("isMafEnabledForProvider", () => {
  it("用户自建模型用自己的开关，与官方总开关无关", () => {
    const policy = parseMafModelPolicy({
      officialMaf: false,
      models: [{ id: "mine", mafEnabled: true }],
    });
    expect(isMafEnabledForProvider(policy, "mine")).toBe(true);
  });

  it("未登记的 provider（内置模型 / 第三方）跟随官方总开关", () => {
    const on = parseMafModelPolicy({ officialMaf: true, models: [] });
    const off = parseMafModelPolicy({ officialMaf: false, models: [] });
    expect(isMafEnabledForProvider(on, "moma-glm-5")).toBe(true);
    expect(isMafEnabledForProvider(off, "moma-glm-5")).toBe(false);
  });

  it("兜底策略默认关闭", () => {
    expect(isMafEnabledForProvider(defaultMafModelPolicy(), "anything")).toBe(false);
  });
});

describe("本机 MAF 默认与显式选择", () => {
  it("只有布尔 true 开启审核", () => {
    for (const value of [undefined, null, false, 0, 1, "true", "false", {}]) {
      expect(resolveMafEnabled(value)).toBe(false);
    }
    expect(resolveMafEnabled(true)).toBe(true);
  });

  it("官方开启时未配置开关的自定义模型仍然关闭", () => {
    const policy = parseMafModelPolicy({ officialMaf: true, models: [{ id: "custom" }] });
    expect(isMafEnabledForProvider(policy, "official")).toBe(true);
    expect(isMafEnabledForProvider(policy, "custom")).toBe(false);
    expect(isMafEnabledForUnknownProvider(policy)).toBe(true);
    expect(isMafEnabledForUnknownProvider(defaultMafModelPolicy())).toBe(false);
  });
});
