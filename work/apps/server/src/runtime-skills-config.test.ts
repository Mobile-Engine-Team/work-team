import { readSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mobileworkSkillsDir, mobileworkSkillsEnabledDir, resolveOpencodeConfigDir } from "@openwork/mobilework-paths";
import { OpenWorkCapabilitiesKnowledge } from "./mobilecoder-plugins/mobilework-capabilities-knowledge.js";
import { buildOpenworkRuntimeConfigObject } from "./openwork-runtime-config.js";
import {
  mergeOpencodeConfigs,
  readRuntimeOpencodeConfig,
  runtimeSkillPaths,
  runtimeSkillPermission,
  type RuntimeOpencodeConfig,
  writeRuntimeOpencodeConfig,
} from "./runtime-opencode-config-store.js";
import { startServer } from "./server.js";
import type { ServerConfig } from "./types.js";

const WORKSPACE_ID = "ws_runtime_skills";

function serverConfig(root: string): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 0,
    token: "token",
    hostToken: "host-token",
    configPath: join(root, "server.json"),
    corsOrigins: [],
    workspaces: [{ id: WORKSPACE_ID, name: "Test", path: root, preset: "starter", workspaceType: "local" }],
    authorizedRoots: [root],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  } satisfies ServerConfig;
}

async function withWorkspace(fn: (input: { root: string; config: ServerConfig }) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "openwork-runtime-skills-"));
  await mkdir(join(root, ".mobile-coder"), { recursive: true });
  const previousDb = process.env.MOBILEWORK_RUNTIME_DB;
  const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
  const previousOverlayDir = process.env.MOBILEWORK_SKILLS_ENABLED_DIR;
  process.env.MOBILEWORK_RUNTIME_DB = join(root, "runtime.sqlite");
  process.env.MOBILEWORK_SKILLS_DIR = join(root, "skills-pool");
  process.env.MOBILEWORK_SKILLS_ENABLED_DIR = join(root, "skills-overlay");
  for (const id of ["planning", "diagnostics"]) {
    await mkdir(join(root, "skills-pool", id), { recursive: true });
    await writeFile(join(root, "skills-pool", id, "SKILL.md"), `---\nname: ${id}\ndescription: Test skill\n---\n`);
  }
  try {
    await fn({ root, config: serverConfig(root) });
  } finally {
    if (previousDb === undefined) delete process.env.MOBILEWORK_RUNTIME_DB;
    else process.env.MOBILEWORK_RUNTIME_DB = previousDb;
    if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
    else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
    if (previousOverlayDir === undefined) delete process.env.MOBILEWORK_SKILLS_ENABLED_DIR;
    else process.env.MOBILEWORK_SKILLS_ENABLED_DIR = previousOverlayDir;
    await rm(join(root, "skills-overlay"), { recursive: true, force: true }).catch(() => undefined);
    await rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

describe("runtime skill config", () => {
  test("omits workspace skill paths from process-wide runtime config", async () => {
    await withWorkspace(async ({ config }) => {
      expect(await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).toEqual({});
      expect(await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID)).not.toHaveProperty("skills");
    });
  });

  test("allows reads under the mobilework-knowledge skill without an approval prompt", async () => {
    await withWorkspace(async ({ config }) => {
      const runtime = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
      const permission = Reflect.get(runtime, "permission") as Record<string, unknown>;
      const externalDirectory = Reflect.get(permission, "external_directory") as Record<string, unknown>;
      const poolKey = `${mobileworkSkillsDir().replace(/\\/g, "/")}/mobilework-knowledge/*`;
      const overlayKey = `${mobileworkSkillsEnabledDir().replace(/\\/g, "/")}/mobilework-knowledge/*`;
      const discoveryKey = `${resolveOpencodeConfigDir().replace(/\\/g, "/")}/skills/mobilework-knowledge/*`;
      const legacyDiscoveryKey = `${resolveOpencodeConfigDir().replace(/\\/g, "/")}/skill/mobilework-knowledge/*`;
      expect(externalDirectory[poolKey]).toBe("allow");
      expect(externalDirectory[overlayKey]).toBe("allow");
      expect(externalDirectory[discoveryKey]).toBe("allow");
      expect(externalDirectory[legacyDiscoveryKey]).toBe("allow");
    });
  });

  test("user external_directory entries can still tighten the mobilework-knowledge baseline", async () => {
    await withWorkspace(async ({ config }) => {
      const poolKey = `${mobileworkSkillsDir().replace(/\\/g, "/")}/mobilework-knowledge/*`;
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({
        permission: { external_directory: { [poolKey]: "ask" } },
      }));
      const runtime = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
      const permission = Reflect.get(runtime, "permission") as Record<string, unknown>;
      const externalDirectory = Reflect.get(permission, "external_directory") as Record<string, unknown>;
      expect(externalDirectory[poolKey]).toBe("ask");
    });
  });

  test("instructs conversational skill installs to use the shared user directory", async () => {
    // 提示词按启动身份（MOBILEWORK_DIR_NAME）展开默认安装池路径，不写死渠道后缀。
    const previousDirName = process.env.MOBILEWORK_DIR_NAME;
    process.env.MOBILEWORK_DIR_NAME = "cmcc/.mobilework";
    let runtime: string;
    try {
      runtime = JSON.stringify(await buildOpenworkRuntimeConfigObject());
    } finally {
      if (previousDirName === undefined) delete process.env.MOBILEWORK_DIR_NAME;
      else process.env.MOBILEWORK_DIR_NAME = previousDirName;
    }
    // 提示词渲染的是解析后的真实路径，不含内部环境变量名/渠道后缀说明
    expect(runtime).toContain("新建技能写到技能安装池");
    expect(runtime).toContain("/skills/<skill-id>/SKILL.md");
    expect(runtime).toContain("skills-enabled");
    expect(runtime).not.toMatch(/MOBILEWORK_SKILLS_DIR|MOBILEWORK_SKILLS_ENABLED_DIR|MOBILE_CODER_CONFIG_DIR/);
    expect(runtime).not.toContain("UAT/dev");
    expect(runtime).not.toContain(".opencode/skills");
    expect(runtime).toContain("只使用当前会话技能列表里出现的技能");
    expect(runtime).toContain("列表中没有的技能视为未启用或未安装");
    expect(runtime).toContain("安装池里可能仍留着已关闭技能的副本");
    expect(runtime).toContain("MobileWork 托管的只读投影");
    expect(runtime).toContain("禁止在其中新建、复制、改名或删除任何技能目录");
    expect(runtime).toContain("技能的新建、改名、删除只能操作安装池");
  });

  test("loads managed automation tools and builtin policy after every runtime plugin", async () => {
    await withWorkspace(async ({ config }) => {
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({
        plugin: ["user-runtime-plugin", "another-runtime-plugin"],
      }));
      const runtime = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
      const rawPlugins = Reflect.get(runtime, "plugin");
      expect(Array.isArray(rawPlugins)).toBe(true);
      const plugins = Array.isArray(rawPlugins)
        ? rawPlugins.filter((value): value is string => typeof value === "string")
        : [];
      const extensionsIndex = plugins.findIndex((value) => value.includes("mobilework-extensions-preview"));
      expect(plugins[0]).toContain("maf-shield");
      expect(plugins.at(-2)).toContain("mobilework-auth");
      // 链尾是 system prompt 合并插件：它改写 output.system，必须是最后一个 system 贡献者。
      expect(plugins.at(-1)).toContain("mobilework-system-prompt-merge");
      expect(extensionsIndex).toBe(plugins.length - 3);
      expect(extensionsIndex).toBeGreaterThan(plugins.indexOf("user-runtime-plugin"));
      expect(extensionsIndex).toBeGreaterThan(plugins.indexOf("another-runtime-plugin"));
      const policyIndex = plugins.findIndex((value) => value.includes("mobilework-builtin-tool-policy"));
      expect(policyIndex).toBe(extensionsIndex - 1);
      expect(policyIndex).toBeGreaterThan(plugins.indexOf("another-runtime-plugin"));
    });
  });

  test("loads MAF first, auth after every shell.env contributor, system-prompt merge last", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    const rawPlugins = Reflect.get(runtime, "plugin");
    expect(Array.isArray(rawPlugins)).toBe(true);
    const plugins = Array.isArray(rawPlugins)
      ? rawPlugins.filter((value): value is string => typeof value === "string")
      : [];
    const mafIndex = plugins.findIndex((value) => value.endsWith("maf-shield.ts"));
    const authIndex = plugins.findIndex((value) => value.endsWith("mobilework-auth.ts"));
    expect(mafIndex).toBe(0);
    expect(authIndex).toBe(plugins.length - 2);
    expect(plugins.at(-1)).toContain("mobilework-system-prompt-merge");
  });

  test("does not inject the retired opencode browser plugin", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    const rawPlugins = Reflect.get(runtime, "plugin");
    expect(Array.isArray(rawPlugins)).toBe(true);
    expect(rawPlugins).not.toContain("opencode-chrome-devtools@1.0.4");
  });

  test("仅加载当前受管浏览器插件，不恢复旧浏览器工具插件", async () => {
    const runtime = await buildOpenworkRuntimeConfigObject();
    const rawPlugins = Reflect.get(runtime, "plugin");
    expect(Array.isArray(rawPlugins)).toBe(true);
    const plugins = Array.isArray(rawPlugins)
      ? rawPlugins.filter((value): value is string => typeof value === "string")
      : [];
    expect(plugins.some((value) => value.endsWith("openwork-browser-tools.ts"))).toBe(false);
    expect(plugins.some((value) => value.endsWith("openwork-inner-browser.ts"))).toBe(false);
    expect(plugins.filter((value) => value.endsWith("inner-browser-tools.ts"))).toHaveLength(1);
  });

  test("injects mobilework-knowledge skill hint into system prompt", async () => {
    const plugin = await OpenWorkCapabilitiesKnowledge();
    const output: { system: string[] } = { system: [] };

    await plugin["experimental.chat.system.transform"]({}, output);

    const prompt = output.system.join("\n");
    expect(prompt).toContain("MobileWork");
    expect(prompt).toContain("mobilework-knowledge");
    expect(prompt).not.toContain("create custom skills in `.opencode/skills/`");
  });

  test("所有网页统一使用内置工具，保留任务、可见性、截图和接管边界，示例由工具说明提供", async () => {
    const plugin = await OpenWorkCapabilitiesKnowledge();
    const output: { system: string[] } = { system: [] };

    await plugin["experimental.chat.system.transform"]({}, output);

    const instruction = output.system.join("\n");
    expect(instruction).not.toMatch(/openwork_inner_browser_|inner_browser_|openwork_ui_|browser_snapshot/);
    expect(instruction).not.toContain("openwork_browser_open_url");
    expect(instruction).toContain("只作用于当前任务网页");
    expect(instruction).toContain("所有网站的打开、站内查询和网页操作统一使用当前会话的内置浏览器工具");
    expect(instruction).toContain("不使用 `cmit-browser`、浏览器技能或 shell/CLI");
    expect(instruction).not.toContain("仅当用户已为当前任务明确选择");
    expect(instruction).toContain("工具缺失、权限拒绝或执行失败时报告真实原因并停止该操作");
    expect(instruction).toContain("后续操作使用最新快照中的 uid，不沿用旧编号");
    for (const term of ["不操作 MobileWork 应用本身", "外壳文件选择框", "隐藏内容仅供读取", "操作须经可见入口", "人工接管期间不要自动操作"]) expect(instruction).toContain(term);
    expect(instruction).toContain("截图支持前台、隐藏或后台运行，范围自动确定");
    expect(instruction).toContain("不传截图范围或强制后台参数");
    expect(instruction).toContain("不为截图切换任务、显示窗口或改变浏览器布局");
    expect(instruction).toContain("网页需要登录时，先请用户自行登录并暂停操作");
    expect(instruction).toContain("用户确认完成后，重新读取页面，确认已登录再继续");
    expect(instruction).toContain("恰好为“人工接管”时暂停任务并等待");
    expect(instruction).toContain("恰好为“结束接管”时继续原任务");
    expect(instruction).toContain("不为处理这两条通知额外调用工具");
    expect(instruction).toContain("不切换工具、标签或浏览器重试");
    const browserSection = instruction.split("## 浏览网页")[1];
    expect(browserSection).toBeDefined();
    for (const detail of ["forceRefresh", "CSS", "等待 Promise", "先打开再读取", "面板显示"]) expect(browserSection).not.toContain(detail);
    for (const tool of ["browser_navigate", "browser_inspect", "browser_interact", "browser_run_script"]) expect(browserSection).toContain(tool);
    expect(browserSection).toContain("参数与示例见工具说明");
    expect(browserSection).toContain("示例 uid 仅示意");
    expect(browserSection).toContain("列出页签及网页标题");
    expect(browserSection).toContain("关闭指定或临时页签");
    expect(browserSection).toContain("关闭浏览器");
    expect(browserSection).not.toMatch(/tabId|target_id|close_tab/);
    expect(browserSection).toContain("当前网页截图中的坐标");
    expect(browserSection).toContain("不传浏览器 ID、CDP 地址或端口");
    expect(browserSection).not.toContain("内置工具调用示例");
    expect(instruction).not.toContain("include_chrome");
    expect(instruction).not.toContain("引导用户到 设置 > 技能 安装");
    expect(instruction).not.toContain("外部网页自动化使用 shell 中的 `cmit-browser` CLI");
  });

  test("normalizes runtime skill paths and permissions alongside external directories", () => {
    const runtime: RuntimeOpencodeConfig = {
      skills: { paths: ["/worker/.mobilework/skills"] },
      permission: {
        external_directory: { "/workspace/*": "allow" },
        skill: { planning: "allow", legacy: "deny" },
      },
    };

    expect(runtimeSkillPaths(runtime)).toEqual(["/worker/.mobilework/skills"]);
    expect(runtimeSkillPermission(runtime)).toEqual({ planning: "allow", legacy: "deny" });
    expect(mergeOpencodeConfigs({ permission: { external_directory: { "/project/*": "allow" } } }, runtime))
      .toMatchObject({
        skills: { paths: ["/worker/.mobilework/skills"] },
        permission: {
          external_directory: { "/project/*": "allow", "/workspace/*": "allow" },
          skill: { planning: "allow", legacy: "deny" },
        },
      });
  });

  test("replaces managed skill state without rewriting project OpenCode config", async () => {
    await withWorkspace(async ({ root, config }) => {
      const opencodePath = join(root, ".mobile-coder", "mobile-coder.jsonc");
      const projectOpencode = '{\n  "custom_project_key": true\n}\n';
      await writeFile(opencodePath, projectOpencode, "utf8");
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({
        plugin: ["existing-plugin"],
        mcp: { existing: { type: "remote", url: "https://example.com/mcp" } },
        provider: { existing: { npm: "existing-provider" } },
        skills: { paths: ["/old-account/skills"] },
        permission: {
          external_directory: { "/workspace/*": "allow" },
          skill: { previous: "allow", revoked: "deny" },
        },
      }));

      const server = await startServer(config);
      try {
        const response = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({
            enabled: { planning: true, diagnostics: false },
          }),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          path: mobileworkSkillsDir(),
          permission: { planning: "allow", diagnostics: "deny" },
        });
        expect(await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).toMatchObject({
          plugin: ["existing-plugin"],
          mcp: { existing: { type: "remote", url: "https://example.com/mcp" } },
          provider: { existing: { npm: "existing-provider" } },
          skills: { paths: ["/old-account/skills"] },
          permission: {
            external_directory: { "/workspace/*": "allow" },
            skill: { previous: "allow", revoked: "deny" },
          },
        });
        expect((await readSkillPolicy())?.published?.enabled).toEqual({ planning: true, diagnostics: false });
        expect(await readFile(opencodePath, "utf8")).toBe(projectOpencode);

        // 技能策略单独发布；旧 DB 迁移数据不会进入当前引擎配置。
        const runtimeConfig = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
        expect(runtimeConfig).toMatchObject({
          permission: { external_directory: { "/workspace/*": "allow" } },
        });
        expect(Reflect.get(runtimeConfig, "permission")).not.toHaveProperty("skill");
        expect(runtimeConfig).not.toHaveProperty("skills");

        const events = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/events`, {
          headers: { authorization: `Bearer ${config.token}` },
        });
        expect(events.status).toBe(200);
        expect(await events.json()).toMatchObject({
          items: [],
        });
      } finally {
        await server.stop();
      }
    });
  });

  test("drops disabled skills from the engine overlay without deleting the install pool", async () => {
    await withWorkspace(async ({ root, config }) => {
      const pool = join(root, "skills-pool");
      const overlay = join(root, "skills-overlay");
      await mkdir(join(pool, "meeting-and-brief"), { recursive: true });
      await mkdir(join(pool, "workday-calendar"), { recursive: true });
      await writeFile(
        join(pool, "meeting-and-brief", "SKILL.md"),
        "---\nname: meeting-and-brief\ndescription: Meeting minutes.\n---\n",
        "utf8",
      );
      await writeFile(
        join(pool, "workday-calendar", "SKILL.md"),
        "---\nname: workday-calendar\ndescription: Workday calendar.\n---\n",
        "utf8",
      );
      const server = await startServer(config);
      try {
        const response = await fetch(
          `http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`,
          {
            method: "PUT",
            headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
            body: JSON.stringify({
              enabled: { "meeting-and-brief": false, "workday-calendar": true },
            }),
          },
        );
        expect(response.status).toBe(200);
        // 保存成功即完成技能发布，无需引擎重载。
        expect(existsSync(join(overlay, "meeting-and-brief"))).toBe(false);
        expect(existsSync(join(overlay, "workday-calendar"))).toBe(true);
        // 显式 apply 仍可校正覆盖层；它也不依赖引擎地址。
        const applied = await fetch(
          `http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills/apply`,
          { method: "POST", headers: { authorization: `Bearer ${config.token}` } },
        );
        expect(applied.status).toBe(200);
        expect(existsSync(join(pool, "meeting-and-brief", "SKILL.md"))).toBe(true);
        expect(existsSync(join(overlay, "meeting-and-brief"))).toBe(false);
        expect(existsSync(join(overlay, "workday-calendar", "SKILL.md"))).toBe(true);
        expect((await readSkillPolicy())?.published?.enabled).toEqual({ "meeting-and-brief": false, "workday-calendar": true });
        expect(await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).toEqual({});
      } finally {
        await server.stop();
      }
    });
  });

  test("writeRuntimeOpencodeConfig 幂等：内容不变 changed=false，变化才落库", async () => {
    await withWorkspace(async ({ config }) => {
      const first = await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({
        permission: { skill: { demo: "allow" } },
      }));
      expect(first.changed).toBe(true);
      const second = await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({ ...current }));
      expect(second.changed).toBe(false);
      const third = await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, (current) => ({
        ...current,
        permission: { ...current.permission, skill: { demo: "deny" } },
      }));
      expect(third.changed).toBe(true);
    });
  });

  test("幂等比较键序无关：同一份配置换键顺序写入 changed=false（稳定序列化）", async () => {
    await withWorkspace(async ({ config }) => {
      const first = await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({
        permission: { skill: { beta: "allow", alpha: "deny" } },
        skills: { paths: ["/overlay"] },
      }));
      expect(first.changed).toBe(true);
      // 同一份逻辑配置，顶层与嵌套 map 的键顺序都不同——仍然必须判为未变化，
      // 否则不同写入方（远控 ensure / 渲染层对账）交替提交会每次触发 reload。
      const second = await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({
        skills: { paths: ["/overlay"] },
        permission: { skill: { alpha: "deny", beta: "allow" } },
      }));
      expect(second.changed).toBe(false);
      expect(await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).toEqual({
        skills: { paths: ["/overlay"] },
        permission: { skill: { alpha: "deny", beta: "allow" } },
      });
    });
  });

  test("幂等 PUT：同一份技能开关重复提交不产生新的 reload 事件（远控重复带技能消息的根因）", async () => {
    await withWorkspace(async ({ config }) => {
      const server = await startServer(config);
      try {
        const put = (body: unknown) => fetch(
          `http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`,
          {
            method: "PUT",
            headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
            body: JSON.stringify(body),
          },
        );
        const events = (since?: number) => fetch(
          `http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/events${since === undefined ? "" : `?since=${since}`}`,
          { headers: { authorization: `Bearer ${config.token}` } },
        ).then((response) => response.json() as Promise<{ items: unknown[], cursor: number }>);

        expect((await put({ enabled: { planning: true } })).status).toBe(200);
        const baseline = await events();
        // 越过 recordDebounced 的 750ms 窗口：证明「没有新事件」不是去抖造成的假象。
        await new Promise((resolve) => setTimeout(resolve, 800));
        expect((await put({ enabled: { planning: true } })).status).toBe(200);
        const after = await events(baseline.cursor);
        expect(after.items.length).toBe(0);
      } finally {
        await server.stop();
      }
    });
  });

  test("keeps installed skills visible after development HOME redirection", async () => {
    await withWorkspace(async ({ root, config }) => {
      const stableSkillsDir = join(root, "system-home", ".mobilework", "skills");
      const redirectedHome = join(root, "user-data", "mobilework-dev-data", "home");
      const skillDir = join(stableSkillsDir, "issue-368-installed");
      const previousHome = process.env.HOME;
      const previousUserProfile = process.env.USERPROFILE;
      const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;

      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, "SKILL.md"),
        [
          "---",
          "name: issue-368-installed",
          "description: Verifies stable skill discovery after development HOME redirection.",
          "---",
          "",
          "# Issue 368 installed skill",
          "",
        ].join("\n"),
        "utf8",
      );
      try {
        process.env.HOME = redirectedHome;
        process.env.USERPROFILE = redirectedHome;
        process.env.MOBILEWORK_SKILLS_DIR = stableSkillsDir;

        const server = await startServer(config);
        try {
          const skillsResponse = await fetch(
            `http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/skills?includeGlobal=true`,
            { headers: { authorization: `Bearer ${config.token}` } },
          );
          expect(skillsResponse.status).toBe(200);
          expect((await skillsResponse.json()).items).toContainEqual({
            name: "issue-368-installed",
            description: "Verifies stable skill discovery after development HOME redirection.",
            path: join(skillDir, "SKILL.md"),
            scope: "global",
          });

          const updateResponse = await fetch(
            `http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`,
            {
              method: "PUT",
              headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
              body: JSON.stringify({ enabled: { "issue-368-installed": true } }),
            },
          );
          expect(updateResponse.status).toBe(200);
          expect(await updateResponse.json()).toMatchObject({
            path: stableSkillsDir,
            permission: { "issue-368-installed": "allow" },
          });
          expect((await readSkillPolicy())?.published?.enabled).toEqual({ "issue-368-installed": true });
          expect(await readRuntimeOpencodeConfig(config, WORKSPACE_ID)).toEqual({});
          // 进程配置不携带技能权限快照。
          const runtimeConfig = await buildOpenworkRuntimeConfigObject(config, WORKSPACE_ID);
          expect(Reflect.get(runtimeConfig, "permission")).not.toHaveProperty("skill");
          expect(runtimeConfig).not.toHaveProperty("skills");
        } finally {
          await server.stop();
        }
      } finally {
        if (previousHome === undefined) delete process.env.HOME;
        else process.env.HOME = previousHome;
        if (previousUserProfile === undefined) delete process.env.USERPROFILE;
        else process.env.USERPROFILE = previousUserProfile;
        if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
        else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
      }
    });
  });

  test("rejects path input, invalid skill identifiers, and non-boolean enabled values", async () => {
    await withWorkspace(async ({ config }) => {
      const server = await startServer(config);
      try {
        const pathInput = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ path: "/untrusted/client/skills", enabled: { planning: true } }),
        });
        expect(pathInput.status).toBe(400);

        const invalidId = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ enabled: { "": true } }),
        });
        expect(invalidId.status).toBe(400);

        const invalidValue = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ enabled: { planning: "yes" } }),
        });
        expect(invalidValue.status).toBe(400);

        // 裸映射（缺 enabled 包装）同样拒：远控 skill-ensure 曾按此形状发送，
        // 导致 message.send 带 skills 全链路 400（契约回归锚点）。
        const bareMap = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ planning: true }),
        });
        expect(bareMap.status).toBe(400);
        expect(await bareMap.json()).toMatchObject({ causeCode: "invalid_payload" });
      } finally {
        await server.stop();
      }
    });
  });

  test("rejects null and array payloads", async () => {
    await withWorkspace(async ({ config }) => {
      const server = await startServer(config);
      try {
        for (const payload of [null, []]) {
          const response = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
            method: "PUT",
            headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
          });
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({ causeCode: "invalid_payload" });
        }
      } finally {
        await server.stop();
      }
    });
  });

  test("capabilities 上报 skills.mutation = sparse-v1（远控 skill-ensure 的准入判据）", async () => {
    await withWorkspace(async ({ config }) => {
      const server = await startServer(config);
      try {
        const response = await fetch(`http://127.0.0.1:${server.port}/capabilities`, {
          headers: { authorization: `Bearer ${config.token}` },
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ skills: { mutation: "sparse-v1" } });
      } finally {
        await server.stop();
      }
    });
  });

  test("PATCH 增量合并：未提及的技能保持现状，不冲掉其他端的设置", async () => {
    await withWorkspace(async ({ config }) => {
      const server = await startServer(config);
      try {
        const put = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PUT",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ enabled: { planning: true, diagnostics: true } }),
        });
        expect(put.status).toBe(200);

        // PATCH 只提交本次明确变更；planning 未提及，必须保持 allow——
        // 若按 PUT 全量语义处理，planning 会被冲成 deny（跨端互相覆盖的根因）。
        const patch = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PATCH",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ enabled: { diagnostics: false } }),
        });
        expect(patch.status).toBe(200);
        expect(await patch.json()).toMatchObject({
          path: mobileworkSkillsDir(),
          permission: { planning: "allow", diagnostics: "deny" },
        });
        expect((await readSkillPolicy())?.published?.enabled).toEqual({ planning: true, diagnostics: false });

        // 反向再开回一项，另一项仍不被动。
        const patchBack = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
          method: "PATCH",
          headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
          body: JSON.stringify({ enabled: { diagnostics: true } }),
        });
        expect(patchBack.status).toBe(200);
        expect((await readSkillPolicy())?.published?.enabled).toEqual({ planning: true, diagnostics: true });
      } finally {
        await server.stop();
      }
    });
  });

  test("PATCH 与 PUT 共用载荷校验与审批语义", async () => {
    await withWorkspace(async ({ config }) => {
      const server = await startServer(config);
      try {
        for (const payload of [null, [], { planning: true }]) {
          const response = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
            method: "PATCH",
            headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
          });
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({ causeCode: "invalid_payload" });
        }
        for (const payload of [{ enabled: { "": true } }, { enabled: { planning: "yes" } }]) {
          const response = await fetch(`http://127.0.0.1:${server.port}/workspace/${WORKSPACE_ID}/runtime-config/skills`, {
            method: "PATCH",
            headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
            body: JSON.stringify(payload),
          });
          expect(response.status).toBe(400);
        }
      } finally {
        await server.stop();
      }
    });
  });
});
