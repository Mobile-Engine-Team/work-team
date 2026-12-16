import { afterEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createContextPromptController, type ContextMessage, type ContextClient, type ReminderPolicy } from "./context-prompt-core.js";
import { contextDigest, ContextPromptStore } from "./context-prompt-store.js";
import { createSkillPolicyPlugin } from "./skill-policy-core.js";
import { createSkillSnapshot, type SkillPolicyFile } from "@openwork/mobilework-paths/skill-policy";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const policy: ReminderPolicy = { fingerprint: "r1", text: '<system-reminder source="mobilework-skill-policy">\n政策一\n</system-reminder>' };
const scope = "fixture-workspace";
function user(id: string, system?: string): ContextMessage {
  return { info: { id, role: "user", sessionID: "s1", agent: "build", ...(system === undefined ? {} : { system }) },
    parts: [{ id: `p-${id}`, messageID: id, sessionID: "s1", type: "text", text: `提交 ${id}` }] };
}
function continuing(id: string): ContextMessage {
  const result = user(id);
  result.parts = [{ id: `p-${id}`, messageID: id, sessionID: "s1", type: "text", synthetic: true,
    text: "Continue if you have next steps", metadata: { compaction_continue: true } }];
  return result;
}
function reminded(messages: ContextMessage[]) {
  return messages.filter(message => message.parts?.some(part => part.text === policy.text)).map(message => message.info?.id);
}
async function fixture(flags = { skills: true, system: true }) {
  const base = resolve(import.meta.dir, "../../../../.context-prompt-tests");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "case-")); roots.push(root);
  let history: ContextMessage[] = [];
  const session: { id: string; directory: string; parentID?: string; revert?: unknown } = { id: "s1", directory: scope };
  const diagnostics: string[] = [];
  let nextPage = false;
  let failRead = false;
  // 钉住 SDK v2 扁平参数：旧式 `{ path: { id }, signal }` 会被引擎忽略并打 400（本目录 2026-11-04 修复）。
  const expectFlat = (params: { sessionID?: unknown; directory?: unknown }) => {
    expect(params).not.toHaveProperty("path");
    expect(params).not.toHaveProperty("query");
    expect(typeof params?.sessionID).toBe("string");
  };
  const client: ContextClient = { session: {
    get: async (params, options) => {
      expectFlat(params);
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      return { data: { ...session } };
    },
    messages: async (params, options) => {
      expectFlat(params);
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      if (failRead) throw new Error("fixture_read_failed");
      return { data: structuredClone(history), response: { headers: { get: () => nextPage ? '<next>; rel="next"' : null } } };
    },
  } };
  const store = new ContextPromptStore(root, scope);
  const create = (enabled = flags) => createContextPromptController({ client, store, directoryKey: value => value, ...enabled, diagnostic: reason => diagnostics.push(reason) });
  let controller = create();
  async function submit(message: ContextMessage, current = policy, save = true) {
    await controller.submitted({ sessionID: "s1", agent: "build" }, message, current);
    if (save) history.push(structuredClone(message));
  }
  async function compact(id: string, tail?: string, options: { failure?: boolean; overflow?: boolean; fakeSubmission?: boolean; concurrent?: boolean } = {}) {
    const parent: ContextMessage = { info: { id: `c-${id}`, role: "user", agent: "build", sessionID: "s1" },
      parts: [{ type: "compaction", auto: true, overflow: options.overflow, tail_start_id: tail }] };
    const summary: ContextMessage = { info: { id: `summary-${id}`, role: "assistant", agent: "compaction", sessionID: "s1",
      parentID: `c-${id}`, summary: true, finish: "stop", time: { completed: 1 }, ...(options.failure ? { error: { message: "failed" } } : {}) }, parts: [] };
    history.push(parent, summary);
    if (!parent.info) throw new Error("fixture parent");
    await controller.autocontinue({ sessionID: "s1", agent: "build", message: parent.info, overflow: Boolean(options.overflow) });
    const next = continuing(`continue-${id}`);
    if (options.fakeSubmission) await controller.submitted({ sessionID: "s1" }, next, policy);
    history.push(next);
    if (options.concurrent) history.push(user(`concurrent-${id}`));
    await controller.compacted("s1", policy);
    return { parent, summary, next };
  }
  return { root, store, client, diagnostics, session, submit, compact, create,
    get history() { return history; }, set history(value) { history = value; },
    get controller() { return controller; },
    restart(enabled = flags) { controller = create(enabled); },
    page(value: boolean) { nextPage = value; }, fail(value: boolean) { failRead = value; },
    async view(messages = history, current = policy) {
      const view = structuredClone(messages);
      await controller.project(view, current);
      return view;
    },
  };
}

