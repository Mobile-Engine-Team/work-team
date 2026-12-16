export const MAF_CONFIG_KEYS: readonly string[];
export const MAF_RETIRED_CONFIG_KEYS: readonly string[];
export const MAF_MODERATE_PATH: string;
export type MafScreeningFacet = "input" | "streamOutput" | "tool" | "output";
export type MafScreening = Readonly<Record<MafScreeningFacet, boolean>>;
export const MAF_SCREENING_CONFIG_KEYS: Readonly<Record<MafScreeningFacet, string>>;
export const MAF_OPTIONAL_CONFIG_KEYS: readonly string[];
export const DEFAULT_MAF_SCREENING: MafScreening;
export function parseMafScreening(values: Record<string, string>): MafScreening | null;
export interface MafFacets {
  input: boolean;
  streamOutput: boolean;
  reasoning: boolean;
  tool: boolean;
  toolOutput: boolean;
  output: boolean;
}
export function readMafFacets(readEnv: (name: string) => string | undefined, screening?: MafScreening): MafFacets;

/**
 * 一次送检随请求带上的「闸门身份」：送检类别 + 当前模型 provider id。
 *
 * provider 让宿主能在**拉云端配置之前**先按本机逐模型开关拦下送检（关掉就不拉云、
 * 不出网）；缺失 = 未知模型，按本机官方总开关处理。
 */
export interface MafGate {
  facet?: MafScreeningFacet;
  provider?: string;
}

export const MAF_CONFIG_UNAVAILABLE_CODE: string;
export function stripMafCloudEnv<T extends Record<string, string | undefined>>(env: T): T;
