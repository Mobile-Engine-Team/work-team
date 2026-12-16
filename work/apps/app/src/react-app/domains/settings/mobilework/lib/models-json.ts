import type { ModelAuth, ModelConfig } from "@/react-app/domains/auth/mobilework-client";

/**
 * 设置 → 模型页「本地配置文件」弹窗的纯逻辑：把模型列表投影成可编辑 JSON、
 * 把编辑结果解析回 ModelConfig[]、再合并回整份列表。
 *
 * 为什么单独成模块：这里的每条校验都在防一种**静默失败**（保存看着成功、实际没生效），
 * 而弹窗本身是 React 组件、不好直接测。逻辑抽出来后由 scripts/models-json.test.ts 覆盖。
 */

/** 弹窗只编辑用户自建模型；内置模型的定义由代码持有（store.mjs DEFAULT_MODELS）。 */
function isUserModel(model: ModelConfig): boolean {
  return model.builtin !== true;
}

/**
 * 生成弹窗初始文本：只保留用户自建模型，并剥掉 `builtin` 字段。
 *
 * `builtin` 是 listModels() 附加的瞬态标记（落盘时 persistUserModels 本来就会 strip），
 * 展示出来只会诱导用户去改它，改了又不起作用。
 */
export function toModelsJsonText(models: ModelConfig[]): string {
  const userModels = models.filter(isUserModel).map((model) => {
    const { builtin: _builtin, ...rest } = model;
    return rest;
  });
  return JSON.stringify(userModels, null, 2);
}

/**
 * 把整份展示列表里的用户模型整体替换掉，内置项原样保留。
 *
 * 内置项**必须**带回去：saveModels 的契约是「渲染进程发来整份展示列表」，它靠列表里
 * 内置项的 `enabled === false` 重建 defaultDisabled。只传用户模型会让 defaultDisabled
 * 变成空，用户此前关掉的内置模型会自己弹回来。
 */
export function mergeUserModels(current: ModelConfig[], userModels: ModelConfig[]): ModelConfig[] {
  return [...current.filter((m) => !isUserModel(m)), ...userModels];
}

const ERROR_KEY_PREFIX = "mw_settings.models.";

export type ModelsJsonError = {
  /** 完整 i18n key，配合 params 交给 t() 渲染。 */
  key: string;
  params?: Record<string, string | number>;
};

export type ParseModelsJsonResult =
  | { ok: true; models: ModelConfig[] }
  | { ok: false; error: ModelsJsonError };

function fail(key: string, params?: Record<string, string | number>): ParseModelsJsonResult {
  return { ok: false, error: { key: `${ERROR_KEY_PREFIX}${key}`, params } };
}

/** 取一个字段的 trim 结果；非字符串一律当空，交由必填校验报错。 */
function trimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function normalizedLimit(value: unknown): ModelConfig["limit"] | null {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  if (Object.keys(value).some((key) => key !== "input" && key !== "output")) return null;
  const input = positiveInteger(Reflect.get(value, "input"));
  const output = positiveInteger(Reflect.get(value, "output"));
  if (Reflect.has(value, "input") && input === undefined) return null;
  if (Reflect.has(value, "output") && output === undefined) return null;
  return input === undefined && output === undefined ? undefined : { input, output };
}

/**
 * 凭据是否齐全。与卡片列表用的 modelCredsOk（models.tsx）同规则：
 * 非 bearer 的鉴权把真实密钥放在 auth 里，apiKey 恒为空，不能只看 apiKey。
 */
function credsOk(model: { apiKey?: unknown; auth?: ModelAuth }): boolean {
  const auth: ModelAuth = model.auth ?? { type: "bearer" };
  if (auth.type === "panzhi") return Boolean(auth.appId && auth.appKey);
  if (auth.type === "gateway") return Boolean(auth.appId && auth.appKey);
  if (auth.type === "juzhi") return Boolean(auth.apiKey && auth.apiSecret && auth.modelId);
  return trimmed(model.apiKey).length > 0;
}

/** 必填字段，缺任意一个模型都无法工作。顺序即报错时的检查顺序。 */
const REQUIRED_FIELDS = ["id", "name", "baseUrl", "modelId"] as const;

/**
 * 解析弹窗内容。返回 i18n key 而不是成品文案，保持本模块与 React / i18n 运行时解耦。
 *
 * 校验比「随便存下」严，是刻意的：不合格的条目 isProjectableModel 会判 false、
 * 根本不会写进 providers.jsonc —— 保存后「看着成功、实际没有」，正是要消灭的静默失败。
 */
export function parseModelsJson(
  text: string,
  options: { builtinIds: readonly string[] },
): ParseModelsJsonResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail("json_invalid");
  }
  if (!Array.isArray(parsed)) return fail("json_array_required");

  const builtinIds = new Set(options.builtinIds);
  const seenIds = new Set<string>();
  const models: ModelConfig[] = [];

  for (let index = 0; index < parsed.length; index++) {
    // 报错里用 1-based 序号：用户数的是「第几项」，不是数组下标。
    const position = index + 1;
    const raw: unknown = parsed[index];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return fail("json_entry_invalid", { index: position });
    }
    const entry = raw as Partial<ModelConfig>;

    for (const field of REQUIRED_FIELDS) {
      if (trimmed(entry[field]).length === 0) {
        return fail("json_missing_field", { index: position, field });
      }
    }

    const id = trimmed(entry.id);
    if (builtinIds.has(id)) {
      // 必须拦：saveModels 按 id 判定内置，撞名的条目会被当成「内置开关」吞掉，
      // 用户在这里改的 baseUrl/key 会凭空消失且不报错。
      return fail("json_builtin_id", { index: position, id });
    }
    if (seenIds.has(id)) return fail("json_duplicate_id", { index: position, id });
    seenIds.add(id);

    if (!credsOk(entry)) return fail("json_missing_creds", { index: position, id });

    const limit = normalizedLimit(entry.limit);
    if (limit === null) return fail("json_invalid_limit", { index: position });

    models.push({
      ...entry,
      id,
      name: trimmed(entry.name),
      baseUrl: trimmed(entry.baseUrl),
      modelId: trimmed(entry.modelId),
      apiKey: typeof entry.apiKey === "string" ? entry.apiKey : "",
      enabled: entry.enabled !== false,
      builtin: false,
      limit,
    } as ModelConfig);
  }

  return { ok: true, models };
}