test("提交登记不是保存成功；首次保存核验后才固定，重复投影保留 info 引用", async () => {
  const f = await fixture();
  const first = user("u1", "原始 system");
  await f.submit(first, policy, false);
  expect(reminded(await f.view([first]))).toEqual([]);
  f.history.push(structuredClone(first));
  const view = await f.view();
  const info = view[0].info;
  await f.controller.project(view, policy);
  expect(reminded(view)).toEqual(["u1"]);
  expect(view[0].info).toBe(info);
  expect(view[0].parts).toHaveLength(2);
  expect(f.history[0].parts).toHaveLength(1);
});

test("同策略多次提交、工具循环、重启及关闭新入组开关均保持原提醒位置", async () => {
  const f = await fixture();
  await f.submit(user("u1"));
  await f.view();
  await f.submit(user("u2"));
  expect(reminded(await f.view())).toEqual(["u1"]);
  f.restart({ skills: false, system: false });
  await f.submit(user("u3"));
  expect(reminded(await f.view())).toEqual(["u1"]);
  expect(f.diagnostics).toEqual([]);
});

test("混合正文、附件及同名提醒保持内容与顺序；摘要 head 和分页不选新落点", async () => {
  const f = await fixture();
  const first = user("u1");
  first.parts?.push({ id: "p-file", messageID: "u1", sessionID: "s1", type: "file", mime: "text/plain", url: "file:///fixture.txt" },
    { id: "p-other", messageID: "u1", sessionID: "s1", type: "text", synthetic: true, text: policy.text });
  await f.submit(first);
  const a = await f.view();
  expect(a[0].parts?.slice(0, -1)).toEqual(first.parts);
  await f.submit(user("u2"));
  const state = await f.store.read("s1");
  expect(reminded(await f.view([f.history[1]]))).toEqual([]);
  expect(await f.store.read("s1")).toEqual(state);
  f.page(true);
  expect((await f.view())[0].parts).toEqual(first.parts);
  expect(f.diagnostics).toContain("context_history_incomplete");
});

test("策略 r1→r2→r1 产生新代次，迟到旧请求不能激活未来输入", async () => {
  const f = await fixture();
  await f.submit(user("u1")); await f.view();
  const second = { fingerprint: "r2", text: "政策二" };
  await f.submit(user("u2"), second);
  expect(reminded(await f.view([f.history[0]], second))).toEqual([]);
  expect((await f.store.read("s1"))?.anchor?.id).toBe("u1");
  await f.view(f.history, second);
  await f.submit(user("u3")); await f.view();
  const anchor = (await f.store.read("s1"))?.anchor;
  expect(anchor?.id).toBe("u3"); expect(anchor?.generation).toBe(3);
});

test("原锚点保留在压缩尾部则不移动，退出后绑定已核验 continue", async () => {
  const f = await fixture();
  await f.submit(user("u1", "source")); await f.view();
  const retained = await f.compact("one", "u1");
  expect(reminded(await f.view())).toEqual(["u1"]);
  expect((await f.view([retained.next]))[0].info?.system).toBe("source");
  const replaced = await f.compact("two");
  const view = await f.view([replaced.parent, replaced.summary, replaced.next]);
  expect(reminded(view)).toEqual([replaced.next.info?.id]);
  expect(view[2].info?.system).toBe("source");
  expect(replaced.next.info?.system).toBeUndefined();
});

