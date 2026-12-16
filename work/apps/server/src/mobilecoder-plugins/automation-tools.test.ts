import { expect, test } from "bun:test";
import { automationTools } from "./automation-tools.js";
test("准备阶段只返回规则和请求标识，不调用创建桥", async () => {
    let calls = 0;
    const tools = automationTools(async () => { calls++; return {}; });
    const result = JSON.parse(await tools.mobilework_automation_prepare.execute());
    expect(result.requestId).toBeTruthy();
    expect(result.instructions).toContain("2–4");
    expect(result.instructions).toContain("最多5条");
    expect(calls).toBe(0);
});
test("创建规则覆盖五类排期并给出单次/间隔的显式映射", async () => {
    const tools = automationTools(async () => ({}));
    const result = JSON.parse(await tools.mobilework_automation_prepare.execute());
    const instructions: string = result.instructions;
    // 频率题必须列出单次且放首位，否则模型容易把单次默认成每日（2026-11-06 实机事故）。
    expect(instructions).toContain("单次");
    expect(instructions).toContain("间隔");
    expect(instructions).toContain("\"kind\":\"once\",\"date\"");
    expect(instructions).toContain("\"kind\":\"interval\",\"every\"");
    expect(instructions).toContain("\"kind\":\"weekly\",\"time\"");
    expect(instructions).toContain("\"kind\":\"monthly\",\"time\"");
    // 单次日期必须未到、名称不得与排期矛盾。
    expect(instructions).toContain("尚未到达");
    expect(instructions).toContain("名称与排期一致");
    // 启用数量上限导致的失败要如实告知并引导减少任务，不再重试。
    expect(instructions).toContain("数量上限");
    expect(instructions).toContain("关闭或删除不需要的任务");
    expect(instructions).toContain("不要再次重试");
    // 每周/每月要与页面一致的“多选 + 具体时间”，不能只问时间。
    expect(instructions).toContain("multiple: true");
    expect(instructions).toContain("可多选");
    expect(instructions).toContain("0=周日");
    // 用户已说明的排期直接采用；首轮按场景推荐带完整时间的选项，二轮再补问。
    expect(instructions).toContain("优先用用户已给的信息");
    expect(instructions).toContain("不再提问");
    expect(instructions).toContain("动态补题");
    expect(instructions).toContain("首轮按场景推荐完整时间");
    expect(instructions).toContain("完整可执行的时间");
    expect(instructions).toContain("今天 12:00 仅执行一次");
    expect(instructions).toContain("二次判断后再补问");
    expect(instructions).toContain("手输补充");
});
test("创建携带实际调用会话，直接保存而非打开表单", async () => {
    const calls: unknown[] = [];
    const tools = automationTools(async (path, options) => { calls.push({ path, ...options }); return { ok: true }; });
    const input = { requestId: "67da369a-f929-45b1-979b-38339658b836", tasks: [{ name: "天气", prompt: "查明天天气", schedule: { kind: "daily", time: "21:00" } }] };
    expect(JSON.parse(await tools.mobilework_automation_create.execute(input, {})).ok).toBe(false);
    await tools.mobilework_automation_create.execute(input, { sessionID: "session-source", directory: "/workspace" });
    expect(calls).toEqual([{ path: "/execute", method: "POST", timeoutMs: 30000, body: { actionId: "automation.create", args: { ...input, sourceSessionId: "session-source", sourceDirectory: "/workspace" } } }]);
});
