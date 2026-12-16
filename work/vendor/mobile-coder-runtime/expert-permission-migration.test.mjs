import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

test("存量团队迁移后真实 SDK 正常档与 YOLO 均保留成员上限，重载后仍生效", { timeout: 45000 }, t => {
  const runtime = import.meta.dirname;
  const base = resolve(runtime, "../../outputs/expert-permission-sdk-tests");
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, "case-"));
  t.after(() => {
    assert.equal(dirname(root), base);
    rmSync(root, { recursive: true, force: true });
  });
  const home = join(root, "home"), workspace = join(root, "workspace"), global = join(root, "global");
  const packageDir = join(home, ".mobilework/experts/installed/review-team");
  const agents = join(packageDir, ".opencode/agents");
  for (const directory of [global, join(root, "config/mobile-coder")]) mkdirSync(join(directory, "node_modules/zod"), { recursive: true });
  mkdirSync(join(workspace, ".git"), { recursive: true });
  mkdirSync(agents, { recursive: true });
  writeFileSync(join(packageDir, "expert.json"), JSON.stringify({ slug: "review-team", type: "team", primary_agent: { id: "review-lead" }, subagents: [{ id: "review-worker" }] }));
  writeFileSync(join(agents, "review-lead.md"), '---\nmode: primary\npermission:\n  task:\n    "*": deny\n    review-worker: allow\n---\n主理人\n');
  writeFileSync(join(agents, "review-worker.md"), "---\nmode: subagent\nhidden: true\npermission: {task: deny}\n---\n成员\n");
  const env = { ...process.env,
    MOBILEWORK_MC_SDK_COMPAT_CONFIG: "1", MOBILE_CODER_CONFIG_DIR: global,
    MOBILE_CODER_CONFIG_CONTENT: '{"plugin":[]}', MOBILE_CODER_TEST_HOME: home, MOBILE_CODER_LOG_ROOT: join(root, "logs"),
    MOBILE_CODER_TEST_MANAGED_CONFIG_DIR: join(root, "enterprise"),
    MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_AUTOUPDATE: "1",
  };
  delete env.MOBILE_CODER_CONFIG;
  for (const [key, folder] of Object.entries({ XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state" })) env[key] = join(root, folder);
  const sdk = file => pathToFileURL(join(runtime, "node_modules/@mobile-coder/engine/src", file)).href;
  const reconcile = pathToFileURL(resolve(runtime, "../../apps/desktop/electron/mobilework/expert-reconcile.mjs")).href;
  const code = `
    import assert from 'node:assert/strict';
    const { reconcileExpertStore } = await import(${JSON.stringify(reconcile)});
    const { Instance } = await import(${JSON.stringify(sdk("project/instance.ts"))});
    const { Agent } = await import(${JSON.stringify(sdk("agent/agent.ts"))});
    const { Config } = await import(${JSON.stringify(sdk("config/config.ts"))});
    const { PermissionNext } = await import(${JSON.stringify(sdk("permission/next.ts"))});
    const { SubagentPolicy } = await import(${JSON.stringify(sdk("permission/subagent.ts"))});
    for (let iteration = 0; iteration < 2; iteration++) {
      const result = await reconcileExpertStore({ homeDir: ${JSON.stringify(home)}, opencodeConfigDir: ${JSON.stringify(global)} });
      assert.equal(result.ok, true, JSON.stringify(result.errors));
      if (iteration) assert.deepEqual(result.republished, []);
      await Instance.provide({ directory: ${JSON.stringify(workspace)}, fn: async () => {
        const leader = await Agent.get('review-lead'), worker = await Agent.get('review-worker'), general = await Agent.get('general');
        const config = await Config.get();
        assert.equal(config.permission.subagent['review-worker'], 'deny');
        assert.equal(config.agent['review-lead'].permission.task, undefined);
        for (const yolo of [false, true]) {
          const ruleset = [...PermissionNext.fromConfig({ subagent: { '*': 'allow' } }),
            ...(yolo ? PermissionNext.appendYoloRuntimeRules({ forbidNestedSubagent: false }) : [])];
          SubagentPolicy.assert({ caller: leader, target: worker, ruleset, child: false });
          assert.throws(() => SubagentPolicy.assert({ caller: leader, target: general, ruleset, child: false }), SubagentPolicy.DeniedError);
          assert.throws(() => SubagentPolicy.assert({ caller: leader, target: worker, ruleset, child: true }), SubagentPolicy.DeniedError);
        }
      }});
      await Instance.disposeAll();
    }
    console.log('MIGRATION_SDK_OK'); process.exit(0);
  `;
  const run = spawnSync(process.env.MOBILEWORK_BUN_BIN || "bun", ["--preload", join(runtime, "engine-config-preload.mjs"), "-e", code],
    { cwd: workspace, env, encoding: "utf8", windowsHide: true, timeout: 40000 });
  assert.equal(run.status, 0, run.error?.message || run.stderr || run.stdout);
  assert.match(run.stdout, /MIGRATION_SDK_OK/);
});