test("五次连续压缩与重启逐请求恢复原 system，来源不需要位于模型可见尾部", async () => {
  const f = await fixture();
  await f.submit(user("u1", "重要语言要求\n保持原 system")); await f.view();
  for (let index = 0; index < 5; index++) {
    const result = await f.compact(String(index));
    f.restart();
    for (let loop = 0; loop < 3; loop++) {
      const view = await f.view([result.parent, result.summary, result.next]);
      expect(view[2].info?.system).toBe("重要语言要求\n保持原 system");
      expect(reminded(view)).toEqual([result.next.info?.id]);
    }
  }
  expect(f.history.filter(message => message.info?.id?.startsWith("continue-")).every(message => message.info?.system === undefined)).toBe(true);
  expect(f.diagnostics).toEqual([]);
});

for (const value of [undefined, "", "   ", "Answer in English"]) test(`最近来源 system=${JSON.stringify(value)} 不越过、不改写`, async () => {
  const f = await fixture();
  await f.submit(user("u1", "older-system")); await f.view();
  await f.submit(user("u2", value)); await f.view();
  const result = await f.compact("one");
  expect((await f.view([result.next]))[0].info?.system).toBe(value);
  const explicit = structuredClone(result.next);
  if (!explicit.info) throw new Error("fixture info");
  explicit.info.system = "";
  expect((await f.view([explicit]))[0].info?.system).toBe("");
});

test("失败摘要、溢出、并发新输入以及没有因果 hook 的 synthetic 标签不恢复 system", async () => {
  for (const options of [{ failure: true }, { overflow: true }, { concurrent: true }, { fakeSubmission: true }]) {
    const f = await fixture();
    await f.submit(user("u1", "source")); await f.view();
    const result = await f.compact("one", undefined, options);
    expect((await f.view([result.next]))[0].info?.system).toBeUndefined();
  }
  const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
  f.history.push(continuing("fake"));
  expect((await f.view())[1].info?.system).toBeUndefined();
});

test("撤回、分叉、来源被删除或篡改后不复活指令；复用请求对象也撤销自有投影", async () => {
  const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
  const result = await f.compact("one");
  const view = await f.view([result.next]);
  expect(view[0].info?.system).toBe("source");
  f.history.shift();
  await f.controller.project(view, policy);
  expect(view[0].info?.system).toBeUndefined();
  expect(reminded(view)).toEqual([]);
  f.session.parentID = "parent";
  expect(reminded(await f.view())).toEqual([]);
  delete f.session.parentID;
  f.session.revert = { messageID: result.next.info?.id };
  expect(reminded(await f.view())).toEqual([]);
});

test("默认关闭和已有会话不入组；A/S 互相独立", async () => {
  const off = await fixture({ skills: false, system: false });
  await off.submit(user("u1"));
  expect(await off.store.read("s1")).toBeUndefined();
  expect(await off.controller.project(off.history, policy)).toBe(false);
  const old = await fixture(); old.history.push(user("old"));
  await old.submit(user("new")); expect(await old.store.read("s1")).toBeUndefined();
  for (const flags of [{ skills: true, system: false }, { skills: false, system: true }]) {
    const f = await fixture(flags); await f.submit(user("u1", "source")); await f.view();
    const result = await f.compact("one"); const view = await f.view([result.next]);
    expect(view[0].info?.system).toBe(flags.system ? "source" : undefined);
    expect(reminded(view)).toEqual(flags.skills ? [result.next.info?.id] : []);
  }
});

