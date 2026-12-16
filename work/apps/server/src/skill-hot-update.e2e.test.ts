import { afterEach, expect, test } from "bun:test";
import { readSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { skillHotUpdateFixture as fixture, cleanupSkillHotUpdates } from "./test-skill-hot-update.js";

afterEach(cleanupSkillHotUpdates);

test("忙碌工作区中启用和禁用即时发布，不查引擎状态、不释放目录、保留安装文件", async () => {
  const f = await fixture(); await f.install("demo");
  for (const enabled of [true, false, true]) {
    const response = await f.save({ demo: enabled });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ application: { state: "applied", pendingSkillIds: [] } });
    expect((await readSkillPolicy())?.published?.enabled.demo).toBe(enabled);
    expect(await Bun.file(join(f.overlay, "demo/SKILL.md")).exists()).toBe(enabled);
  }
  expect(await readFile(join(f.pool, "demo/SKILL.md"), "utf8")).toContain("正文");
  expect(f.requests).toEqual([]);
});

test("发布失败直接返回，普通消息继续发送且不会重试失败的技能发布", async () => {
  const f = await fixture(); await f.install("demo");
  expect((await f.save({ demo: true })).status).toBe(200);
  expect((await f.save({ demo: true, missing: true })).status).toBe(409);
  const policy = await readSkillPolicy();
  expect(policy?.published?.enabled).toEqual({ demo: true });
  expect((await f.send({ parts: [{ type: "text", text: "你好" }] })).status).toBe(204);
  expect(await readSkillPolicy()).toEqual(policy);
});

test("分类目录和存量小写入口可热发布，覆盖层仍指向真实技能包", async () => {
  const f = await fixture(); const directory = await f.install("nested", "office/deep", "skill.md");
  expect((await f.save({ nested: true })).status).toBe(200);
  expect(await realpath(join(f.overlay, "nested"))).toBe(await realpath(directory));
  expect(await readFile(join(directory, "SKILL.md"), "utf8")).toContain("正文");
  expect(f.requests).toEqual([]);
});

test("技能失败重试入口按账号发布，无需选择工作区也不触发重载", async () => {
  const f = await fixture();
  expect((await f.save({ demo: true })).status).toBe(409);
  await f.install("demo");
  const retry = await f.call("/runtime-config/skills/apply", {});
  expect(retry.status).toBe(200);
  expect(await retry.json()).toMatchObject({ state: "applied", pendingSkillIds: [] });
  expect(f.requests).toEqual([]);
});

test("两个工作区同时修改不同技能不会覆盖；连续启停与普通消息并发仍不重载", async () => {
  const f = await fixture();
  await f.install("alpha"); await f.install("beta");
  const responses = await Promise.all([
    f.call("/workspace/one/runtime-config/skills", { enabled: { alpha: true } }, "PATCH"),
    f.call("/workspace/two/runtime-config/skills", { enabled: { beta: true } }, "PATCH"),
  ]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  expect((await readSkillPolicy())?.published?.enabled).toEqual({ alpha: true, beta: true });
  for (const enabled of [false, true, false, true]) {
    const [update, prompt] = await Promise.all([
      f.call("/workspace/two/runtime-config/skills", { enabled: { alpha: enabled } }, "PATCH"),
      f.send({ parts: [{ type: "text", text: "你好" }] }),
    ]);
    expect(update.status).toBe(200); expect(prompt.status).toBe(204);
    expect((await readSkillPolicy())?.published?.enabled).toEqual({ alpha: enabled, beta: true });
  }
  expect(f.prompts).toHaveLength(4);
  expect(f.requests.every(path => path.endsWith("/prompt_async"))).toBe(true);
});

test("安装目录整体替换后仍可发布；卸载再安装保持关闭，资源更新不丢失", async () => {
  const f = await fixture(); const directory = await f.install("replaceable");
  expect((await f.save({ replaceable: true })).status).toBe(200);
  const stage = join(f.root, "staged/replaceable");
  await mkdir(join(stage, "references"), { recursive: true });
  await writeFile(join(stage, "skill.md"), "---\nname: replaceable\ndescription: Updated\n---\n新版正文");
  await writeFile(join(stage, "references/data.txt"), "新版资料");
  await rename(directory, join(f.root, "previous"));
  await rename(stage, directory);
  expect((await f.call("/runtime-config/skills/apply", {})).status).toBe(200);
  expect(await readdir(directory)).toContain("SKILL.md");
  expect(await readFile(join(f.overlay, "replaceable/SKILL.md"), "utf8")).toContain("新版正文");
  expect(await readFile(join(f.overlay, "replaceable/references/data.txt"), "utf8")).toBe("新版资料");
  expect((await f.save({ replaceable: false })).status).toBe(200);
  await rm(directory, { recursive: true });
  await f.install("replaceable");
  expect((await f.call("/runtime-config/skills/apply", {})).status).toBe(200);
  expect((await readSkillPolicy())?.published?.enabled.replaceable).toBe(false);
  expect(await Bun.file(join(f.overlay, "replaceable/SKILL.md")).exists()).toBe(false);
  expect(f.requests).toEqual([]);
});

test("同名技能迁入分类目录后修复旧链接，不把仍存在的链接名误报为已生效", async () => {
  const f = await fixture(); const directory = await f.install("moving");
  expect((await f.save({ moving: true })).status).toBe(200);
  const category = join(f.pool, "office");
  await mkdir(category);
  await rename(directory, join(category, "moving"));
  expect((await f.call("/runtime-config/skills/apply", {})).status).toBe(200);
  expect(await realpath(join(f.overlay, "moving"))).toBe(await realpath(join(category, "moving")));
  expect(f.requests).toEqual([]);
});


test("没有渲染层参与的安装、更新和卸载由既有监听发布，关闭状态保留", async () => {
  const f = await fixture();
  // 让既有目录监听完成初始基线；下文不调用保存或应用接口触发安装和卸载。
  await Bun.sleep(100);
  const directory = await f.install("external");
  async function published(enabled: boolean) {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      if ((await readSkillPolicy())?.published?.enabled.external === enabled) return;
      await Bun.sleep(20);
    }
    throw new Error("文件变化未发布");
  }
  await published(true);
  expect((await f.save({ external: false })).status).toBe(200);
  await writeFile(join(directory, "SKILL.md"), "---\nname: external\ndescription: Updated\n---\n更新正文");
  await Bun.sleep(900);
  expect((await readSkillPolicy())?.published?.enabled.external).toBe(false);
  expect((await f.save({ external: true })).status).toBe(200);
  await rm(directory, { recursive: true });
  await published(false);
  expect(await Bun.file(join(f.overlay, "external/SKILL.md")).exists()).toBe(false);
  expect(f.requests).toEqual([]);
}, 8000);
