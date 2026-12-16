import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedOpencodeConfigsEqual, prepareManagedOpencodeConfig, readManagedOpencodeConfig } from "./managed-opencode-config.js";
import { withManagedBuiltinPlugins, withRuntimeToolPermissions } from "./openwork-runtime-config.js";
import { _closeRuntimeOpencodeConfigStoreForTests } from "./runtime-opencode-config-store.js";
import { writeRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import { readSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import type { ServerConfig } from "./types.js";
import { initializeServerFileScope } from "./server-file-scope.js";

const WORKSPACE_ID = "ws_managed_config";

function serverConfig(
  root: string,
  globalProvidersPath?: string,
): ServerConfig {
  const workspace = join(root, "workspace");
  return {
    host: "127.0.0.1",
    port: 0,
    token: "token",
    hostToken: "host-token",
    configPath: join(root, "server.json"),
    ...(globalProvidersPath ? { globalProvidersPath } : {}),
    corsOrigins: [],
    workspaces: [
      {
        id: WORKSPACE_ID,
        name: "Managed config",
        path: workspace,
        preset: "starter",
        workspaceType: "local",
      },
    ],
    authorizedRoots: [workspace],
    readOnly: false,
    startedAt: Date.now(),
    tokenSource: "generated",
    hostTokenSource: "generated",
    logFormat: "pretty",
    logRequests: false,
  };
}

async function withRoot(
  run: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "managed-opencode-config-"));
  const previousPolicyPath = process.env.MOBILEWORK_SKILL_POLICY_PATH;
  const previousSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
  process.env.MOBILEWORK_SKILL_POLICY_PATH = join(root, "skill-policy.json");
  process.env.MOBILEWORK_SKILLS_DIR = join(root, "skills");
  try {
    await run(root);
  } finally {
    if (previousPolicyPath === undefined) delete process.env.MOBILEWORK_SKILL_POLICY_PATH;
    else process.env.MOBILEWORK_SKILL_POLICY_PATH = previousPolicyPath;
    if (previousSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
    else process.env.MOBILEWORK_SKILLS_DIR = previousSkillsDir;
    await _closeRuntimeOpencodeConfigStoreForTests(join(root, "runtime.sqlite"));
    await rm(root, { recursive: true, force: true });
  }
}

describe("prepareManagedOpencodeConfig", () => {
  test("账号环境变更后，准备和读取仍使用原服务的技能策略路径", async () => {
    await withRoot(async root => {
      const config = serverConfig(root);
      const originalPolicy = join(root, "skill-policy.json");
      initializeServerFileScope(config, { ...process.env });
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({ permission: { skill: { original: "deny" } } }));
      process.env.MOBILEWORK_SKILL_POLICY_PATH = join(root, "other-account-policy.json");
      const input = { config, workspaceId: WORKSPACE_ID, cwd: join(root, "workspace"),
        inheritedConfigContent: JSON.stringify({ permission: { skill: { original: "deny", custom: "ask" } } }) };
      await prepareManagedOpencodeConfig(input);
      expect((await readSkillPolicy(originalPolicy))?.published?.enabled).toEqual({ original: false });
      expect(await readSkillPolicy()).toBeNull();
      expect(JSON.parse((await readManagedOpencodeConfig(input)).inlineConfig).permission.skill).toEqual({ custom: "ask" });
    });
  });

  test("工作区模型偏好不触发重启，真正的启动配置变化仍不兼容", async () => {
    await withRoot(async root => {
      const config = serverConfig(root);
      const input = { config, workspaceId: WORKSPACE_ID, cwd: join(root, "workspace"), inheritedConfigContent: '{"model":"inherited/first"}' };
      const original = await prepareManagedOpencodeConfig(input);
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({ model: "preference/second" }));
      const preferred = await readManagedOpencodeConfig(input);
      expect(JSON.parse(preferred.inlineConfig).model).toBe("preference/second");
      expect(managedOpencodeConfigsEqual(original, preferred)).toBe(true);
      expect(managedOpencodeConfigsEqual(original, await readManagedOpencodeConfig({ ...input, inheritedConfigContent: '{"model":"inherited/changed"}' }))).toBe(false);
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, current => ({ ...current, shell: "/different/shell" }));
      expect(managedOpencodeConfigsEqual(original, await readManagedOpencodeConfig(input))).toBe(false);
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({ compaction: { preserve_recent_tokens: 12345 } }));
      expect(managedOpencodeConfigsEqual(original, await readManagedOpencodeConfig(input))).toBe(false);
      const restarted = await prepareManagedOpencodeConfig(input);
      expect(managedOpencodeConfigsEqual(restarted, await readManagedOpencodeConfig(input))).toBe(true);
    });
  });

  test("动态 providers 文件内容变化沿用热加载，不成为启动快照", async () => {
    await withRoot(async root => {
      const providers = join(root, "providers.jsonc");
      const config = serverConfig(root, providers);
      const input = { config, workspaceId: WORKSPACE_ID, cwd: join(root, "workspace") };
      const original = await prepareManagedOpencodeConfig(input);
      await writeFile(providers, JSON.stringify({ provider: { dynamic: { name: "新模型源" } } }));
      const current = await readManagedOpencodeConfig(input);
      expect(JSON.parse(current.inlineConfig)).not.toHaveProperty("provider");
      expect(managedOpencodeConfigsEqual(original, current)).toBe(true);
    });
  });

  test("inherited config cannot restore retired plugins or disabled coder tools", async () => {
    await withRoot(async (root) => {
      const prepared = await prepareManagedOpencodeConfig({
        config: serverConfig(root), workspaceId: WORKSPACE_ID, cwd: join(root, "workspace"),
        inheritedConfigContent: JSON.stringify({
          permission: { websearch: "allow", lsp: "allow", webfetch: "allow" },
          plugin: ["file:///old/openwork-inner-browser.js", "file:///old/mobilework-extensions-preview.js", "user-plugin"],
        }),
      });
      const inline = JSON.parse(prepared.inlineConfig);
      expect(inline.permission).toMatchObject({ websearch: "deny", lsp: "deny", webfetch: "allow" });
      expect(inline.plugin).not.toContain("file:///old/openwork-inner-browser.js");
      expect(inline.plugin).not.toContain("file:///old/mobilework-extensions-preview.js");
      expect(inline.plugin).toContain("user-plugin");
    });
  });
  test("seeds disabled runtime skills before spawn and removes inherited managed permission snapshots", async () => {
    await withRoot(async root => {
      const config = serverConfig(root);
      await writeRuntimeOpencodeConfig(config, WORKSPACE_ID, () => ({ permission: { skill: { demo: "deny" } } }));
      const prepared = await prepareManagedOpencodeConfig({
        config, workspaceId: WORKSPACE_ID, cwd: join(root, "workspace"),
        inheritedConfigContent: JSON.stringify({ permission: { skill: { demo: "deny", custom: "ask" } } }),
      });
      expect((await readSkillPolicy())?.published?.enabled).toEqual({ demo: false });
      expect(JSON.parse(prepared.inlineConfig).permission.skill).toEqual({ custom: "ask" });
    });
  });
  test("creates an empty dynamic provider config and removes provider from inline config", async () => {
    await withRoot(async (root) => {
      const providersPath = join(root, "config", "providers.jsonc");
      const prepared = await prepareManagedOpencodeConfig({
        config: serverConfig(root, providersPath),
        workspaceId: WORKSPACE_ID,
        cwd: join(root, "managed-cwd"),
      });

      expect(prepared.configPath).toBe(providersPath);
      const inline = JSON.parse(prepared.inlineConfig);
      expect(inline.provider).toBeUndefined();
      expect(inline.skills).toBeUndefined();
      expect(inline.permission).toMatchObject({
        websearch: "deny",
        lsp: "deny",
        recording_start: "deny",
        recording_stop: "deny",
        recording_status: "deny",
      });
      expect(JSON.parse(await readFile(providersPath, "utf8"))).toEqual({
        $schema: "https://opencode.ai/config.json",
      });
    });
  });

  test("keeps the live provider file intact while excluding its boot snapshot from inline config", async () => {
    await withRoot(async (root) => {
      const providersPath = join(root, "providers.jsonc");
      const content = `{
  // updated independently while OpenCode is running
  "provider": {
    "local-test": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Local test",
      "options": { "baseURL": "http://127.0.0.1:9999/v1", "apiKey": "test" },
      "models": { "model-1": { "name": "Model 1" } }
    }
  }
}\n`;
      await writeFile(providersPath, content, "utf8");

      const prepared = await prepareManagedOpencodeConfig({
        config: serverConfig(root, providersPath),
        workspaceId: WORKSPACE_ID,
        cwd: join(root, "managed-cwd"),
      });

      expect(prepared.configPath).toBe(providersPath);
      expect(JSON.parse(prepared.inlineConfig).provider).toBeUndefined();
      expect(await readFile(providersPath, "utf8")).toBe(content);
    });
  });

  test("preserves an explicit inherited config path and the original inline provider snapshot", async () => {
    await withRoot(async (root) => {
      const inheritedConfigPath = join(root, "custom-opencode.jsonc");
      const providersPath = join(root, "providers.jsonc");
      await writeFile(
        providersPath,
        JSON.stringify({
          provider: {
            explicit: {
              npm: "@ai-sdk/openai-compatible",
              name: "Explicit",
              options: {
                baseURL: "http://127.0.0.1:9999/v1",
                apiKey: "test",
              },
              models: { "model-1": { name: "Model 1" } },
            },
          },
        }),
        "utf8",
      );
      const prepared = await prepareManagedOpencodeConfig({
        config: serverConfig(root, providersPath),
        workspaceId: WORKSPACE_ID,
        cwd: join(root, "managed-cwd"),
        inheritedConfigPath,
      });

      expect(prepared.configPath).toBe(inheritedConfigPath);
      const inline = JSON.parse(prepared.inlineConfig);
      expect(inline.default_agent).toBe("build");
      expect(inline.provider?.explicit?.models?.["model-1"]?.name).toBe(
        "Model 1",
      );
    });
  });

  test("preserves explicit inline content with and without an explicit config path", async () => {
    await withRoot(async (root) => {
      const providersPath = join(root, "providers.jsonc");
      const inheritedConfigPath = join(root, "host-opencode.jsonc");
      const inheritedConfigContent =
        ' {\n  "permission": { "read": "allow" },\n  "plugin": ["user-runtime-plugin"]\n} ';

      const contentOnly = await prepareManagedOpencodeConfig({
        config: serverConfig(root, providersPath),
        workspaceId: WORKSPACE_ID,
        cwd: join(root, "workspace"),
        inheritedConfigContent,
      });
      expect(contentOnly.configPath).toBe(providersPath);
      const contentOnlyInline = JSON.parse(contentOnly.inlineConfig);
      // 继承 CONTENT 只是最低层：产品运行时配置必须完整存在（本缺陷的核心不变量）。
      expect(contentOnlyInline.default_agent).toBe("build");
      expect(contentOnlyInline.agent.build.mode).toBe("primary");
      expect(contentOnlyInline.compaction).toEqual({ preserve_recent_tokens: 20_000 });
      expect(contentOnlyInline.permission).toMatchObject({
        read: "allow",
        recording_start: "deny",
        recording_stop: "deny",
        recording_status: "deny",
      });
      expect(contentOnlyInline.permission.external_directory).toBeObject();
      expect(contentOnlyInline.plugin).toEqual(withManagedBuiltinPlugins(["user-runtime-plugin"]));

      const both = await prepareManagedOpencodeConfig({
        config: serverConfig(root, providersPath),
        workspaceId: WORKSPACE_ID,
        cwd: join(root, "workspace"),
        inheritedConfigPath,
        inheritedConfigContent,
      });
      expect(both.configPath).toBe(inheritedConfigPath);
      const bothInline = JSON.parse(both.inlineConfig);
      expect(bothInline.default_agent).toBe("build");
      expect(bothInline.agent.build.mode).toBe("primary");
      expect(bothInline.compaction).toEqual({ preserve_recent_tokens: 20_000 });
      expect(bothInline.permission).toMatchObject({
        read: "allow",
        recording_start: "deny",
        recording_stop: "deny",
        recording_status: "deny",
      });
      expect(bothInline.plugin).toEqual(withManagedBuiltinPlugins(["user-runtime-plugin"]));
    });
  });

  test("rejects an invalid dynamic provider config instead of replacing it", async () => {
    await withRoot(async (root) => {
      const providersPath = join(root, "providers.jsonc");
      await writeFile(providersPath, "{ invalid", "utf8");

      await expect(
        prepareManagedOpencodeConfig({
          config: serverConfig(root, providersPath),
          workspaceId: WORKSPACE_ID,
          cwd: join(root, "managed-cwd"),
        }),
      ).rejects.toThrow("Failed to parse JSONC");
      expect(await readFile(providersPath, "utf8")).toBe("{ invalid");
    });
  });

  test("矩阵：无/path/content/both 任何继承输入下 inline 都含完整产品运行时配置", async () => {
    await withRoot(async (root) => {
      const cwd = join(root, "workspace");
      await mkdir(cwd, { recursive: true });
      const hostContent = {
        model: "fixture/model",
        default_agent: "host-agent",
        permission: { read: "allow" },
        plugin: ["host-user-plugin"],
      };
      const inheritedConfigPath = join(root, "host-config.jsonc");
      await writeFile(inheritedConfigPath, JSON.stringify({ model: "fixture/model", plugin: ["host-file-plugin"] }), "utf8");
      const variants = [
        { name: "无继承", input: {} },
        { name: "仅继承路径", input: { inheritedConfigPath } },
        { name: "仅继承内容", input: { inheritedConfigContent: JSON.stringify(hostContent) } },
        { name: "继承路径+内容", input: { inheritedConfigPath, inheritedConfigContent: JSON.stringify(hostContent) } },
      ];

      for (const providersEnabled of [false, true]) {
        for (const [index, variant] of variants.entries()) {
          const label = `${variant.name} / providers=${providersEnabled}`;
          const providersPath = providersEnabled ? join(root, `providers-${index}.jsonc`) : undefined;
          if (providersPath) {
            await writeFile(providersPath, JSON.stringify({
              provider: {
                fixture: {
                  npm: "@ai-sdk/openai-compatible",
                  name: "Fixture",
                  options: { baseURL: "http://127.0.0.1:9999/v1", apiKey: "test" },
                  models: { "model-1": { name: "Model 1" } },
                },
              },
            }), "utf8");
          }
          const prepared = await prepareManagedOpencodeConfig({
            config: serverConfig(root, providersPath),
            workspaceId: WORKSPACE_ID,
            cwd,
            ...variant.input,
          });
          const effective = JSON.parse(prepared.inlineConfig);

          // 产品运行时配置在任何继承输入下都必须完整存在（本缺陷的验收矩阵）。
          expect(effective.agent?.build?.mode, label).toBe("primary");
          expect(effective.default_agent, label).toBe("build");
          expect(effective.permission?.websearch, label).toBe("deny");
          expect(effective.permission?.recording_start, label).toBe("deny");
          expect(effective.permission?.recording_stop, label).toBe("deny");
          expect(effective.permission?.recording_status, label).toBe("deny");
          expect(effective.permission?.external_directory, label).toBeObject();
          expect(
            Object.keys(effective.permission.external_directory).some(key => key.endsWith("/mobilework-knowledge/*")),
            label,
          ).toBe(true);
          expect(effective.compaction, label).toEqual({ preserve_recent_tokens: 20_000 });
          expect(effective.plugin, label).toEqual(expect.arrayContaining(withManagedBuiltinPlugins([])));

          // configPath 选择语义沿用现状：继承文件 > 动态 providers 文件 > 受管项目配置。
          const hasInheritedPath = "inheritedConfigPath" in variant.input;
          const hasInheritedContent = "inheritedConfigContent" in variant.input;
          if (hasInheritedPath) {
            expect(prepared.configPath, label).toBe(inheritedConfigPath);
          } else if (providersEnabled) {
            expect(prepared.configPath, label).toBe(providersPath as string);
          } else {
            expect(prepared.configPath.startsWith(root), label).toBe(true);
          }

          // provider 进 inline 的规则：动态 providers 文件作为 configPath 时删掉 provider 快照。
          const providerInInline = providersEnabled && hasInheritedPath;
          if (providerInInline) {
            expect(effective.provider?.fixture?.models?.["model-1"]?.name, label).toBe("Model 1");
          } else {
            expect(effective.provider, label).toBeUndefined();
          }

          // 继承 CONTENT 层的内容保留（除与其他层同键时被产品层覆盖）。
          if (hasInheritedContent) {
            expect(effective.model, label).toBe("fixture/model");
            expect(effective.permission.read, label).toBe("allow");
            expect(effective.plugin, label).toContain("host-user-plugin");
            expect(effective.plugin, label).not.toContain("host-file-plugin");
          }
        }
      }
    });
  });
});