test("删除、记录损坏与丢失均停止投影且不回退最后 user；记录不保存原正文/system", async () => {
  const f = await fixture(); await f.submit(user("u1", "private-system")); await f.view();
  const file = join(f.root, contextDigest([scope, "s1"]), "state.json");
  const text = await readFile(file, "utf8");
  expect(text).not.toContain("private-system"); expect(text).not.toContain("提交 u1");
  await writeFile(file, "{broken");
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(true);
  await rm(file);
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(true);
  const deleted = await fixture(); await deleted.submit(user("u1")); await deleted.controller.removed("s1");
  expect((await deleted.store.read("s1"))?.sources).toEqual([]);
  await deleted.submit(user("u2")); expect(reminded(await deleted.view())).toEqual([]);
});

test("原子存储写入失败不发布锚点；并发核验只激活一次", async () => {
  const f = await fixture(); await f.submit(user("u1"));
  const lock = join(f.root, contextDigest([scope, "s1"]), "lock");
  await writeFile(lock, "crashed-writer");
  expect(reminded(await f.view())).toEqual([]);
  await rm(lock);
  const results = await Promise.all([f.view(), f.view()]);
  expect(results.every(value => reminded(value).length <= 1)).toBe(true);
  expect((await f.store.read("s1"))?.anchor?.generation).toBe(1);
});

test("首次续跑等待已收到的压缩事件落盘；不依靠下次工具循环补救", async () => {
  const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
  const parent: ContextMessage = { info: { id: "control", role: "user", sessionID: "s1", agent: "build" }, parts: [{ type: "compaction", auto: true }] };
  const summary: ContextMessage = { info: { id: "summary", role: "assistant", sessionID: "s1", agent: "compaction", parentID: "control", summary: true, finish: "stop", time: { completed: 1 } }, parts: [] };
  f.history.push(parent, summary);
  if (!parent.info) throw new Error("fixture");
  await f.controller.autocontinue({ sessionID: "s1", agent: "build", message: parent.info, overflow: false });
  const next = continuing("next"); f.history.push(next);
  const event = f.controller.compacted("s1", policy);
  const view = await f.view([parent, summary, next]);
  await event;
  expect(view[2].info?.system).toBe("source");
  expect(reminded(view)).toEqual(["next"]);
});

test("没有事件确认的压缩不通过请求视图推进边界", async () => {
  const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
  const before = await f.store.read("s1");
  f.history.push(continuing("unknown"));
  const view = await f.view([f.history[1]]);
  expect(view[0].info?.system).toBeUndefined(); expect(reminded(view)).toEqual([]);
  expect(await f.store.read("s1")).toEqual(before);
});

test("agent 变化、目录不符和纯合成输入不创建或串用新锚点", async () => {
  const f = await fixture(); await f.submit(user("u1")); await f.view();
  const changed = user("u2"); if (!changed.info) throw new Error("fixture"); changed.info.agent = "plan";
  await f.controller.submitted({ sessionID: "s1", agent: "plan" }, changed, policy);
  f.history.push(changed);
  expect(reminded(await f.view())).toEqual([]);
  const other = await fixture(); other.session.directory = "other-workspace";
  await other.submit(user("u1")); expect(await other.store.read("s1")).toBeUndefined();
  const synthetic = await fixture(); await synthetic.submit(continuing("u1"));
  expect(await synthetic.store.read("s1")).toBeUndefined();
});

test("关闭开关的完整插件投影与原实现逐字段一致", async () => {
  const f = await fixture({ skills: false, system: false });
  const snapshot = createSkillSnapshot({ blocked: false, allowed: true });
  const read = async (): Promise<SkillPolicyFile> => ({ version: 1, desired: snapshot, published: snapshot });
  const legacy = createSkillPolicyPlugin(read);
  const candidate = createSkillPolicyPlugin(read, f.controller);
  const a = { permission: {} }; const b = { permission: {} };
  await legacy.config(a); await candidate.config(b); expect(b).toEqual(a);
  await f.submit(user("u1", "system")); await f.submit(user("u2", ""));
  const left = { messages: structuredClone(f.history) }; const right = structuredClone(left);
  await legacy["experimental.chat.messages.transform"]({}, left);
  await candidate["experimental.chat.messages.transform"]({}, right);
  expect(right).toEqual(left);
});

