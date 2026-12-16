/**
 * 内置中国模型提供商目录（按厂商分组，OpenAI 兼容协议端点）。
 * 用于「添加/修改模型」弹窗的提供商下拉；选「自定义」则由用户自填接口地址。
 * 端点为各厂商公开的 OpenAI 兼容 baseUrl，仅作预填，不含任何密钥。
 */
import { t } from "@/i18n";

export type ModelProviderPreset = {
  /** 下拉显示名，同时作为保存时的提供商名。全局唯一。 */
  label: string;
  /** OpenAI 兼容接口地址（baseUrl）。 */
  baseUrl: string;
};

export type ModelProviderGroup = {
  /** 厂商（optgroup 分组名）。 */
  vendor: string;
  providers: ModelProviderPreset[];
};

/** 「自定义」哨兵值（下拉 value）。 */
export const CUSTOM_PROVIDER_VALUE = "__custom__";

const MODEL_PROVIDER_DEFINITIONS = [
  {
    vendorKey: "mw_settings.models.vendor.alibaba",
    providers: [
      { labelKey: "mw_settings.models.provider.dashscope", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
    ],
  },
  {
    vendorKey: "mw_settings.models.vendor.zhipu",
    providers: [{ labelKey: "mw_settings.models.provider.zhipu", baseUrl: "https://open.bigmodel.cn/api/paas/v4" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.deepseek",
    providers: [{ labelKey: "mw_settings.models.provider.deepseek", baseUrl: "https://api.deepseek.com/v1" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.moonshot",
    providers: [{ labelKey: "mw_settings.models.provider.moonshot", baseUrl: "https://api.moonshot.cn/v1" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.bytedance",
    providers: [{ labelKey: "mw_settings.models.provider.volcengine", baseUrl: "https://ark.cn-beijing.volces.com/api/v3" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.baidu",
    providers: [{ labelKey: "mw_settings.models.provider.qianfan", baseUrl: "https://qianfan.baidubce.com/v2" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.tencent",
    providers: [{ labelKey: "mw_settings.models.provider.hunyuan", baseUrl: "https://api.hunyuan.cloud.tencent.com/v1" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.iflytek",
    providers: [{ labelKey: "mw_settings.models.provider.spark", baseUrl: "https://spark-api-open.xf-yun.com/v1" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.minimax",
    providers: [{ labelKey: "mw_settings.models.provider.minimax", baseUrl: "https://api.minimax.chat/v1" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.lingyi",
    providers: [{ labelKey: "mw_settings.models.provider.lingyi", baseUrl: "https://api.lingyiwanwang.com/v1" }],
  },
  {
    vendorKey: "mw_settings.models.vendor.siliconflow",
    providers: [{ labelKey: "mw_settings.models.provider.siliconflow", baseUrl: "https://api.siliconflow.cn/v1" }],
  },
];

export function getModelProviderGroups(): ModelProviderGroup[] {
  return MODEL_PROVIDER_DEFINITIONS.map((group) => ({
    vendor: t(group.vendorKey),
    providers: group.providers.map((provider) => ({
      label: t(provider.labelKey),
      baseUrl: provider.baseUrl,
    })),
  }));
}

export function findProviderPresetByLabel(label: string): ModelProviderPreset | undefined {
  return getModelProviderGroups().flatMap((group) => group.providers).find((provider) => provider.label === label);
}

/** 反查：已知 baseUrl 命中哪个内置预设（用于「修改」时回填下拉）。 */
export function findProviderPresetByBaseUrl(baseUrl: string): ModelProviderPreset | undefined {
  const normalized = baseUrl.trim().replace(/\/+$/, "");
  for (const group of getModelProviderGroups()) {
    for (const p of group.providers) {
      if (p.baseUrl.replace(/\/+$/, "") === normalized) return p;
    }
  }
  return undefined;
}
