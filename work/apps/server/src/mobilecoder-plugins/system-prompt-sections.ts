/**
 * system prompt 段登记表（统一入口）。
 *
 * 背景：wire 上的 system 由引擎 `LLMRequestPrep.prepare` 拼装，插件只能 `push` 追加；
 * 链尾的 `mobilework-system-prompt-merge` 负责把多条收成一条并按层重排。重排需要知道
 * **每一段属于哪一层**，而 hook 的契约是 `{ system: string[] }` —— 字符串挂不了属性，
 * 层信息也绝不能写进文本（会被引擎发给模型）。于是层信息走"侧信道"：以数组实例为键，
 * 在旁的登记表里记 `{ id, layer, text }`。
 *
 * **登记表必须挂在 `globalThis`，不能用模块级变量**：每个插件被 `bun build` 打成独立入口时，
 * 多入口共用的模块会被内联进每个入口（实测不产出共享 chunk），模块级变量在链尾插件里是
 * 另一份副本，登记将永远读不到。`Symbol.for` 保证跨副本的键一致。
 *
 * @module
 */

/** 段的可变性层级：静态 → 半静态 → 动态 → 尾锚。 */
export type SystemPromptLayer = "static" | "semi" | "dynamic" | "control";

export type SystemPromptSection = {
  /** 稳定 id：用于同一步去重、日志与测试断言（不进 wire）。 */
  id: string;
  layer: SystemPromptLayer;
  /** 段文本，原样下传，一个字节都不改。 */
  text: string;
};

const STORE_KEY = Symbol.for("mobilework.system-prompt-sections");

type SectionStore = WeakMap<string[], Map<string, SystemPromptSection>>;

function sectionStore(): SectionStore {
  const globals = globalThis as unknown as Record<symbol, unknown>;
  const existing = globals[STORE_KEY];
  // 断言不可避免：globalThis 的 symbol 索引只能是 unknown（仓库禁 any）。
  if (existing) return existing as SectionStore;
  const created: SectionStore = new WeakMap();
  globals[STORE_KEY] = created;
  return created;
}

/**
 * 贡献者唯一入口：把段原样 push 进 `output.system`，同时在登记表里记下它的层。
 *
 * 同一步里同一个 `id` 重复声明只认第一次（引擎重试或插件重复调用时不会重复注入）。
 */
export function declareSystemSection(
  output: { system: string[] },
  section: SystemPromptSection,
): void {
  const store = sectionStore();
  const sections = store.get(output.system) ?? new Map<string, SystemPromptSection>();
  if (sections.has(section.id)) return;
  output.system.push(section.text);
  sections.set(section.id, section);
  store.set(output.system, sections);
}

/** 链尾合成插件唯一读取口；取出即清空，避免同一数组被二次消费。 */
export function takeSystemSections(system: string[]): SystemPromptSection[] {
  const store = sectionStore();
  const sections = store.get(system);
  if (!sections) return [];
  store.delete(system);
  return [...sections.values()];
}
