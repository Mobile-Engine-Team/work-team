/**
 * MobileWork brand constants — single source of truth for the user-visible
 * product identity. White-label rule: the UI must never surface the upstream
 * engine names (OpenWork / OpenCode / Cowork). Internal package names and
 * technical identifiers are intentionally left untouched.
 */

export const PRODUCT_NAME = String(import.meta.env.VITE_MOBILEWORK_PRODUCT_NAME);
/** User-visible product version (MW-Vx.y.z). Injected at build from constants.json. */
export const PRODUCT_VERSION = String(import.meta.env.VITE_MOBILEWORK_PRODUCT_VERSION ?? "MW-V1.0.1");
export const PRODUCT_TAGLINE = "AI原生智能办公工作台";
export const PRODUCT_COPYRIGHT = `© 2026 中国移动 · ${PRODUCT_NAME} 智能办公平台`;

/** User-visible feedback form (override via VITE_MOBILEWORK_FEEDBACK_URL). */
export const DEFAULT_FEEDBACK_URL = "https://support.mobilework.cn/feedback";

export type ChangelogEntry = {
  version: string;
  date: string;
  highlights: string[];
};

/** In-app release notes — never link to upstream OpenWork GitHub releases. */
export const PRODUCT_CHANGELOG: ChangelogEntry[] = [
  {
    version: "MW-V1.0.1",
    date: "2026-10-31",
    highlights: [
      "mw_settings.changelog.1_1.expert_workspace",
      "mw_settings.changelog.1_1.automation",
      "mw_settings.changelog.1_1.knowledge_center",
      "mw_settings.changelog.1_1.settings_center",
    ],
  },
  {
    version: "MW-V1.0.0",
    date: "2026-05-01",
    highlights: [
      "mw_settings.changelog.1_0.launch",
      "mw_settings.changelog.1_0.navigation",
      "mw_settings.changelog.1_0.desktop_design",
    ],
  },
];

/** 通用品牌标识供注册、引导与紧凑进度等入口使用；按 BASE_URL 兼容桌面与网页。 */
const BRAND_MARK_FILE = "jiutian-logo.svg";
const ASSET_BASE = (import.meta.env.BASE_URL || "/").replace(/\/?$/, "/");
export const BRAND_MARK_SRC = `${ASSET_BASE}${BRAND_MARK_FILE}`;

/** 侧栏使用独立的横版标识，登录与启动页共用另一份横版标识。 */
export const SIDEBAR_BRAND_MARK_SRC = `${ASSET_BASE}sidebar-brand-logo.svg`;
export const AUTH_BRAND_MARK_SRC = `${ASSET_BASE}auth-brand-logo.svg`;

/** 首页欢迎区标识自带底色与圆角，直接完整展示。 */
const WELCOME_HERO_MARK_FILE = "welcome-brand-mark.svg";
export const WELCOME_HERO_MARK_SRC = `${ASSET_BASE}${WELCOME_HERO_MARK_FILE}`;

/** 首页欢迎区主标题 — MasterGo 435:30572 */
export const WELCOME_HERO_TITLE = "Mobile熠动，Work智简";

/** 首页新手指引欢迎弹窗 — MasterGo 299:51815 */
export const HOME_WELCOME_TITLE = "欢迎来到 Mobile Work";
export const HOME_WELCOME_BODY =
  "MobileWork超级数字员工，一句话调动多Agent协同干活，业务能落地、经验能沉淀";
export const HOME_WELCOME_START = "开始体验";
export const HOME_WELCOME_SKIP = "跳过";
/** 点击「跳过」后的确认窗 — MasterGo 299:66154 */
export const HOME_WELCOME_SKIP_TITLE = "确认跳过指引，直接开始？";
export const HOME_WELCOME_SKIP_BODY = "跳过后将无法再次进行指引";
export const HOME_WELCOME_SKIP_MUTE = "不再提示";
export const HOME_WELCOME_SKIP_CONTINUE = "继续看指引";
export const HOME_WELCOME_SKIP_START = "直接退出";
const HOME_WELCOME_ART_FILE = "home-welcome-card.png";
export const HOME_WELCOME_ART_SRC = `${ASSET_BASE}${HOME_WELCOME_ART_FILE}`;
/** 新手指引第一步「新建任务」— MasterGo 299:51519 */
export const HOME_GUIDE_TASK_TITLE = "新建任务";
export const HOME_GUIDE_TASK_BODY = "一键发起新的智能任务，快速开始处理当前工作。";
export const HOME_GUIDE_TASK_NEXT = "下一步(1/5)";
const HOME_GUIDE_TASK_FRAME_FILE = "home-guide-task-frame.png";
const HOME_GUIDE_TASK_SHOT_FILE = "home-guide-task-shot.png";
export const HOME_GUIDE_TASK_FRAME_SRC = `${ASSET_BASE}${HOME_GUIDE_TASK_FRAME_FILE}`;
export const HOME_GUIDE_TASK_SHOT_SRC = `${ASSET_BASE}${HOME_GUIDE_TASK_SHOT_FILE}`;
/** 新手指引第二步「找到你需要的能力」— MasterGo 299:51681 */
export const HOME_GUIDE_CAPABILITY_TITLE = "找到你需要的能力";
export const HOME_GUIDE_CAPABILITY_BODY = "从专家工作区、定时任务入口，快速找到适合当前工作的能力";
export const HOME_GUIDE_CAPABILITY_NEXT = "下一步(2/5)";
const HOME_GUIDE_CAPABILITY_SHOT_FILE = "home-guide-capability-shot.png";
export const HOME_GUIDE_CAPABILITY_SHOT_SRC = `${ASSET_BASE}${HOME_GUIDE_CAPABILITY_SHOT_FILE}`;
/** 新手指引第三步「继续你的工作」— MasterGo 299:51656 */
export const HOME_GUIDE_WORKSPACE_TITLE = "继续你的工作";
export const HOME_GUIDE_WORKSPACE_BODY =
  "查看历史任务与工作空间，随时接着上一次继续处理，并持续沉淀资料与成果。";