test("插件组合保留禁用历史过滤和工具权限，A 的 info 引用不被 S 覆盖", async () => {
  const f = await fixture();
  const snapshot = createSkillSnapshot({ blocked: false, allowed: true });
  const hooks = createSkillPolicyPlugin(async () => ({ version: 1, desired: snapshot, published: snapshot }), f.controller);
  await hooks.config({});
  const first = user("u1", "source");
  if (!first.info || !first.parts) throw new Error("fixture");
  await hooks["chat.message"]({ sessionID: "s1" }, { message: first.info, parts: first.parts });
  f.history.push(first);
  const output = { messages: structuredClone(f.history) };
  const info = output.messages[0].info;
  await hooks["experimental.chat.messages.transform"]({}, output);
  expect(output.messages[0].info).toBe(info);
  const original = { type: "tool", tool: "skill", state: { input: { name: "blocked" }, output: "secret" } };
  output.messages.push({ info: { id: "assistant", role: "assistant", sessionID: "s1" }, parts: [original] });
  await hooks["experimental.chat.messages.transform"]({}, output);
  expect(output.messages[1].parts?.[0].state?.output).not.toContain("secret");
  expect(original.state.output).toBe("secret");
  await expect(hooks["tool.execute.before"]({ tool: "skill" }, { args: { name: "blocked" } })).rejects.toThrow("SKILL_DISABLED");
});

test("配置重载无新输入时登记当前已核验来源，旧实例不能恢复旧策略", async () => {
  const f = await fixture();
  await f.controller.configure(policy);
  await f.submit(user("u1")); await f.view();
  await f.submit(user("u2")); await f.view();
  const old = f.controller;
  const newer = f.create();
  const second = { fingerprint: "r2", text: "政策二" };
  await newer.configure(second);
  const head = structuredClone([f.history[0]]);
  await newer.project(head, second);
  expect(head[0].parts).toEqual(f.history[0].parts);
  expect((await f.store.read("s1"))?.pendingAnchor?.id).toBe("u2");
  const current = structuredClone(f.history);
  await newer.project(current, second);
  expect(current[1].parts?.at(-1)?.text).toBe(second.text);
  expect((await f.store.read("s1"))?.anchor?.reason).toBe("policy-change");
  const recorded = await f.store.read("s1");
  const stale = structuredClone(f.history);
  await old.project(stale, policy);
  expect(reminded(stale)).toEqual([]);
  expect(await f.store.read("s1")).toEqual(recorded);
  const third = f.create(); await third.configure(policy);
  const restored = structuredClone(f.history); await third.project(restored, policy);
  expect(reminded(restored)).toEqual(["u2"]);
  expect((await f.store.read("s1"))?.anchor?.generation).toBe(3);
  expect((await f.store.read("s1"))?.anchor?.epoch).toBe(3);
});

test("配置 r1→r2→r1 即使中间没有请求也不复活最早的落点", async () => {
  const f = await fixture(); await f.controller.configure(policy);
  await f.submit(user("u1")); await f.view(); await f.submit(user("u2"));
  const second = f.create(); await second.configure({ fingerprint: "r2", text: "政策二" });
  const third = f.create(); await third.configure(policy);
  const view = structuredClone(f.history); await third.project(view, policy);
  expect(reminded(view)).toEqual(["u2"]);
  expect((await f.store.read("s1"))?.anchor?.epoch).toBe(3);
});

