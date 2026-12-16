/**
 * 代码混淆级别开关（打包期唯一事实源）。
 *
 * 只影响 `pnpm package:electron` / `build:electron` 这类打包链路；
 * `pnpm dev` 与 `pnpm build:ui` 不经过这里，开发体验不受影响。
 *
 * 通过环境变量 `MOBILEWORK_OBFUSCATE` 选择（缺省 on）：
 *
 * - off：显式关闭，完全回退到基线。server 打包副本与主进程保持明文，不生成
 *        staging/stamp，也不做压缩或混淆。L0 清理仍然生效 —— 测试文件、sourcemap
 *        这类不该进包的产物照常被 `electron-builder.yml` 的 files 规则排除。
 * - on ：全部开启。先做 L1 压缩（去注释/空白、缩短局部名），再做 L2 字符串数组
 *        与标识符重命名（javascript-obfuscator）。不做控制流平坦化，也不引入字节码；
 *        因此仍保留正常的错误堆栈与调试能力（需要符号映射表时另行归档）。
 *
 * 只保留 off/on 两档：L2 出问题时唯一回退是 off（基线明文），不存在“只做 L1”的中间态。
 * 开关与 `MOBILEWORK_ENV`（prod/uat）正交：同一开关可以打到任一环境。
 * 非法值直接失败，不静默回落到 off —— 否则「以为开了、其实没开」比不开更危险。
 */

export const OBFUSCATE_LEVELS = ["off", "on"];

export const DEFAULT_OBFUSCATE_LEVEL = "on";

/** 固定 seed：同一 commit 的混淆产物必须可复现，不能每次打包都变。 */
export const OBFUSCATE_SEED = "mobilework-code-protection-v1";

/**
 * 把固定 seed 字符串哈希成 32 位整数，供 javascript-obfuscator 使用。
 * 同一 commit 的产物必须可复现。
 */
export function obfuscateSeedNumber() {
  let hash = 2166136261;
  for (const char of OBFUSCATE_SEED) {
    hash ^= char.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const LEVEL_DESCRIPTIONS = {
  off: "不混淆，回退到基线明文（L0 清理仍生效）",
  on: "全部开启：L1 压缩 + L2 字符串数组与标识符重命名",
};

/**
 * 解析开关。环境变量缺失或为空时回落默认值；非法值抛出可读错误。
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ level: "off" | "on", enabled: boolean, seed: string, description: string }}
 */
export function resolveObfuscateConfig(env = process.env) {
  const raw = (env.MOBILEWORK_OBFUSCATE ?? "").trim().toLowerCase();
  if (raw === "l1" || raw === "l2") {
    throw new Error(
      `MOBILEWORK_OBFUSCATE="${env.MOBILEWORK_OBFUSCATE}" 已不再支持；开关只有 off | on，on 等价于 L1 + L2。`,
    );
  }
  if (raw && !OBFUSCATE_LEVELS.includes(raw)) {
    throw new Error(
      `MOBILEWORK_OBFUSCATE="${env.MOBILEWORK_OBFUSCATE}" 不支持，只能是 ${OBFUSCATE_LEVELS.join(" | ")}。`,
    );
  }
  // 上面已排除非法取值，这里收窄为字面量联合。
  const level = /** @type {"off" | "on"} */ (raw || DEFAULT_OBFUSCATE_LEVEL);
  return {
    level,
    enabled: level === "on",
    seed: OBFUSCATE_SEED,
    description: LEVEL_DESCRIPTIONS[level],
  };
}
