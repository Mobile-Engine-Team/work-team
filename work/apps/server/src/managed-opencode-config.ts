import {
  ensureMobileworkRuntimeConfig,
} from "@openwork/mobilework-paths/config";
import { mobileworkConfigPath } from "@openwork/mobilework-paths";
import { isDeepStrictEqual } from "node:util";
import { parse } from "jsonc-parser";
import { readJsoncFile, writeJsoncFile } from "./jsonc.js";
import {
  buildOpenworkRuntimeConfigObject,
  withManagedBuiltinPlugins,
  withRuntimeToolPermissions,
} from "./openwork-runtime-config.js";
import { composeManagedEngineInlineConfig, type ManagedEngineConfigObject } from "./managed-engine-config.js";
import type { ServerConfig } from "./types.js";
import { exists } from "./utils.js";
import { createSkillSnapshot, mobileworkSkillPolicyPath, readSkillPolicy, writeSkillPolicy } from "@openwork/mobilework-paths/skill-policy";
import { serverEnvironment } from "./server-file-scope.js";
import { readRuntimeOpencodeConfig, runtimeSkillPermission } from "./runtime-opencode-config-store.js";
import { listSkills } from "./skills.js";

const OPENCODE_CONFIG_SCHEMA = "https://opencode.ai/config.json";

export type ManagedOpencodeConfig = {
  configPath: string;
  inlineConfig: string;
  compatibilityConfig: ManagedEngineConfigObject;
};

async function ensureDynamicProviderConfig(path: string): Promise<void> {
  if (!(await exists(path))) {
    await writeJsoncFile(path, { $schema: OPENCODE_CONFIG_SCHEMA });
    return;
  }

  const current = await readJsoncFile<unknown>(path, null);
  if (!current.data || typeof current.data !== "object" || Array.isArray(current.data)) {
    throw new Error(`Managed OpenCode provider config must contain a JSON object: ${path}`);
  }
}

/**
 * Sanitize the host-inherited `MOBILE_CODER_CONFIG_CONTENT` layer.
 *
 * 外部 content 只是组合根的最低层：这里只做与产品签名/迁移相关的清理，不补任何产品
 * 运行时配置（那属于 productRuntime 层）。
 */
async function sanitizeHostInheritedInlineConfig(content: string, policyPath: string): Promise<ManagedEngineConfigObject> {
  const errors: { error: number; offset: number; length: number }[] = [];
  const parsed = parse(content, errors, { allowTrailingComma: true }) as unknown;
  if (
    errors.length > 0
    || !parsed
    || typeof parsed !== "object"
    || Array.isArray(parsed)
  ) {
    throw new Error("Inherited managed OpenCode config must contain a valid JSON object.");
  }
  const config = parsed as Record<string, unknown>;
  const permission = withRuntimeToolPermissions(config.permission);
  const policy = await readSkillPolicy(policyPath);
  if (policy && permission.skill && typeof permission.skill === "object") {
    const managedIds = new Set(Object.keys(policy.desired.enabled));
    permission.skill = Object.fromEntries(Object.entries(permission.skill).filter(([id]) => !managedIds.has(id)));
  }
  return {
    ...config,
    permission,
  };
}

/**
 * Build the two OpenCode config sources used by a managed child process.
 *
 * `configPath` 选择语义保持不变：
 * - 有外部继承文件 → 用它的受管快照（引擎原生合并该文件）；
 * - 否则有动态 providers 文件 → 用它；
 * - 否则 → 受管项目配置。
 *
 * MobileWork's global providers file stays live on disk so /instance/dispose
 * can reload provider changes made after the child was spawned. 因此动态 providers
 * 文件作为 configPath 时，inline 里不能带 provider 启动快照。
 *
 * `inlineConfig` 只由 `composeManagedEngineInlineConfig` 生成，分层固定为
 * hostInherited < productRuntime < runtimeOverlays：继承的 CONTENT 不再能整块顶掉
 * agent.build / default_agent / permission / compaction / 内置 plugin 等产品
 * 运行时配置。
 */
