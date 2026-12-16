import { afterEach, expect, test } from "bun:test";
import { readSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { skillHotUpdateFixture as fixture, cleanupSkillHotUpdates } from "./test-skill-hot-update.js";

afterEach(cleanupSkillHotUpdates);

// 原发送前门禁用例迁移到真实 HTTP 发送边界：普通消息、其他技能和当前引用都不补做全局发布。
test.each([
  { parts: [{ type: "text", text: "你好" }] },
  { parts: [{ type: "text", text: "执行任务" }], system: "优先使用 [skill demo]" },
  { parts: [{ type: "text", text: "Load [skill demo]" }] },
])("技能发现接口不可用也不阻塞普通、自动化或显式引用消息：%j", async body => {
  const f = await fixture(); await f.install("demo");
  expect((await f.save({ demo: true })).status).toBe(200);
  const policy = await readSkillPolicy();
  expect((await f.send(body)).status).toBe(204);
  expect(f.prompts).toHaveLength(1);
  expect(f.requests).not.toContain("/skill"); expect(f.requests).not.toContain("/config"); expect(f.requests).not.toContain("/instance/dispose");
  expect(await readSkillPolicy()).toEqual(policy);
});


test.each(["你好", "Load [skill demo]", "Load [skill missing]"])("失败的技能发布不阻塞后续发送：%s", async text => {
  const f = await fixture(); await f.install("demo");
  expect((await f.save({ demo: true })).status).toBe(200);
  expect((await f.save({ demo: true, missing: true })).status).toBe(409);
  const policy = await readSkillPolicy();
  expect((await f.send({ parts: [{ type: "text", text }] })).status).toBe(204);
  expect(f.prompts).toHaveLength(1);
  expect(await readSkillPolicy()).toEqual(policy);
  expect(f.requests).not.toContain("/instance/dispose");
});
