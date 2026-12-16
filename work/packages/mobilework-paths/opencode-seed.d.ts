export function resolveOpencodePluginSeedDir(
  env?: NodeJS.ProcessEnv,
): string | null;

export type OpencodePluginSeedResult = {
  ok: boolean;
  npmrcCreated: boolean;
  seeded: boolean;
  reason?: "already-seeded" | "no-seed-dir" | "incomplete-seed";
  diagnostic?: string;
};

/** 原子复制当前引擎使用的完整 zod；原生插件接口由 mobile-coder 自身管理。 */
export function ensureOpencodePluginSeed(options: {
  dir: string;
  seedDir?: string | null;
  env?: NodeJS.ProcessEnv;
}): Promise<OpencodePluginSeedResult>;