test("没有新人工输入的续跑在策略变化后固定到已核验 continue", async () => {
  const f = await fixture(); await f.controller.configure(policy);
  await f.submit(user("u1", "source")); await f.view();
  const result = await f.compact("one"); await f.view([result.next]);
  const fresh = f.create(); const second = { fingerprint: "r2", text: "技能启用" };
  await fresh.configure(second);
  for (let index = 0; index < 3; index++) {
    const view = structuredClone([result.next]); await fresh.project(view, second);
    expect(view[0].parts?.at(-1)?.text).toBe(second.text);
    expect(view[0].info?.system).toBe("source");
  }
  expect((await f.store.read("s1"))?.anchor?.generation).toBe(3);
});

test("首次保存失败和不完整 parts 维持 C0；已启用后读取失败不搬迁", async () => {
  const f = await fixture(); const candidate = user("u1");
  candidate.parts?.push({ id: "attachment", messageID: "u1", sessionID: "s1", type: "file", url: "file:///fixture.txt" });
  await f.submit(candidate, policy, false);
  const partial = structuredClone(candidate); partial.parts?.pop(); f.history.push(partial);
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(false);
  expect((await f.store.read("s1"))?.anchor).toBeUndefined();
  f.history[0] = structuredClone(candidate); await f.view(); f.fail(true);
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(true);
  expect((await f.store.read("s1"))?.anchor?.id).toBe("u1");
});

test("首个保存记录尚未核验时 API 读取失败维持 C0；激活后不再回退", async () => {
  const f = await fixture(); await f.submit(user("u1", "system"));
  f.fail(true);
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(false);
  expect(await f.controller.managesSystem("s1")).toBe(false);
  f.fail(false); await f.view(); f.fail(true);
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(true);
});

test("A 不复制 tools/format，已有空值及溢出复制的字段保持原样", async () => {
  const f = await fixture(); const first = user("u1", "source");
  Object.assign(first.info ?? {}, { tools: { read: false }, format: { type: "text" } });
  await f.submit(first); await f.view(); const result = await f.compact("one");
  const view = await f.view([result.next]);
  expect(view[0].info).not.toHaveProperty("tools"); expect(view[0].info).not.toHaveProperty("format");
  const replay = user("replay", "");
  Object.assign(replay.info ?? {}, { tools: { read: false }, format: { type: "text" } });
  f.history.push(structuredClone(replay));
  const projected = await f.view([replay]);
  expect(projected[0]).toEqual(replay);
});

test("摘要语言绑定唯一未完成控制消息的逻辑前驱，未来输入不倒灌", async () => {
  const f = await fixture(); await f.submit(user("u1", "重要语言要求\n中文")); await f.view();
  const parent: ContextMessage = { info: { id: "c1", role: "user", agent: "build", sessionID: "s1" }, parts: [{ type: "compaction", auto: true }] };
  f.history.push(parent);
  expect(await f.controller.summarySystem("s1")).toBe("重要语言要求\n中文");
  const summaryShell: ContextMessage = { info: { id: "summary", role: "assistant", agent: "compaction", parentID: "c1", sessionID: "s1", summary: true }, parts: [] };
  f.history.push(summaryShell);
  expect(await f.controller.summarySystem("s1")).toBe("重要语言要求\n中文");
  await f.submit(user("u2", "Answer in English"));
  expect(await f.controller.summarySystem("s1")).toBeUndefined();
  expect(parent.info?.system).toBeUndefined();
});

test("A-only 记录损坏不抑制 C0 技能提醒；删除坏记录留下无正文墓碑", async () => {
  const f = await fixture({ skills: false, system: true });
  await f.submit(user("u1", "source")); await f.view();
  const file = join(f.root, contextDigest([scope, "s1"]), "state.json");
  await writeFile(file, "broken");
  expect(await f.controller.project(structuredClone(f.history), policy)).toBe(false);
  expect(await f.controller.managesSystem("s1")).toBe(true);
  await f.controller.removed("s1");
  expect((await f.store.read("s1"))?.sources).toEqual([]);
  expect((await f.store.read("s1"))?.suspended).toBe(true);
  await f.submit(user("u2")); expect((await f.store.read("s1"))?.sources).toEqual([]);
  const skillOnly = await fixture({ skills: true, system: false });
  await skillOnly.submit(user("u1")); await skillOnly.view();
  await writeFile(join(skillOnly.root, contextDigest([scope, "s1"]), "state.json"), "broken");
  expect(await skillOnly.controller.managesSystem("s1")).toBe(false);
});

