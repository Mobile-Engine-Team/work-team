import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { preparePluginRuntimeSeed } from "../../apps/desktop/scripts/plugin-seed-runtime.mjs";
import { ensureOpencodePluginSeed } from "../../packages/mobilework-paths/opencode-seed.mjs";

test("真实 mobile-coder 在原生最小预置中离线加载工具与插件，首次及重载均不安装依赖", { timeout: 45000 }, async t => {
  const base = resolve(import.meta.dirname, "../../outputs/plugin-seed-live");
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, "case-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const seed = join(root, "seed");
  await preparePluginRuntimeSeed({ runtimeDir: import.meta.dirname, outDir: seed });
  assert.equal(existsSync(join(seed, "node_modules/effect")), false);
  assert.equal(existsSync(join(seed, "node_modules/@opencode-ai")), false);
  const workspace = join(root, "workspace"), project = join(workspace, ".mobile-coder"), global = join(root, "global");
  for (const dir of [project, global, join(root, "config/mobile-coder")]) {
    const result = await ensureOpencodePluginSeed({ dir, seedDir: seed });
    assert.equal(result.seeded, true, JSON.stringify(result));
  }
  await writeFile(join(workspace, ".mobilework-workspace"), "{}");
  await mkdir(join(project, "tools"));
  for (const [name, module] of [["root", "@mobile-coder/plugin"], ["native", "@mobile-coder/plugin/tool"]]) {
    await writeFile(join(project, `tools/${name}.ts`), `import { tool } from ${JSON.stringify(module)};
      export default tool({ description: '离线工具验收', args: { value: tool.schema.string().min(1) },
        execute: async ({value}) => ${JSON.stringify(name + ":")} + value });`);
  }
  const pluginFile = join(project, "native-plugin.ts");
  await writeFile(pluginFile, `import { tool } from '@mobile-coder/plugin/tool';
    export default async ({client}) => {
      if(typeof client.session.create !== 'function') throw new Error('引擎注入的客户端不可用');
      return { tool: { native_probe: tool({ description:'原生插件验收', args:{value:tool.schema.string()}, execute:async ({value})=>'plugin:'+value }) } };
    };`);
  await writeFile(join(project, "mobile-coder.jsonc"), JSON.stringify({ plugin: [pathToFileURL(pluginFile).href] }));
  const env = { ...process.env, MOBILEWORK_MC_SDK_COMPAT_CONFIG: "1", MOBILE_CODER_CONFIG_DIR: global,
    MOBILE_CODER_CONFIG_CONTENT: '{"plugin":[]}', MOBILE_CODER_TEST_HOME: join(root, "home"), MOBILE_CODER_LOG_ROOT: join(root, "logs"),
    MOBILE_CODER_DISABLE_DEFAULT_PLUGINS: "1", MOBILE_CODER_DISABLE_AUTOUPDATE: "1", MOBILE_CODER_DISABLE_MODELS_FETCH: "1",
  };
  delete env.MOBILE_CODER_CONFIG;
  for (const [key, folder] of Object.entries({ XDG_DATA_HOME: "data", XDG_CONFIG_HOME: "config", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state" })) env[key] = join(root, folder);
  const engine = resolve(import.meta.dirname, "node_modules/@mobile-coder/engine/src");
  const code = `
    import assert from 'node:assert/strict';
    const { BunProc } = await import(${JSON.stringify(join(engine, "bun/index.ts"))});
    let installs = 0, requests = 0;
    BunProc.run = async () => { installs++; throw new Error('验收禁止依赖安装'); };
    globalThis.fetch = async () => { requests++; throw new Error('验收禁止联网'); };
    const { Instance } = await import(${JSON.stringify(join(engine, "project/instance.ts"))});
    const { Config } = await import(${JSON.stringify(join(engine, "config/config.ts"))});
    const { ToolRegistry } = await import(${JSON.stringify(join(engine, "tool/registry.ts"))});
    const durations = [];
    for(let round=0; round<2; round++) {
      const start = performance.now();
      await Instance.provide({ directory:${JSON.stringify(workspace)}, fn:async () => {
        const { custom } = await ToolRegistry.state();
        await Config.waitForDependencies();
        for(const [id, prefix] of [['root','root:'], ['native','native:'], ['native_probe','plugin:']]) {
          const tool = custom.find(tool => tool.id === id); assert(tool, id);
          const ready = await tool.init();
          const args = ready.parameters.parse({value:'PASS'});
          let approvals = 0;
          const result = await ready.execute(args, { sessionID:'seed-session', messageID:'seed-message', agent:'test', abort:AbortSignal.timeout(10000), metadata:()=>{}, ask:async()=>{approvals++;} });
          assert.equal(result.output, prefix+'PASS'); assert.equal(approvals,1);
        }
      }});
      durations.push(Math.round(performance.now()-start));
      await Instance.disposeAll();
    }
    assert.equal(installs, 0, '不得把文件复制等待转移成首次联网安装');
    assert.equal(requests, 0, '离线加载不得需要网络');
    console.log('SEED_LIVE_OK '+JSON.stringify({durations,installs,requests})); process.exit(0);
  `;
  const result = spawnSync(process.env.MOBILEWORK_BUN_BIN || "bun", ["--preload", join(import.meta.dirname, "engine-config-preload.mjs"), "-e", code], {
    cwd: workspace, env, encoding: "utf8", windowsHide: true, timeout: 40000,
  });
  assert.equal(result.status, 0, result.error?.message || `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /SEED_LIVE_OK/);
  console.log(result.stdout.trim());
});
