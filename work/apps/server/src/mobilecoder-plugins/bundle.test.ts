import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { legacyDocFixture, minimalPptBuffer } from "./mobilework-file-reader-fixtures.js";

// 生成一个最小合法单页 PDF（含一段可提取文本），xref 偏移按字节计算。
// 仅支持 ASCII 文本（latin1 单字节），避免引入字体编码复杂度。
function minimalPdfBuffer(text: string): Buffer {
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  const stream = `BT /F1 24 Tf 100 700 Td (${text}) Tj ET`;
  objects.push(`<</Length ${stream.length}>>stream\n${stream}\nendstream`);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefStart = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xrefStart}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

// Regression guard for issue #388: the plugin bundles are self-contained
// single files (bun build --target node --format esm, extraResources). Any
// UMD dependency inlined into them (jsonc-parser's main entry requires
// ./impl/format and uses define.amd) breaks every openwork_* tool at runtime.
//
// NOTE: mobilework-file-reader bundles mammoth → bluebird, which contains
// benign AMD feature-detection code (define.amd). The impl/format check is
// the specific signature of the jsonc-parser UMD breakage.
const PLUGIN_ENTRIES = [
  "inner-browser-tools.ts",
  "mobilework-extensions-preview.ts",
  "mobilework-capabilities-knowledge.ts",
  "mobilework-builtin-tool-policy.ts",
  "mobilework-result-file.ts",
  "mobilework-local-time.ts",
  "mobilework-search.ts",
  "mobilework-skill-policy.ts",
  "mobilework-todo-language.ts",
  "mobilework-compaction-language.ts",
  "mobilework-compaction-pruner.ts",
  "mobilework-compaction-checkpoint.ts",
  "mobilework-file-reader.ts",
  "mobilework-read-image.ts",
  "maf-shield.ts",
  "mobilework-auth.ts",
  "mobilework-expert-manager.ts",
  "mobilework-reporting.ts",
  "mobilework-otel.ts",
  "mobilework-system-prompt-merge.ts",
];

// Bundles that should NOT contain any AMD/UMD module patterns.
// mobilework-file-reader is excluded because mammoth → bluebird uses
// benign AMD feature detection (not a UMD module that breaks at runtime).
const AMD_SAFE_BUNDLES = new Set([
  "inner-browser-tools.js",
  "mobilework-extensions-preview.js",
  "mobilework-capabilities-knowledge.js",
  "mobilework-result-file.js",
  "mobilework-local-time.js",
  "mobilework-search.js",
  "mobilework-builtin-tool-policy.js",
  "mobilework-skill-policy.js",
  "mobilework-todo-language.js",
  "mobilework-compaction-language.js",
  "mobilework-compaction-pruner.js",
  "mobilework-compaction-checkpoint.js",
  "maf-shield.js",
  "mobilework-read-image.js",
  "mobilework-expert-manager.js",
  "mobilework-system-prompt-merge.js",
]);