test("S 目录策略记录损坏只停止提醒，不阻断 A 的已核验继承", async () => {
  const f = await fixture(); await f.controller.configure(policy);
  await f.submit(user("u1", "source")); await f.view();
  await writeFile(join(f.root, `policy-${contextDigest(scope)}.json`), "broken");
  const result = await f.compact("one");
  const view = await f.view([result.next]);
  expect(view[0].info?.system).toBe("source");
  expect(reminded(view)).toEqual([]);
  expect(f.diagnostics).toContain("context_policy_unavailable");
});

test("目录策略文件丢失后重启不得把代次重置为 1 并复活旧提醒", async () => {
  const f = await fixture(); await f.controller.configure(policy);
  await f.submit(user("u1", "source")); await f.view();
  const result = await f.compact("one"); await f.view([result.next]);
  await rm(join(f.root, `policy-${contextDigest(scope)}.json`));
  f.restart(); await f.controller.configure(policy);
  const view = await f.view([result.next]);
  expect(reminded(view)).toEqual([]);
  expect(view[0].info?.system).toBe("source");
  expect(f.diagnostics).toContain("context_policy_record_missing");
});

test("重复/乱序完成事件幂等；新的可信压缩可以越过未提交的旧候选", async () => {
  const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
  const ambiguous = await f.compact("1", undefined, { concurrent: true });
  expect((await f.store.read("s1"))?.boundaries).toHaveLength(0);
  // 下一次真实提交恢复可核验的逻辑来源；不把未知旧 continue 认成来源。
  await f.submit(user("u9", "new-source")); await f.view();
  const verified = await f.compact("2");
  expect((await f.view([verified.next]))[0].info?.system).toBe("new-source");
  const state = await f.store.read("s1");
  await f.controller.compacted("s1", policy);
  if (!ambiguous.parent.info) throw new Error("fixture");
  await f.controller.autocontinue({ sessionID: "s1", agent: "build", message: ambiguous.parent.info, overflow: false });
  expect(await f.store.read("s1")).toEqual(state);
});

test("存储来源上限不淘汰旧关系或重新认领最新输入", async () => {
  const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
  await f.store.change("s1", async state => {
    if (!state) throw new Error("fixture");
    state.sources = Array.from({ length: 256 }, (_, index) => ({ ...state.sources[0], id: index ? `t${String(index).padStart(3, "0")}` : "u1" }));
    return { state, value: undefined };
  });
  await f.submit(user("u9"));
  expect((await f.store.read("s1"))?.sources).toHaveLength(256);
  expect(reminded(await f.view())).toEqual(["u1"]);
});

test("手动压缩先登记控制身份，成功后等待真实新提交；失败摘要不推进边界", async () => {
  for (const success of [false, true]) {
    const f = await fixture(); await f.submit(user("u1", "source")); await f.view();
    const parent: ContextMessage = { info: { id: "c1", role: "user", agent: "build", sessionID: "s1" }, parts: [{ type: "compaction", auto: false }] };
    const summary: ContextMessage = { info: { id: "summary", role: "assistant", agent: "compaction", parentID: "c1", sessionID: "s1", summary: true }, parts: [] };
    f.history.push(parent); await f.controller.compacting("s1");
    expect((await f.store.read("s1"))?.pendingCompaction?.control).toBe("c1");
    expect((await f.store.read("s1"))?.pendingCompaction?.summary).toBeUndefined();
    f.history.push(summary);
    Object.assign(summary.info ?? {}, success ? { finish: "stop", time: { completed: 1 } } : { error: { message: "failed" } });
    await f.controller.compacted("s1", policy);
    expect((await f.store.read("s1"))?.boundaries.length).toBe(success ? 1 : 0);
    await f.submit(user("u2", "new-source"));
    const view = await f.view([parent, summary, f.history.at(-1)!]);
    expect(reminded(view)).toEqual(success ? ["u2"] : []);
    expect(parent.info?.system).toBeUndefined();
  }
});

