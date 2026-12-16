import { expect, test } from "bun:test";
import { installBridgeMock, installLocalStorageMock } from "@/test/helpers/mock-window";
import { createMafClient, loadMafConfig, probeMafConnection, refreshMafModelPolicy, invalidateMafRuntimeCache } from "./maf-runtime";
import { ContentType } from "@openwork/maf-shield";
import { DEFAULT_MAF_SCREENING, readMafFacets } from "@openwork/maf-shield/host-contract";

test("云端只关闭终稿时，流式与重新连接的类别穿过日志包装传到主进程", async () => {
  const payloads: unknown[] = [];
  const mock = installBridgeMock(async (action, payload) => {
    if (action === "maf:config") return { enabled: true, configured: true, mock: false,
      facets: readMafFacets(() => undefined, { ...DEFAULT_MAF_SCREENING, output: false }) };
    expect(action).toBe("maf:moderate");
    payloads.push(payload);
    return { ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "test" },
      Result: { MsgID: "stream", Decision: { DecisionType: 1 } } };
  });
  try {
    const config = await loadMafConfig();
    const client = createMafClient(config);
    const stream = client.createStream({ message: { Role: "assistant", ContentType: ContentType.TEXT } });
    await client.pushStream(stream, "正文", false);
    expect(await probeMafConnection(config)).toBe(true);
    expect(payloads).toHaveLength(2);
    for (const payload of payloads) expect(payload).toMatchObject({ facet: "streamOutput" });
  } finally { mock.restore(); }
});

test("换号后立即读取主进程新配置，不保留旧账号的关闭开关", async () => {
  let enabled = false;
  const mock = installBridgeMock(async action => {
    expect(action).toBe("maf:config");
    return { enabled, configured: true, mock: false };
  });
  try {
    expect((await loadMafConfig()).enabled).toBe(false);
    enabled = true;
    expect((await loadMafConfig()).enabled).toBe(true);
  } finally { mock.restore(); }
});

test("桌面配置获取失败保持 fail-close，不能自动切到 mock", async () => {
  const mock = installBridgeMock(async () => { throw new Error("unavailable"); });
  try {
    expect(await loadMafConfig()).toMatchObject({ enabled: true, mock: false, configured: false, failMode: "close" });
  } finally { mock.restore(); }
});

test("不缓存跨登录开关：每次读取都重新问主进程", async () => {
  let calls = 0;
  const mock = installBridgeMock(async () => {
    calls += 1;
    return { enabled: true, configured: true, mock: false };
  });
  try {
    await loadMafConfig();
    await loadMafConfig();
    expect(calls).toBe(2);
  } finally { mock.restore(); }
});

test("桌面策略共用默认关闭，内置模型跟随官方开关，自定义模型保留显式选择", async () => {
  let officialMaf = false;
  const mock = installBridgeMock(async action => {
    expect(action).toBe("models:list");
    return { officialMaf, models: [
      { id: "builtin", builtin: true, mafEnabled: false },
      { id: "custom-default" }, { id: "custom-off", mafEnabled: false },
      { id: "custom-on", mafEnabled: true },
    ] };
  });
  try {
    const policy = await refreshMafModelPolicy();
    expect(policy.officialMaf).toBe(false);
    expect(policy.byId.has("builtin")).toBe(false);
    expect([...policy.byId]).toEqual([["custom-default", false], ["custom-off", false], ["custom-on", true]]);
    officialMaf = true;
    expect((await refreshMafModelPolicy()).officialMaf).toBe(true);
  } finally { mock.restore(); invalidateMafRuntimeCache(); }
});

test("模型配置读失败时不自动开启本机审核", async () => {
  const mock = installBridgeMock(async () => { throw new Error("models unavailable"); });
  try {
    expect((await refreshMafModelPolicy()).officialMaf).toBe(false);
  } finally { mock.restore(); invalidateMafRuntimeCache(); }
});

test("网页新配置与旧数组默认关闭，已保存开关保持有效", async () => {
  const mock = installLocalStorageMock();
  try {
    expect((await refreshMafModelPolicy()).officialMaf).toBe(false);
    mock.storage.setItem("mobilework.models", JSON.stringify([{ id: "custom" }]));
    const legacy = await refreshMafModelPolicy();
    expect(legacy.officialMaf).toBe(false);
    expect(legacy.byId.get("custom")).toBe(false);
    mock.storage.setItem("mobilework.models", JSON.stringify({ officialMaf: true, models: [
      { id: "custom", mafEnabled: true }, { id: "custom-off", mafEnabled: false },
    ] }));
    const saved = await refreshMafModelPolicy();
    expect(saved.officialMaf).toBe(true);
    expect(saved.byId.get("custom")).toBe(true);
    expect(saved.byId.get("custom-off")).toBe(false);
  } finally { mock.restore(); invalidateMafRuntimeCache(); }
});