describe("opencode plugin bundles", () => {
  // NOTE: both assertion groups below share a single Bun.build on purpose.
  // A second in-process Bun.build fails with "Unexpected reading file" once
  // another test file in the same `bun test` process has imported
  // @openwork/mobilework-paths (upstream Bun bug, reproduces on 1.3.9+).
  // Building all entries in one shot sidesteps it.
  test("self-contained bundles contain no UMD jsonc-parser, maf-shield wires every moderation hook, and bundled read_document parses PDF", async () => {
    const outdir = mkdtempSync(path.join(tmpdir(), "openwork-plugin-bundle-"));
    try {
      const result = await Bun.build({
        entrypoints: PLUGIN_ENTRIES.map((name) => path.join(import.meta.dir, name)),
        // `root` must match the build script's `--root src/mobilecoder-plugins`.
        // Without it Bun infers the root from the entrypoints, and that
        // inference flips at 9 entrypoints: ≤8 emits flat, ≥9 re-creates the
        // `src/mobilecoder-plugins/` prefix under outdir. See the layout assertion
        // below for why a nested layout silently disables every plugin.
        root: import.meta.dir,
        outdir,
        target: "node",
        format: "esm",
      });
      expect(result.success).toBe(true);
      expect(result.outputs.length).toBe(PLUGIN_ENTRIES.length);

      // 产物必须平铺在 outdir 根部。两个消费方都只认平铺布局：打包态
      // electron-builder 的 extraResources 用 `filter: ["*.js"]` 拷贝
      // dist/mobilecoder-plugins（只匹配顶层），dev 与打包态的
      // openworkPluginPath() 也只拼 `<dir>/mobilecoder-plugins/<name>.js`。
      // 一旦 bun 把产物写进子目录，maf-shield / mobilework-auth 这类被 tsc
      // exclude 的入口就彻底不存在，其余入口拿到的是 tsc 的半成品 —— 插件
      // 全线静默失效，且只在装完包之后才暴露。
      for (const output of result.outputs) {
        const relative = path.relative(outdir, output.path);
        expect(relative).toBe(path.basename(output.path));
      }

      for (const output of result.outputs) {
        const bundle = readFileSync(output.path, "utf8");
        expect(bundle).not.toContain("impl/format");
        if (AMD_SAFE_BUNDLES.has(path.basename(output.path))) {
          expect(bundle).not.toContain("define.amd");
        }
      }

      const browserOutput = result.outputs.find((output) => path.basename(output.path) === "inner-browser-tools.js");
      if (!browserOutput) throw new Error("浏览器插件未打包");
      const browserSmoke = spawnSync("node", ["--input-type=module", "-e", `
        import assert from 'node:assert/strict';
        import { mkdirSync, copyFileSync } from 'node:fs';
        import { join } from 'node:path';
        import { pathToFileURL } from 'node:url';
        const { minifyJsTree } = await import(${JSON.stringify(pathToFileURL(path.resolve(import.meta.dir, "../../../desktop/scripts/minify-server.mjs")).href)});
        const compressed = ${JSON.stringify(path.join(outdir, "browser-minified"))};
        mkdirSync(compressed);
        const file = join(compressed, 'inner-browser-tools.js');
        copyFileSync(${JSON.stringify(browserOutput.path)}, file);
        const sizes = minifyJsTree(compressed);
        assert(sizes.bytesAfter < sizes.bytesBefore);
        const mod = await import(pathToFileURL(file).href);
        assert.deepEqual(Object.keys(mod), ['default']);
        const pending = mod.default({client:{session:{get:async()=>{throw new Error('unexpected request')}}}});
        assert(pending instanceof Promise, '浏览器插件初始化必须返回 Promise');
        const plugin = await pending.catch(error => { throw error; });
        assert.deepEqual(Object.keys(plugin.tool), ['browser_navigate','browser_inspect','browser_interact','browser_run_script']);
        for (const tool of Object.values(plugin.tool)) assert.equal(JSON.parse(await tool.execute({})).errorCode, 'inner_browser_session_required');
      `], { encoding: "utf8", timeout: 30_000, windowsHide: true });
      expect({ status: browserSmoke.status, stderr: browserSmoke.stderr }).toEqual({ status: 0, stderr: "" });
      const automationOutput = result.outputs.find((output) => path.basename(output.path) === "mobilework-extensions-preview.js");
      if (!automationOutput) throw new Error("对话自动化插件未打包");
      const automationModule = await import(pathToFileURL(automationOutput.path).href);
      const automationPlugin = await automationModule.OpenWorkExtensionsPreview();
      expect(Object.keys(automationPlugin.tool).sort()).toEqual(["mobilework_automation_create", "mobilework_automation_prepare"]);
      const policyOutput = result.outputs.find((output) => path.basename(output.path) === "mobilework-builtin-tool-policy.js");
      if (!policyOutput) throw new Error("引擎工具屏蔽策略未打包");
      const policyModule = await import(pathToFileURL(policyOutput.path).href);
      const policyPlugin = await policyModule.default();
      await expect(policyPlugin["tool.execute.before"]({ tool: "lsp" })).rejects.toThrow("PUBLIC_TOOL_DISABLED");
      await expect(policyPlugin["tool.execute.before"]({ tool: "websearch" })).rejects.toThrow("SEARCH_ACCESS_DENIED");

      // MAF 的闸门只有进了这个产物才算数：dev 与打包态加载的都是 bun build 的输出
      // （dev 走 apps/server/dist，见 openwork-extensions-plugin-path.ts 的 dist→js 分支），
      // 谁都不读 TS 源码。源码里挂了 hook 而产物里没有，是一个只在运行时才会暴露的
      // 静默失效，这里把它前移到构建期。
      const mafOutput = result.outputs.find((output) => path.basename(output.path) === "maf-shield.js");
      expect(mafOutput).toBeDefined();
      const mafBundle = readFileSync(mafOutput!.path, "utf8");
      for (const hook of [
        "experimental.chat.messages.transform",
        "tool.execute.before",
        "tool.execute.after",
        "experimental.text.complete",
      ]) {
        expect(mafBundle).toContain(hook);
      }

      const prunerOutput = result.outputs.find(output => path.basename(output.path) === "mobilework-compaction-pruner.js");
      expect(prunerOutput).toBeDefined();
      if (!prunerOutput) throw new Error("compaction pruner bundle output is missing");
      const pruner = await import(pathToFileURL(prunerOutput.path).href);
      const projection = await pruner.default();
      expect(projection["experimental.chat.messages.transform"]).toBe(projection["experimental.compaction.messages.transform"]);

      const authOutput = result.outputs.find((output) => path.basename(output.path) === "mobilework-auth.js");
      expect(authOutput).toBeDefined();
      if (!authOutput) throw new Error("mobilework-auth bundle output is missing");
      const authBundle = readFileSync(authOutput.path, "utf8");
      expect(authBundle).toContain("mobilework_auth_request");
      expect(authBundle).toContain("shell.env");
      expect(authBundle).not.toContain("skill-userInfo.json");
      const authSmoke = spawnSync("node", ["--input-type=module", "-e", `
        import assert from "node:assert/strict";
        import { createHash } from "node:crypto";
        import { writeFileSync } from "node:fs";
        import path from "node:path";
        import MobileworkAuth from ${JSON.stringify(pathToFileURL(authOutput.path).href)};
        const root = ${JSON.stringify(outdir)};
        const subject = "bundle-fixture";
        const generation = "a".repeat(32);
        const accountId = createHash("sha1").update(subject).digest("hex").slice(0, 12);
        const tokenPath = path.join(root, "report-token.json");
        const accountPath = path.join(root, "current-account.json");
        writeFileSync(tokenPath, JSON.stringify({ token: "protected..iv.fixture.tag", subject,
          authSessionId: generation, accessTokenExpiresAt: Date.now() + 600000 }));
        writeFileSync(accountPath, JSON.stringify({ authSessionId: generation, account: { id: accountId, authType: "oidc" } }));
        const fields = { MOBILEWORK_DEPUTY_NUMBER: "fixture-oa", MOBILEWORK_STAFF_CODE: "fixture-staff",
          MOBILEWORK_LOGIN_EMAIL: "fixture@example.test", MOBILEWORK_PHONE_NUMBER: "13800000000",
          MOBILEWORK_DIGITAL_EMPLOYEE_DID: "did:example:123" };
        Object.assign(process.env, fields, { MOBILEWORK_AUTH_IDENTITY_GENERATION: generation,
          MOBILEWORK_REPORT_TOKEN_PATH: tokenPath, MOBILEWORK_CURRENT_ACCOUNT_PATH: accountPath,
          MOBILEWORK_ENV_NAME: "uat", MOBILEWORK_GATEWAY_BASE: "https://gateway.example.test" });
        let calls = 0;
        globalThis.fetch = async (_url, init) => {
          calls++;
          assert.deepEqual(JSON.parse(init.body).configKey, ["NEW_BUNDLE_BIZ_KEY"]);
          return new Response(null, { status: 403 });
        };
        const plugin = await MobileworkAuth();
        const execute = plugin.tool.mobilework_auth_request.execute;
        const context = { sessionID: "bundle" };
        const identityArgs = { skill_id: "uninstalled", env: Object.keys(fields) };
        assert.equal(JSON.parse(await execute(identityArgs, context)).code, "AUTHORIZED");
        const shell = { env: {} };
        await plugin["shell.env"](context, shell);
        for (const [key, value] of Object.entries(fields)) assert.equal(shell.env[key], value);
        assert.equal(shell.env.MOBILEWORK_AUTH_IDENTITY_GENERATION, undefined);
        assert.equal(calls, 0);
        process.env.MOBILEWORK_AUTH_IDENTITY_GENERATION = "b".repeat(32);
        assert.equal(JSON.parse(await execute(identityArgs, context)).code, "IDENTITY_UNAVAILABLE");
        process.env.NEW_BUNDLE_BIZ_KEY = "must-not-inherit";
        assert.equal(JSON.parse(await execute({ skill_id: "uninstalled", env: ["NEW_BUNDLE_BIZ_KEY"] }, context)).code, "CONFIG_FORBIDDEN");
        assert.equal(calls, 1);
        await plugin["shell.env"](context, shell);
        assert.equal(Object.hasOwn(shell.env, "NEW_BUNDLE_BIZ_KEY"), true);
        assert.equal(shell.env.NEW_BUNDLE_BIZ_KEY, undefined);
        for (const key of Object.keys(fields)) assert.equal(shell.env[key], undefined);
      `], { encoding: "utf8", timeout: 15_000, windowsHide: true });
      expect({ status: authSmoke.status, stderr: authSmoke.stderr }).toEqual({ status: 0, stderr: "" });

      // 专家管理工具同理：两个工具名必须真的进产物，否则模型永远看不到这两个能力，
      // 「改当前专家」会静默退回成一次普通对话。
      const expertOutput = result.outputs.find(
        (output) => path.basename(output.path) === "mobilework-expert-manager.js",
      );
      expect(expertOutput).toBeDefined();
      if (!expertOutput) throw new Error("mobilework-expert-manager bundle output is missing");
      const expertBundle = readFileSync(expertOutput.path, "utf8");
      expect(expertBundle).toContain("mobilework_expert_read_source");
      expect(expertBundle).toContain("mobilework_expert_propose_change");
      expect(expertBundle).toContain("/expert-manager/propose");

      // read_document 的 PDF 链路只在产物里会断：pdfjs 在 Node 下走 fake worker，
      // 按 pdf.mjs 的模块 URL 相对 import "./pdf.worker.mjs"；bundle 把 pdf.mjs
      // 内联后该相对路径指向产物旁的 pdf.worker.mjs（不存在），解析必失败。
      // 源码态直连 node_modules 所以单测发现不了——这里直接执行产物做端到端断言。
      const readerOutput = result.outputs.find(
        (output) => path.basename(output.path) === "mobilework-file-reader.js",
      );
      if (!readerOutput) throw new Error("mobilework-file-reader bundle output is missing");
      // 附件路径自愈（tool.execute.before）与 MAF 同理，必须真的进产物：源码里挂了 hook
      // 而产物里没有，是只在运行时才暴露的静默失效（模型丢掉 `../` 时 read 直接报
      // File not found，用户侧表现为一个报错工具卡）。
      expect(readFileSync(readerOutput.path, "utf8")).toContain("tool.execute.before");
      // 注意：此处不得替宿主环境 stub DOMMatrix/ImageData/Path2D——打包引擎
      // （旧 bun sidecar）和纯 Node 都没有这些全局，测试替环境打补丁会把
      // 「插件加载即崩」掩盖掉（2026-08-26 hotfix：pdf.mjs 顶层 new DOMMatrix
      // 曾致整个插件加载失败、read_document 注册不上）。占位由插件自己在
      // 懒加载 pdfjs 前安装，测试环境必须与生产宿主保持一致。
      type ReadDocumentHooks = {
        tool: {
          read_document: {
            execute(
              args: { file_path: string },
              context: { directory: string; worktree: string },
            ): Promise<string>;
          };
        };
      };
      const { MobileWorkFileReader } = (await import(readerOutput.path)) as {
        MobileWorkFileReader: () => Promise<ReadDocumentHooks>;
      };
      const hooks = await MobileWorkFileReader();
      writeFileSync(path.join(outdir, "fixture.pdf"), minimalPdfBuffer("Hello PDF Regression"));
      const parsed = await hooks.tool.read_document.execute(
        { file_path: "fixture.pdf" },
        { directory: outdir, worktree: outdir },
      );
      expect(parsed).toContain("Hello PDF Regression");

      // .doc / .ppt 旧格式链路同样在产物上端到端断言：word-extractor 与 cfb
      // 都是 CJS 依赖，需确认被 bun build 正确内联后 Node 下可执行。
      writeFileSync(path.join(outdir, "fixture.doc"), legacyDocFixture());
      const parsedDoc = await hooks.tool.read_document.execute(
        { file_path: "fixture.doc" },
        { directory: outdir, worktree: outdir },
      );
      expect(parsedDoc).toContain("Word 97-SR2");

      writeFileSync(path.join(outdir, "fixture.ppt"), minimalPptBuffer());
      const parsedPpt = await hooks.tool.read_document.execute(
        { file_path: "fixture.ppt" },
        { directory: outdir, worktree: outdir },
      );
      expect(parsedPpt).toContain("## 幻灯片 2");
      expect(parsedPpt).toContain("自选图形文本");
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  });
});