test("请求核验期间发布新策略后，旧实例不投影过期提醒，A 仍独立恢复", async () => {
  const f = await fixture(); await f.controller.configure(policy);
  await f.submit(user("u1", "source")); await f.view();
  const result = await f.compact("one"); await f.view([result.next]);
  const newer = f.create();
  const read = f.store.read.bind(f.store);
  let reads = 0;
  f.store.read = async sessionID => {
    const state = await read(sessionID);
    if (++reads === 2) await newer.configure({ fingerprint: "r2", text: "政策二" });
    return state;
  };
  const view = await f.view([result.next]);
  expect(reminded(view)).toEqual([]);
  expect(view[0].info?.system).toBe("source");
});

test("删除等待已经收到的首次登记写入，留下墓碑且不允许迟到事件复活", async () => {
  const f = await fixture();
  let release!: () => void;
  let entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  const get = f.client.session.get;
  f.client.session.get = async (input, options) => { entered(); await blocked; return get(input, options); };
  const submitting = f.controller.submitted({ sessionID: "s1" }, user("u1"), policy);
  await started;
  const removing = f.controller.removed("s1");
  release();
  await Promise.all([submitting, removing]);
  const state = await f.store.read("s1");
  expect(state?.suspended).toBe(true);
  expect(state?.sources).toEqual([]);
  await f.submit(user("u2"));
  expect((await f.store.read("s1"))?.sources).toEqual([]);
});

test("首次登记尚未落盘时收到撤回事件，后续请求保持暂停", async () => {
  const f = await fixture();
  const submitting = f.controller.submitted({ sessionID: "s1" }, user("u1", "source"), policy);
  const suspending = f.controller.suspended("s1");
  await Promise.all([submitting, suspending]);
  f.history.push(user("u1", "source"));
  expect((await f.store.read("s1"))?.suspended).toBe(true);
  expect(reminded(await f.view())).toEqual([]);
});

for (const lateAfterCompletion of [false, true]) test(`延迟保存的提交改变压缩前驱时不继承旧 system（完成后=${lateAfterCompletion}）`, async () => {
  const f = await fixture(); await f.submit(user("u1", "old-source")); await f.view();
  const late = user("u2", "new-source"); await f.submit(late, policy, false);
  const parent: ContextMessage = { info: { id: "c1", role: "user", agent: "build", sessionID: "s1" }, parts: [{ type: "compaction", auto: true }] };
  const summary: ContextMessage = { info: { id: "summary", role: "assistant", agent: "compaction", parentID: "c1", sessionID: "s1", summary: true, finish: "stop", time: { completed: 1 } }, parts: [] };
  f.history.push(parent, summary);
  if (!parent.info) throw new Error("fixture");
  await f.controller.autocontinue({ sessionID: "s1", agent: "build", message: parent.info, overflow: false });
  if (!lateAfterCompletion) f.history.splice(1, 0, structuredClone(late));
  const next = continuing("next"); f.history.push(next);
  await f.controller.compacted("s1", policy);
  if (lateAfterCompletion) {
    expect((await f.view([next]))[0].info?.system).toBe("old-source");
    f.history.splice(1, 0, structuredClone(late));
  } else expect((await f.store.read("s1"))?.boundaries).toHaveLength(0);
  const view = await f.view([next]);
  expect(view[0].info?.system).toBeUndefined();
  expect(reminded(view)).toEqual([]);
});
