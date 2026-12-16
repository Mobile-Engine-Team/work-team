import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse as yaml } from "yaml";
import { parse as jsonc } from "jsonc-parser";
import { migrateExpertPackagePermissions } from "./expert-permission-migration.mjs";
import { syncExpertPackageToStore } from "./expert-global-publish.mjs";
import { reconcileExpertStore } from "./expert-reconcile.mjs";
import { readExpertCatalog } from "./expert-catalog.mjs";

async function fixture(t) {
  const base = path.resolve(import.meta.dirname, "../../../../outputs/expert-permission-tests");
  await mkdir(base, { recursive: true });
  const home = await mkdtemp(path.join(base, "case-"));
  t.after(async () => {
    assert.equal(path.dirname(home), base);
    await rm(home, { recursive: true, force: true });
  });
  const packageDir = path.join(home, ".mobilework/experts/installed/review-team");
  const agent = path.join(packageDir, ".opencode/agents/review-lead.md");
  await mkdir(path.dirname(agent), { recursive: true });
  await writeFile(path.join(packageDir, "expert.json"), JSON.stringify({
    slug: "review-team", type: "team", primary_agent: { id: "review-lead" }, subagents: [{ id: "review-worker" }],
  }));
  await writeFile(agent, '---\nmode: primary\npermission:\n  task:\n    "*": deny\n    review-worker: allow\n  bash: ask\n---\n正文 task / task_id 不变\n');
  await writeFile(path.join(path.dirname(agent), "review-worker.md"), "---\nmode: subagent\nhidden: true\npermission: {task: deny}\n---\n成员\n");
  return { home, packageDir, agent };
}

test("旧成员规则、JSONC 和 manifest 同步迁移，保留规则顺序、注释和正文，重复执行零写入", async t => {
  const { packageDir, agent } = await fixture(t);
  const manifest = path.join(packageDir, "expert.json");
  const original = JSON.parse(await readFile(manifest, "utf8"));
  original.primary_agent.permission = { task: { "*": "deny", "review-worker": "allow" } };
  original.subagents[0].permission = { task: "deny" };
  original.metadata = { permission: { task: "业务权限" } };
  await writeFile(manifest, JSON.stringify(original));
  const config = path.join(packageDir, "opencode.jsonc");
  await writeFile(config, '// 保留配置注释\n{"agent":{"review-lead":{"permission":{"task":{"*":"deny","review-worker":"allow"},"bash":"ask"}}},"metadata":{"task":"业务值","permission":{"task":"业务权限"}}}\n');
  const changed = await migrateExpertPackagePermissions(packageDir, ["review-lead", "review-worker"]);
  assert.equal(changed.length, 4);
  const content = await readFile(agent, "utf8");
  const parsed = yaml(content.split("---")[1]);
  assert.deepEqual(Object.entries(parsed.permission.subagent), [["*", "deny"], ["review-worker", "allow"]]);
  assert.equal(parsed.permission.task, undefined);
  assert.equal(parsed.permission.bash, "ask");
  assert.ok(content.endsWith("---\n正文 task / task_id 不变\n"));
  const configText = await readFile(config, "utf8");
  assert.ok(configText.startsWith("// 保留配置注释\n"));
  assert.equal(jsonc(configText).agent["review-lead"].permission.subagent["review-worker"], "allow");
  assert.equal(jsonc(configText).metadata.task, "业务值");
  assert.equal(jsonc(configText).metadata.permission.task, "业务权限");
  assert.equal(JSON.parse(await readFile(manifest, "utf8")).primary_agent.permission.subagent["*"], "deny");
  assert.equal(JSON.parse(await readFile(manifest, "utf8")).subagents[0].permission.subagent, "deny");
  assert.equal(JSON.parse(await readFile(manifest, "utf8")).metadata.permission.task, "业务权限");
  const before = await stat(agent);
  assert.deepEqual(await migrateExpertPackagePermissions(packageDir, ["review-lead", "review-worker"]), []);
  assert.equal((await stat(agent)).mtimeMs, before.mtimeMs);
});

test("双键共存以新键为准，旧成员 allow 不得扩大范围；CRLF 与正文保留", async t => {
  const { packageDir, agent } = await fixture(t);
  await writeFile(agent, '---\r\npermission:\r\n  task: {"*": allow}\r\n  subagent: {"*": deny, review-worker: allow}\r\n---\r\n正文\r\n');
  const config = path.join(packageDir, "opencode.json");
  await writeFile(config, JSON.stringify({ agent: {
    a: { permission: { task: { "*": "allow" }, subagent: { "*": "deny" } } },
    b: { permission: { task: "allow", subagent: "deny" } },
  } }));
  await migrateExpertPackagePermissions(packageDir, ["review-lead"]);
  const content = await readFile(agent, "utf8");
  assert.equal(content.replace(/\r\n/g, "").includes("\n"), false);
  const permission = yaml(content.split("---")[1]).permission;
  assert.deepEqual(permission, { subagent: { "*": "deny", "review-worker": "allow" } });
  assert.ok(content.endsWith("---\r\n正文\r\n"));
  assert.deepEqual(JSON.parse(await readFile(config, "utf8")).agent.a.permission, { subagent: { "*": "deny" } });
  assert.deepEqual(JSON.parse(await readFile(config, "utf8")).agent.b.permission, { subagent: "deny" });
});

