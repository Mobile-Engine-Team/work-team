import { afterAll, expect, test } from "bun:test";
import type { Message } from "@mobile-coder/engine/session/message";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createSkillSnapshot, writeSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { syncMobileworkEnabledSkillsOverlay } from "@openwork/mobilework-paths";

// 只替换模型的网络应答，实例、会话循环、技能工具、权限与插件均使用真实引擎。
type ModelRequest = {
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function: { name: string; description: string } }>;
};
type Pending = { body: ModelRequest; answer: (value: Response) => void };
const requests: Pending[] = [];
let waiting: ((value: Pending) => void) | undefined;
const model = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
  const body: ModelRequest = await request.json();
  return new Promise<Response>(answer => {
    const pending = { body, answer };
    if (!body.tools?.some(item => item.function.name === "skill")) { respond(pending); return; }
    if (waiting) { const receive = waiting; waiting = undefined; receive(pending); }
    else requests.push(pending);
  });
} });
const nextRequest = () => requests.length
  ? Promise.resolve(requests.shift()!)
  : new Promise<Pending>(resolve => { waiting = resolve; });
let callID = 0;
function respond(pending: Pending, skill?: string) {
  const delta = skill
    ? { tool_calls: [{ index: 0, id: `call_${++callID}`, type: "function", function: { name: "skill", arguments: JSON.stringify({ name: skill }) } }] }
    : { content: "回归完成" };
  const chunk = (delta: unknown, finish_reason: string | null) => JSON.stringify({
    id: "completion", object: "chat.completion.chunk", created: 1, model: "regression",
    choices: [{ index: 0, delta, finish_reason }],
  });
  pending.answer(new Response(`data: ${chunk(delta, null)}\n\ndata: ${chunk({}, skill ? "tool_calls" : "stop")}\n\ndata: [DONE]\n\n`, {
    headers: { "content-type": "text/event-stream" },
  }));
}
const answer = respond;
const root = await mkdtemp(resolve(import.meta.dir, "../../outputs/skill-active-turn-"));
const workspace = join(root, "workspace"), otherWorkspace = join(root, "other-workspace"), pool = join(root, "skills"), overlay = join(root, "skills-enabled");
for (const directory of [workspace, pool, join(root, "global/node_modules/zod"), join(root, "config/mobile-coder/node_modules/zod"), ...[workspace, otherWorkspace].map(dir => join(dir, ".mobile-coder/node_modules/zod"))]) await mkdir(directory, { recursive: true });
const policyPlugin = join(root, "policy.ts");
await writeFile(policyPlugin, `import { createSkillPolicyPlugin } from ${JSON.stringify(resolve(import.meta.dir, "../../apps/server/src/mobilecoder-plugins/skill-policy-core.ts"))};\nexport default async () => createSkillPolicyPlugin();\n`);
Object.assign(process.env, {
  MOBILEWORK_SKILL_POLICY_PATH: join(root, "policy.json"),
  MOBILE_CODER_CONFIG_DIR: join(root, "global"),
  MOBILE_CODER_CONFIG_CONTENT: JSON.stringify({
    plugin: [pathToFileURL(policyPlugin).href], skills: { paths: [overlay] },
    model: "regression/regression", small_model: "regression/regression",
    provider: { regression: { npm: "@ai-sdk/openai-compatible", options: { apiKey: "local-test", baseURL: `http://127.0.0.1:${model.port}/v1` }, models: { regression: { name: "regression", limit: { context: 128000, output: 4096 } } } } },
  }),
  MOBILE_CODER_TEST_HOME: join(root, "home"), MOBILE_CODER_LOG_ROOT: join(root, "logs"),
  MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_AUTOUPDATE: "1", MOBILE_CODER_DISABLE_EXTERNAL_SKILLS: "1",
  XDG_DATA_HOME: join(root, "data"), XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"), XDG_STATE_HOME: join(root, "state"),
});
await writeFile(join(workspace, ".mobilework-workspace"), "{}");
await writeFile(join(otherWorkspace, ".mobilework-workspace"), "{}");
const { Instance } = await import("@mobile-coder/engine/project/instance");
const { Agent } = await import("@mobile-coder/engine/agent/agent");
const { Session } = await import("@mobile-coder/engine/session/index");
const { SessionRunner } = await import("@mobile-coder/engine/session/runner");
const { SessionStatus } = await import("@mobile-coder/engine/session/status");
const { SkillWatch } = await import("@mobile-coder/engine/skill/skill-watch");
const { PermissionNext } = await import("@mobile-coder/engine/permission/next");
const { Skill } = await import("@mobile-coder/engine/skill/skill");
const { SkillTool } = await import("@mobile-coder/engine/tool/skill");
await import("./skill-policy-runtime.mjs");
async function skill(id: string, body: string) {
  await mkdir(join(pool, id), { recursive: true });
  await writeFile(join(pool, id, "SKILL.md"), `---\nname: ${id}\ndescription: ${id} regression\n---\n${body}`);
}
async function publish(enabled: Record<string, boolean>) {
  const result = await syncMobileworkEnabledSkillsOverlay({ skillsDir: pool, overlayDir: overlay, enabledIds: Object.keys(enabled).filter(id => enabled[id]) });
  expect(result.ok).toBe(true);
  const snapshot = createSkillSnapshot(enabled);
  await writeSkillPolicy({ version: 1, desired: snapshot, published: snapshot });
}
afterAll(async () => {
  for (const pending of requests.splice(0)) answer(pending);
  await Instance.disposeAll();
  await SkillWatch.disposeGlobal();
  Agent.configureProjection(undefined);
  model.stop(true);
  await rm(root, { recursive: true, force: true });
});