export const HOME_GUIDE_WORKSPACE_NEXT = "下一步(3/5)";
const HOME_GUIDE_WORKSPACE_SHOT_FILE = "home-guide-workspace-shot.png";
export const HOME_GUIDE_WORKSPACE_SHOT_SRC = `${ASSET_BASE}${HOME_GUIDE_WORKSPACE_SHOT_FILE}`;
/** 新手指引第四步「场景和能力直达」— MasterGo 299:51955 */
export const HOME_GUIDE_SCENES_TITLE = "场景和能力直达";
export const HOME_GUIDE_SCENES_BODY =
  "通过场景分类与常用能力入口，快速进入日常办公、开发、设计、分析及常见办公任务";
export const HOME_GUIDE_SCENES_NEXT = "下一步(4/5)";
const HOME_GUIDE_SCENES_SHOT_FILE = "home-guide-scenes-shot.png";
export const HOME_GUIDE_SCENES_SHOT_SRC = `${ASSET_BASE}${HOME_GUIDE_SCENES_SHOT_FILE}`;
/** 新手指引第五步「开始对话」— MasterGo 299:52302（页 299:52091） */
export const HOME_GUIDE_INTRO_TITLE = "在这里开始你的新任务吧";
export const HOME_GUIDE_INTRO_BODY =
  "输入需求，也可引用文件、调用技能，让MobileWork直接开始处理并交付结果。";
export const HOME_GUIDE_INTRO_DONE = "我知道了";
const HOME_GUIDE_INTRO_SHOT_FILE = "home-guide-intro-shot.png";
export const HOME_GUIDE_INTRO_SHOT_SRC = `${ASSET_BASE}${HOME_GUIDE_INTRO_SHOT_FILE}`;

/** 会话助手头像独立于横版品牌标识，保留设计文件自带的圆形外观。 */
const AI_MESSAGE_AVATAR_FILE = "ai-message-avatar.svg";
export const AI_MESSAGE_AVATAR_SRC = `${ASSET_BASE}${AI_MESSAGE_AVATAR_FILE}`;
export const AI_MESSAGE_AVATAR_DARK_SRC = `${ASSET_BASE}ai-message-avatar-dark.svg`;

/**
 * Temporary demo user avatar, lifted from the 中移信息设计规范 hi-fi mock
 * (licy111). Placeholder until real account avatars are wired — see the user
 * row in the workbench sidebar. Replace with the live account photo later.
 */
const BRAND_DEMO_AVATAR_FILE = "mobilework-demo-avatar.png";
export const BRAND_DEMO_AVATAR_SRC = `${ASSET_BASE}${BRAND_DEMO_AVATAR_FILE}`;

/**
 * 首页-日常办公 content-area background image — the 中移信息设计规范 hi-fi 首页 底图
 * (soft blue aurora over the #F3F4FC canvas). Painted by AppShellLayout behind
 * the new-task / welcome content (the opaque-gradient sidebar covers its own
 * region). Resolved through Vite BASE_URL like the other brand assets so it
 * works under the packaged Electron (file://) build as well as web.
 */
const BRAND_HOME_BG_FILE = "mobilework-home-bg.png";
export const BRAND_HOME_BG_SRC = `${ASSET_BASE}${BRAND_HOME_BG_FILE}`;

const AUTOMATIC_LOGO_FILE = "automatic-logo.png";
export const AUTOMATIC_LOGO_SRC = `${ASSET_BASE}${AUTOMATIC_LOGO_FILE}`;
