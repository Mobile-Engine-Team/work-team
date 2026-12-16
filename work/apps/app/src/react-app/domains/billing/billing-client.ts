export type PlanTier = "trial" | "pro" | "team";

export type PlanInfo = {
  id: PlanTier;
  name: string;
  priceLabel: string;
  cadence: string;
  features: string[];
  current?: boolean;
  highlight?: boolean;
};

export type UsageSummary = {
  creditsBalance: number;
  creditsUsedThisMonth: number;
  planLabel: string;
  planDescription: string;
  lifetimeEarned: number;
  nextResetAt: string;
};

const MOCK_PLANS: PlanInfo[] = [
  {
    id: "trial",
    name: "体验版",
    priceLabel: "¥0",
    cadence: "/ 月",
    current: true,
    features: ["每月 5,000 积分", "3 个自定义专家", "10 个自动化任务", "本地任务执行"],
  },
  {
    id: "pro",
    name: "专业版",
    priceLabel: "¥99",
    cadence: "/ 月",
    highlight: true,
    features: [
      "每月 50,000 积分",
      "无限自定义专家",
      "100 个自动化任务",
      "云端 + 本地执行",
      "优先工单响应",
    ],
  },
  {
    id: "team",
    name: "团队版",
    priceLabel: "联系销售",
    cadence: "",
    features: ["共享积分池", "团队空间与协作", "SSO 与审计日志", "专属客户成功"],
  },
];

const USAGE_KEY = "mobilework.billing.usage.mock";
const PLAN_KEY = "mobilework.billing.plan";

const PLAN_USAGE_DEFAULTS: Record<PlanTier, UsageSummary> = {
  trial: {
    creditsBalance: 2545,
    creditsUsedThisMonth: 2545,
    planLabel: "体验版",
    planDescription: "体验版·每月5,000积分·3个自定义专家·10个自动化任务",
    lifetimeEarned: 3785,
    nextResetAt: "2026-07-01T00:00:00.000Z",
  },
  pro: {
    creditsBalance: 47500,
    creditsUsedThisMonth: 2500,
    planLabel: "专业版",
    planDescription: "专业版·每月50,000积分·无限自定义专家·100个自动化任务",
    lifetimeEarned: 52000,
    nextResetAt: "2026-07-01T00:00:00.000Z",
  },
  team: {
    creditsBalance: 250000,
    creditsUsedThisMonth: 12000,
    planLabel: "团队版",
    planDescription: "团队版·共享积分池·团队空间与协作·SSO与审计日志",
    lifetimeEarned: 320000,
    nextResetAt: "2026-07-01T00:00:00.000Z",
  },
};

function billingEnabled(): boolean {
  return String(import.meta.env.VITE_MOBILEWORK_BILLING_ENABLED ?? "0").trim() === "1";
}

export function isBillingEnabled(): boolean {
  return billingEnabled();
}

function readCurrentPlanTier(): PlanTier {
  if (typeof window === "undefined") return "trial";
  const stored = window.localStorage.getItem(PLAN_KEY);
  if (stored === "pro" || stored === "team" || stored === "trial") return stored;
  return "trial";
}

function writeUsageForPlan(planId: PlanTier) {
  if (typeof window === "undefined") return;
  const defaults = PLAN_USAGE_DEFAULTS[planId];
  window.localStorage.setItem(USAGE_KEY, JSON.stringify(defaults));
}

function readStoredUsage(): UsageSummary | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(USAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as UsageSummary;
  } catch {
    return null;
  }
}

export async function fetchPlans(_accountId: string | null): Promise<PlanInfo[]> {
  const current = readCurrentPlanTier();
  return MOCK_PLANS.map((plan) => ({ ...plan, current: plan.id === current }));
}

export async function createUpgradeCheckout(planId: PlanTier): Promise<{ url: string } | { ok: true }> {
  if (planId === "team") {
    return { url: "mailto:sales@mobilework.cn?subject=MobileWork%20团队版咨询" };
  }
  if (typeof window !== "undefined") {
    window.localStorage.setItem(PLAN_KEY, planId);
    writeUsageForPlan(planId);
  }
  return { ok: true };
}

export async function fetchUsageSummary(_accountId: string | null): Promise<UsageSummary> {
  const tier = readCurrentPlanTier();
  const defaults = PLAN_USAGE_DEFAULTS[tier];
  const stored = readStoredUsage();
  if (!stored) return defaults;
  return {
    ...stored,
    planLabel: defaults.planLabel,
    planDescription: defaults.planDescription,
  };
}