test("真实运行轮内新增、改正文、禁用、卸载与恢复；跨工作区新会话立即生效，原会话不中断", async () => {
  await skill("regression-existing", "BODY_V1");
  await publish({ "regression-existing": true });
  await Instance.provide({ directory: workspace, fn: async () => {
    const session = await Session.create({ title: "真实运行轮回归" });
    let generations = 0;
    const identity = Instance.state(() => ++generations);
    const generation = identity();
    const run = SessionRunner.prompt({ sessionID: session.id, agent: "build", permissionMode: "yolo", parts: [{ type: "text", text: "技能热更新回归" }] });
    void run.catch(() => {});
    const first = await nextRequest();
    expect(SessionStatus.get(session.id).type).toBe("busy");
    expect(first.body.tools?.find(item => item.function.name === "skill")?.function.description).toContain("regression-existing");
    await skill("regression-new", "NEW_SKILL_BODY");
    await skill("regression-existing", "BODY_V2");
    await publish({ "regression-existing": true, "regression-new": true });
    const concurrent = Instance.provide({ directory: otherWorkspace, fn: async () => {
      const created = await Session.create({ title: "另一工作区新会话回归" });
      return SessionRunner.prompt({ sessionID: created.id, agent: "build", permissionMode: "yolo", parts: [{ type: "text", text: "新会话读取新技能" }] });
    } });
    void concurrent.catch(() => {});
    const newSessionRequest = await nextRequest();
    expect(newSessionRequest.body.tools?.find(item => item.function.name === "skill")?.function.description).toContain("regression-new");
    answer(newSessionRequest, "regression-existing");
    const newSessionFollowup = await nextRequest();
    expect(JSON.stringify(newSessionFollowup.body.messages)).toContain("BODY_V2");
    answer(newSessionFollowup);
    expect((await concurrent).info.error).toBeUndefined();
    expect(SessionStatus.get(session.id).type).toBe("busy");
    answer(first, "regression-existing");
    const second = await nextRequest();
    // 已经发出的模型步骤持有旧工具快照；下一步骤重新建立技能目录。
    expect(JSON.stringify(second.body.messages)).toContain("BODY_V1");
    expect(second.body.tools?.find(item => item.function.name === "skill")?.function.description).toContain("regression-new");
    answer(second, "regression-existing");
    const third = await nextRequest();
    expect(JSON.stringify(third.body.messages)).toContain("BODY_V2");
    await publish({ "regression-existing": false, "regression-new": true });
    answer(third, "regression-existing");
    const fourth = await nextRequest();
    expect(JSON.stringify(fourth.body.messages)).toContain("SKILL_DISABLED");
    expect(fourth.body.tools?.find(item => item.function.name === "skill")?.function.description).not.toContain("regression-existing");
    expect(JSON.stringify(fourth.body.messages)).not.toContain("BODY_V1");
    expect(JSON.stringify(fourth.body.messages)).not.toContain("BODY_V2");
    answer(fourth, "regression-new");
    const fifth = await nextRequest();
    expect(JSON.stringify(fifth.body.messages)).toContain("NEW_SKILL_BODY");
    await skill("regression-existing", "BODY_V3");
    await rm(join(pool, "regression-new"), { recursive: true });
    await publish({ "regression-existing": true, "regression-new": false });
    answer(fifth, "regression-new");
    const sixth = await nextRequest();
    expect(JSON.stringify(sixth.body.messages)).toContain("SKILL_DISABLED");
    expect(sixth.body.tools?.find(item => item.function.name === "skill")?.function.description).not.toContain("regression-new");
    expect(sixth.body.tools?.find(item => item.function.name === "skill")?.function.description).toContain("regression-existing");
    answer(sixth, "regression-existing");
    const seventh = await nextRequest();
    expect(JSON.stringify(seventh.body.messages)).toContain("BODY_V3");
    answer(seventh);
    const result = await run;
    expect(result.info.role).toBe("assistant");
    expect(result.info.error).toBeUndefined();
    expect(identity()).toBe(generation);
    expect(generations).toBe(1);
    expect(SessionStatus.get(session.id).type).toBe("idle");
  } });
}, 30000);

