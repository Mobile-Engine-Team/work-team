const ALL_SCENES = "all";
const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");

export type SceneFilterState = {
  domain: string;
  subdomain: string;
  scene: string;
};

export type FeaturedSceneConfig = {
  key: string;
  label: string;
  title: string;
  subtitle: string;
  filter: SceneFilterState;
  imageSrc: string;
  imagePosition: string;
  tint: string;
  itemKeys?: string[];
};

function makeSceneFilter(domain: string, subdomain = ALL_SCENES, scene = ALL_SCENES): SceneFilterState {
  return { domain, subdomain, scene };
}

export const FEATURED_SCENES: FeaturedSceneConfig[] = [
  {
    key: "featured-research-design",
    label: "研发设计",
    title: "研发设计",
    subtitle: "产品、设计、开发与测试协同",
    filter: makeSceneFilter("研发设计领域"),
    imageSrc: `${ASSET_BASE}mobilework-home-bg.png`,
    imagePosition: "42% 44%",
    tint:
      "linear-gradient(180deg, rgba(224, 244, 255, 0.18) 0%, rgba(255, 255, 255, 0.84) 72%, #fff 100%), linear-gradient(135deg, rgba(199, 234, 255, 0.78) 0%, rgba(255, 255, 255, 0.18) 62%)",
    itemKeys: ["team:design-engine", "team:mvp-dev-expert-team", "expert:accessibility-auditor"],
  },
  {
    key: "featured-network-ops",
    label: "网络运营",
    title: "网络运营",
    subtitle: "云资源、链路质量与稳定性运营",
    filter: makeSceneFilter("网络运营领域"),
    imageSrc: `${ASSET_BASE}mobilework-home-bg.png`,
    imagePosition: "58% 46%",
    tint:
      "linear-gradient(180deg, rgba(232, 248, 242, 0.12) 0%, rgba(255, 255, 255, 0.84) 72%, #fff 100%), linear-gradient(135deg, rgba(208, 244, 230, 0.78) 0%, rgba(255, 255, 255, 0.12) 66%)",
    itemKeys: ["team:cloud-ops-team", "team:rum-fullstack-team", "expert:cat-network-quality-analyst"],
  },
  {
    key: "featured-marketing-service",
    label: "营销服务",
    title: "营销服务",
    subtitle: "内容传播、增长转化与客户服务",
    filter: makeSceneFilter("营销服务领域"),
    imageSrc: `${ASSET_BASE}mobilework-home-bg.png`,
    imagePosition: "72% 42%",
    tint:
      "linear-gradient(180deg, rgba(255, 241, 219, 0.18) 0%, rgba(255, 255, 255, 0.86) 72%, #fff 100%), linear-gradient(135deg, rgba(255, 229, 192, 0.76) 0%, rgba(255, 255, 255, 0.14) 64%)",
    itemKeys: ["team:ai-content-creator-team", "team:content-distribution-team", "team:marketing-campaign-team"],
  },
  {
    key: "featured-business-management",
    label: "经营管理",
    title: "经营管理",
    subtitle: "战略、财务、法务与组织管理",
    filter: makeSceneFilter("经营管理领域"),
    imageSrc: `${ASSET_BASE}mobilework-home-bg.png`,
    imagePosition: "84% 45%",
    tint:
      "linear-gradient(180deg, rgba(239, 232, 255, 0.16) 0%, rgba(255, 255, 255, 0.86) 72%, #fff 100%), linear-gradient(135deg, rgba(226, 214, 255, 0.78) 0%, rgba(255, 255, 255, 0.14) 62%)",
    itemKeys: ["team:opc-team", "team:a-share-analysis", "team:chatlaw-team"],
  },
];

export const DEFAULT_FEATURED_SCENE_ORDER = FEATURED_SCENES.map((scene) => scene.key);

export function sortFeaturedScenes<T extends { key: string }>(scenes: T[], order: string[]): T[] {
  if (order.length === 0) return scenes;
  const index = new Map(order.map((key, position) => [key, position]));
  return [...scenes].sort((left, right) => {
    const leftIndex = index.get(left.key) ?? 999;
    const rightIndex = index.get(right.key) ?? 999;
    return leftIndex - rightIndex;
  });
}

export function featuredSceneLabel(key: string): string {
  return FEATURED_SCENES.find((scene) => scene.key === key)?.label ?? key;
}
