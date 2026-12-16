/** 单滚动三级 sticky 堆叠偏移量（app-sidebar regionsScroll 容器内）。
 *  L1 工作任务标题 sticky top=0（含块=整个滚动容器，永驻顶）；
 *  L2 工作空间标题 sticky top=TASK_HEADER_HEIGHT（含块=空间 section）；
 *  L3 工作空间行头 sticky top=TASK_HEADER_HEIGHT+WORKSPACE_HEADER_HEIGHT（含块=各行，天然替换上一条）。 */
export const TASK_HEADER_HEIGHT = 28;
export const WORKSPACE_HEADER_HEIGHT = 32;
/** 任务列表默认显示条数（"查看更多"截断点；超过才显示查看更多/收起按钮）。 */
export const TASKS_MIN_COUNT = 5;
/** "查看更多"/"收起"操作按钮高度。 */
export const TASK_ACTION_HEIGHT = 28;
/** 侧栏分区横线：浅 #F1F2F3 / 深 #444548（--mw-divider），统一用 bg 勿混 border / 硬编码色。 */
export const SIDEBAR_SECTION_DIVIDER_CLASS = "h-px bg-[var(--mw-divider)]";