const message: Message.UserInfo = {
  id: "msg_test", sessionID: "ses_test", role: "user", time: { created: Date.now() },
  agent: "build", model: { providerID: "test", modelID: "test" },
};
test("同一实例和会话中启用、禁用、重新启用读取新策略，YOLO 不能绕过禁用", async () => {
  let generations = 0;
  const identity = Instance.state(() => ++generations);
  await skill("test-hot-skill", "version one");
  await Instance.provide({ directory: workspace, fn: async () => {
    const session = await Session.create({ title: "技能热更新回归" });
    const original = await Agent.get("build");
    const originalPermission = structuredClone(original.permission);
    const generation = identity();
    for (const enabled of [true, false, true]) {
      await publish({ "test-hot-skill": enabled });
      const agent = await Agent.project({ agent: original, message });
      const rules = SessionRunner.buildToolExecutionRuleset({ agent, session, permissionMode: "yolo" });
      expect(PermissionNext.evaluate("skill", "test-hot-skill", rules).action).toBe(enabled ? "allow" : "deny");
      const tool = await SkillTool.init({ agent, ruleset: rules });
      expect(tool.description.includes("test-hot-skill")).toBe(enabled);
      expect(identity()).toBe(generation);
      expect(original.permission).toEqual(originalPermission);
    }
    expect(generations).toBe(1);
  } });
});

test("文件发布后下一次请求立即读取新内容，不等待监听事件或释放实例", async () => {
  await Instance.provide({ directory: workspace, fn: async () => {
    const agent = await Agent.get("build");
    await Skill.all();
    await skill("test-hot-skill", "version two");
    await Agent.project({ agent, message });
    expect((await Skill.all()).find(item => item.name === "test-hot-skill")?.content).toContain("version two");
  } });
});