type ManagedOpencodeConfigInput = {
  config: ServerConfig;
  workspaceId: string;
  cwd: string;
  inheritedConfigPath?: string;
  inheritedConfigContent?: string;
};

function managedConfigSource(input: ManagedOpencodeConfigInput) {
  const inherited = input.inheritedConfigPath?.trim();
  const providers = input.config.globalProvidersPath?.trim();
  return {
    configPath: inherited || providers || mobileworkConfigPath(input.cwd),
    providerConfigPathSelected: !inherited && Boolean(providers),
  };
}

/** 初始化写入只在明确启动时执行；兼容检查复用下面的读取与合成。 */
export async function prepareManagedOpencodeConfig(input: ManagedOpencodeConfigInput): Promise<ManagedOpencodeConfig> {
  // Seed the projection before spawning the engine. The runtime DB is the
  // previous account projection until the renderer reconciles its registry.
  // Existing pending choices stay pending; never replace a published run policy.
  const policyPath = mobileworkSkillPolicyPath(serverEnvironment(input.config));
  if (!await readSkillPolicy(policyPath)) {
    const permissions = runtimeSkillPermission(await readRuntimeOpencodeConfig(input.config, input.workspaceId));
    const enabled = Object.keys(permissions).length
      ? Object.fromEntries(Object.entries(permissions).map(([id, permission]) => [id, permission === "allow"]))
      : Object.fromEntries((await listSkills(input.cwd, true)).map(skill => [skill.name, true]));
    const snapshot = createSkillSnapshot(enabled);
    await writeSkillPolicy({ version: 1, desired: snapshot, published: snapshot }, policyPath);
  }
  const source = managedConfigSource(input);
  if (source.providerConfigPathSelected) {
    await ensureDynamicProviderConfig(source.configPath);
  } else if (!input.inheritedConfigPath?.trim()) {
    await ensureMobileworkRuntimeConfig(input.cwd);
  }
  return readManagedOpencodeConfig(input);
}

/** 为指定工作区构造候选，不初始化文件或改动已发布的技能策略。 */
export async function readManagedOpencodeConfig(input: ManagedOpencodeConfigInput): Promise<ManagedOpencodeConfig> {
  const { configPath, providerConfigPathSelected } = managedConfigSource(input);
  const inheritedConfigContent = input.inheritedConfigContent;

  const hostInherited = inheritedConfigContent?.trim()
    ? await sanitizeHostInheritedInlineConfig(inheritedConfigContent, mobileworkSkillPolicyPath(serverEnvironment(input.config)))
    : undefined;
  const productRuntime = await buildOpenworkRuntimeConfigObject(
    input.config,
    input.workspaceId,
  );
  const compose = (runtime: ManagedEngineConfigObject) => {
    const composed = composeManagedEngineInlineConfig({
      hostInherited,
      productRuntime: runtime,
      runtimeOverlays: providerConfigPathSelected ? { omit: ["provider"] } : undefined,
    });
    return { ...composed, plugin: withManagedBuiltinPlugins(composed.plugin) };
  };
  // runtime-model 接口只同步工作区偏好，不要求重启。实际启动仍注入该默认值；
  // 比较时只排除这个来源，外部继承的 model 仍参与同一组合规则。
  const compatibilityRuntime = { ...productRuntime };
  delete compatibilityRuntime.model;
  return {
    configPath,
    // 内置插件的安全顺序（maf-shield 最前、system-prompt 合并最后）由产品侧统一
    // 定序；合成层只决定用户插件集合，不在这里重复实现排序规则。
    inlineConfig: JSON.stringify(compose(productRuntime)),
    compatibilityConfig: compose(compatibilityRuntime),
  };
}

export function managedOpencodeConfigsEqual(left: ManagedOpencodeConfig, right: ManagedOpencodeConfig): boolean {
  return left.configPath === right.configPath
    && isDeepStrictEqual(left.compatibilityConfig, right.compatibilityConfig);
}
