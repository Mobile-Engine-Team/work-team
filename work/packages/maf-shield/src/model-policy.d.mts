/** 从 models.json 解出的开关策略。 */
export interface MafModelPolicy {
  /** 官方（内置）模型的总开关。内置模型的定义由代码持有、从不落盘，所以它们只有
   *  这一个整体开关，没有逐模型字段。 */
  officialMaf: boolean;
  /** 用户自建模型的 id → 该模型是否开启 MAF。未列出的 id 走 officialMaf。 */
  byId: Map<string, boolean>;
}

/** 官方与自定义模型共用的本机默认值。 */
export const DEFAULT_MAF_ENABLED: false;

/** 仅采纳显式布尔开关，缺失字段或非法值使用默认值。 */
export function resolveMafEnabled(value: unknown): boolean;

/** 文件缺失或无法读取时使用默认策略。 */
export function defaultMafModelPolicy(): MafModelPolicy;

/** 解析 models.json 的内容，保留显式选择，未配置的开关默认关闭。 */
export function parseMafModelPolicy(raw: unknown): MafModelPolicy;

/** 某个 provider 的流量是否要过 MAF；未登记的 id 跟随官方总开关。 */
export function isMafEnabledForProvider(policy: MafModelPolicy, providerId: string): boolean;

/** provider 未知时的判定口径：按官方总开关。 */
export function isMafEnabledForUnknownProvider(policy: MafModelPolicy): boolean;
