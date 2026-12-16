/**
 * 会话框工具栏下拉面板边框 SSOT（模式 / 技能 / 专家 / 工具 / 知识库 / 模型 / 工作空间 / 权限）。
 * 独立小文件，避免 picker presentation 测试拉入 composer-icons 的图片资源。
 * 外形对齐 MasterGo 912:35441：圆角 8px、阴影 0 0 10px rgba(0,0,0,0.1)。
 *
 * - 浅色：透明描边 + 柔和阴影
 * - 深色：描边 --mw-divider（#444548）+ 同款阴影
 */
export const COMPOSER_DROPDOWN_PANEL_SHADOW = "shadow-[0_0_10px_rgba(0,0,0,0.1)]";

export const COMPOSER_DROPDOWN_PANEL_BORDER =
  "border border-transparent dark:border-[color:var(--mw-divider)]";

/** border + shadow 一并套用。 */
export const COMPOSER_DROPDOWN_PANEL_CHROME = `${COMPOSER_DROPDOWN_PANEL_BORDER} ${COMPOSER_DROPDOWN_PANEL_SHADOW}`;

/**
 * 技能 / 专家 / 工具卡片 ⋮ 菜单面板底（浅色 surface；深色 --mw-dropdown-surface #444548）。
 * 与账户菜单 / 会话框下拉同色阶，避免吃近黑 --mw-surface。
 */
export const MARKET_CARD_MENU_PANEL_SURFACE =
  "border border-[var(--mw-gray-7)] bg-[var(--mw-surface)] shadow-[0_12px_32px_rgba(20,36,58,0.12)] dark:border-[color:var(--mw-divider)] dark:bg-[var(--mw-dropdown-surface)] dark:shadow-[0_0_10px_rgba(0,0,0,0.1)]";