test("YAML 权限锚点共享同一规则；重复键或损坏 JSON 拒绝迁移且不写任何文件", async t => {
  const { packageDir, agent } = await fixture(t);
  await writeFile(agent, '---\npolicy: &members {task: {"*": deny, review-worker: allow}}\npermission: *members\n---\n正文\n');
  await migrateExpertPackagePermissions(packageDir, ["review-lead"]);
  assert.equal(yaml((await readFile(agent, "utf8")).split("---")[1]).permission.subagent["review-worker"], "allow");
  const invalid = '---\npermission: {task: deny, task: allow}\n---\n正文\n';
  await writeFile(agent, invalid);
  await assert.rejects(migrateExpertPackagePermissions(packageDir, ["review-lead"]), /无效 YAML/);
  assert.equal(await readFile(agent, "utf8"), invalid);
  await writeFile(path.join(packageDir, "opencode.json"), "{broken");
  await assert.rejects(migrateExpertPackagePermissions(packageDir, ["review-worker"]), /无效 JSON/);
  assert.ok((await readFile(path.join(path.dirname(agent), "review-worker.md"), "utf8")).includes("task: deny"));
});

test("不穿过包内目录链接修改外部文件", async t => {
  const { home, packageDir } = await fixture(t);
  const outside = path.join(home, "outside");
  await mkdir(outside);
  const linked = path.join(home, "linked-package");
  await mkdir(linked);
  await symlink(outside, path.join(linked, ".opencode"), process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(migrateExpertPackagePermissions(linked, ["review-lead"]), /不能穿过链接/);
  await assert.rejects(migrateExpertPackagePermissions(packageDir, ["../outside"]));
});

test("已索引且副本一致的旧包也会迁移；源、池、索引收敛，二次启动不重复发布", async t => {
  const { home, packageDir, agent } = await fixture(t);
  const first = await reconcileExpertStore({ homeDir: home });
  assert.equal(first.ok, true);
  const pool = path.join(home, ".mobilework/skills-activated/agents/review-lead.md");
  assert.equal(await readFile(pool, "utf8"), await readFile(agent, "utf8"));
  const initial = await readExpertCatalog({ homeDir: home });
  const second = await reconcileExpertStore({ homeDir: home });
  assert.equal(second.ok, true);
  assert.deepEqual(second.republished, []);
  assert.equal((await readExpertCatalog({ homeDir: home })).entries["installed:review-team"].packageRevision, initial.entries["installed:review-team"].packageRevision);
  // 模拟升级前已有索引与完全相同的旧池文件，不能仅靠 drift 才触发迁移。
  const old = (await readFile(agent, "utf8")).replace("subagent:", "task:");
  await writeFile(agent, old);
  await writeFile(pool, old);
  const upgraded = await reconcileExpertStore({ homeDir: home });
  assert.equal(upgraded.ok, true);
  assert.ok(upgraded.republished.includes("review-lead.md"));
  assert.equal(await readFile(pool, "utf8"), await readFile(agent, "utf8"));
  assert.equal(yaml((await readFile(pool, "utf8")).split("---")[1]).permission.subagent["review-worker"], "allow");
});

test("从旧缓存重新安装发布前迁移，损坏包不发布且不妨碍其他包对账", async t => {
  const { home, packageDir, agent } = await fixture(t);
  const cachedAgent = await readFile(agent, "utf8");
  const installed = await syncExpertPackageToStore({ kind: "installed", slug: "review-team", packageDir, homeDir: home });
  assert.equal(installed.ok, true);
  assert.equal(yaml((await readFile(agent, "utf8")).split("---")[1]).permission.subagent["*"], "deny");
  const pool = path.join(home, ".mobilework/skills-activated/agents/review-lead.md");
  const previous = await readFile(pool, "utf8");
  await writeFile(agent, cachedAgent);
  const repeated = await syncExpertPackageToStore({ kind: "installed", slug: "review-team", packageDir, homeDir: home });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.action, "unchanged");
  await writeFile(agent, "---\npermission: [broken\n---\n");
  const healthy = path.join(home, ".mobilework/experts/preset/healthy");
  await mkdir(path.join(healthy, ".opencode/agents"), { recursive: true });
  await writeFile(path.join(healthy, "expert.json"), JSON.stringify({ slug: "healthy", type: "expert", agent: { id: "healthy-lead" } }));
  await writeFile(path.join(healthy, ".opencode/agents/healthy-lead.md"), "---\npermission: {task: deny}\n---\n健康包\n");
  const failed = await reconcileExpertStore({ homeDir: home });
  assert.equal(failed.ok, false);
  assert.equal(failed.errors[0].action, "migrate-permissions");
  assert.equal(await readFile(pool, "utf8"), previous);
  assert.ok(failed.adopted.includes("preset:healthy"));
});
