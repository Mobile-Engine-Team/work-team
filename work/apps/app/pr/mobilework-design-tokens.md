# MobileWork 设计规范（中移信息设计规范对齐）

> 来源：MasterGo「中移信息设计规范」画板（颜色 / 色彩使用规范 / 字体 / Base 按钮）。
> 本文是项目的设计 token 单一事实来源，落地于：
> - CSS token 中枢：`apps/app/src/app/index.css`（`--mw-*` / `--dls-*`）
>
> 改色优先改 token 中枢，业务代码用 `var(--mw-brand)` / Tailwind `primary` / `text-dls-*`，
> 避免再硬编码十六进制。

## 1. 主题色（蓝 C1）

品牌色为 **`#1890FF`**（「蓝/C1/品牌色」），取代旧的 `#0052D9`。

| Token | 值 | 用途 |
|-------|------|------|
| `--mw-brand-50`  | `#F5FAFF` | 最浅底（选中行/悬浮面） |
| `--mw-brand-100` | `#CFE8FF` | 浅底 |
| `--mw-brand-200` | `#A1D2FF` | |
| `--mw-brand-300` | `#73BCFF` | |
| `--mw-brand-400` | `#45A6FF` | brand-light |
| **`--mw-brand-500`** | **`#1890FF`** | **品牌色 / 默认主色** |
| `--mw-brand-600` | `#1675CC` | hover / brand-dark |
| `--mw-brand-700` | `#145999` | active / pressed |
| `--mw-brand-800` | `#0F3D66` | |
| `--mw-brand-900` | `#091F33` | 深底 |
| `--mw-brand-bg`  | `#E5F3FF` | ghost-primary 按钮底（如「新建任务」） |
| `--mw-row-active-bg` | `#EFF4FE` | 侧栏菜单/任务选中底（MasterGo 918:64615，实色；深色半透明蓝） |
| `--mw-panel-header-bg` | `#F1F9FF` | HITL 浮窗标题栏（执行步骤 / 权限审批） |
| `--mw-gradient`  | `linear-gradient(135deg, #1890FF, #45A6FF)` | 品牌渐变 |

派生：`--primary` / `--ring` / `--dls-accent` / `--sidebar-primary` 均由 `--mw-brand` 驱动；
`--dls-accent-rgb: 24 144 255`。

## 2. 文字 & 图标灰阶

| Token | 值 | 用途 |
|-------|------|------|
| `--mw-gray-1` | `#121314` | 主文字（Gray1 / primary） |
| `--mw-gray-2` | `#383C40` | 次级文字 / 图标（Gray2 / secondary） |
| `--mw-gray-3` | `#7C8085` | 占位 / 辅助（Gray3） |
| `--mw-gray-4` | `#AAAEB2` | 说明 / caption（Gray4 / placeholder） |
| `--mw-divider` | `#F1F2F3` | 组内分割线 |
| `--mw-card-line` | `#E5E6EB` | 默认边框 |

中性面/边框（色彩使用规范）：页面底 `#F9FAFC`、组件底 `#F5F7FA`、次容器 `#EFF3F8`、
分割线 `#E7EBF0`、边框 `#DCE1E6` / `#DCDCDC`。

## 3. 功能色

| 语义 | 值 |
|------|------|
| 成功 success | `#00D68F` |
| 警告 warning | `#FF6B35` |
| 危险 danger  | `#F53F3F` |

## 4. 字体 / 字阶 / 行高

字体族：**PingFang SC**（macOS）/ **Microsoft YaHei**（Windows）。

| 语义 | 字号 / 行高 | 字重 |
|------|------------|------|
| 标题（品牌名等） | 18px / auto | 600 |
| 正文1 | 16px / 24px | 400 |
| 正文2 | 14px / 22px | 400 |
| 说明3 | 12px / 20px | 400 |

## 5. 按钮（Base/Button）

状态：Normal / Hover / Active / Disabled；尺寸：Large / Normal / Small。

| 类型 | Normal | Hover | Active | Disabled |
|------|--------|-------|--------|----------|
| 主按钮（填充） | 底 `#1890FF` 字白 | 底 `#1675CC` | 底 `#145999` | 底 `#A1D2FF` 字白 |
| 次按钮 / ghost-primary | 底 `#E5F3FF` 边 `#1890FF` 字 `#1890FF` | 底 `#CFE8FF` | 底 `#A1D2FF` | 字/边 `#AAAEB2` |
| 文本按钮 | 字 `#1890FF` | 字 `#1675CC` | 字 `#145999` | 字 `#AAAEB2` |

圆角：常规按钮 4px；卡片/容器沿用 `--dls-radius`。
