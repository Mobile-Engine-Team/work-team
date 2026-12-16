---
name: mobile-icon-system-design
description: |
  移动端图标系统设计技能。把一套经过验证的移动端图标设计流程固化为可重复执行步骤：
  先确定 App 领域与主题色，建立设计哲学、定义视觉规范，按统一网格纪律（24×24 viewBox、
  2px 描边、round 端帽、0.5 整数坐标）批量生成导航/操作/状态/领域四类 SVG 图标（颜色直接写入
  领域主题色），一键构建 + 自动校验 + 生成自包含 preview.html 预览页，产出可直接交付前端工程的
  独立 SVG 文件。
  This skill should be used when the user wants to design a mobile app icon system,
  generate SVG icon sets with a unified theme color, or build icon templates for an app.
  触发词：图标设计、图标系统、设计图标、移动端图标、整套图标、SVG 图标、icon design、
  图标生成、主题色图标、底部导航图标。
license: MIT
metadata:
  version: "1.0.0"
---
<!-- SPDX-License-Identifier: MIT -->

# Skill: mobile-icon-system-design

# 移动端图标系统设计 (Mobile Icon System Design)

## Overview

本技能把一套经过验证的移动端图标设计流程固化为可重复执行的步骤：先确定 App 领域并取主题色，再建立设计哲学、定义视觉规范，然后按统一网格手绘三类 SVG 图标（颜色直接写入主题色），最后生成预览页并验证。产出可直接交付前端工程使用的独立 SVG 文件。

> 参考实现：assets/templates/ 为图标模板库，构建脚本一键产出。

## 完整流程

```
1. 确定需求范围与领域主题色（图标分类与数量、领域、主题色）
2. 创建设计哲学 design-philosophy.md
3. 定义视觉规范 visual-spec.md（网格/描边/尺寸/色彩/命名）
4. 一键构建图标（build_icons.py：模板库换主题色 → 全套 SVG + 自动校验 + 自动预览页）
5. 调用 result_file 登记交付卡片（preview.html + 全部 icons/*.svg + 规范文档；用户点击卡片即可预览/下载）
```

> **输出位置（重要）**：最终生成的全部文件（design-philosophy.md、visual-spec.md、icons/*.svg、preview.html）**默认保存到当前工作空间**下的 `icon-system/` 目录，即 `<当前工作空间>/icon-system/`。`build_icons.py` 与 `check_all.py` 默认均指向该目录（工作空间解析：环境变量 `MOBILEWORK_WORKSPACE` / `OPENCODE_WORKSPACE` → 否则取当前工作目录 cwd），无需手动传 `--out`；如需改到其他位置再显式传 `--out`。

> **速度关键**：图标生成/校验/预览页全部由 `scripts/build_icons.py` 一键完成（秒级），无需逐文件手写。LLM 只负责需求确认、文档与定制图标。

## 执行约定（固定流程，每次照做，无需重新规划）

以下三条是本技能固定的操作纪律。任何一次执行都按此进行，下一步做什么由流程决定，不需要每次重新设计：

1. **批量读文件**：涉及读取多个文件了解现状时，**一次并行读取全部相关文件**（SKILL.md、scripts/*、references/*、assets/templates/**、icons/**），不逐个串行读取。
2. **批量写文件**：新增/定制图标时，**一次性把全部新图标内容想好**，一个批次全部写入模板库，再统一校验；不写一个验一个、不边写边想。
3. **合并往返验证**：改完多个文件后，只用**一条命令**完成验证：
   `python scripts/check_all.py`（默认检查 当前工作空间/icon-system；也可传 `<icon-system目录> [主题色]`）
   同时输出「校验 + 残留扫描 + 预览检查」三段结果，全过才算完成，不再分步多次命令往返。

> 流程固化：Step 1→3 一次性产出文档；Step 4 批量写入 → 一条命令合并往返验证 → 生成 → 再一条命令确认。每一步做什么是固定的，不用反复规划。

## Step 1: 确定需求范围与领域主题色

先与用户确认或自行合理推断：

- 产品类型与所属**领域**（烹饪/健身/母婴/金融/教育等）——决定主题色
- 需要的分类：导航（底部栏/页面入口）、操作（工具栏/按钮）、状态（反馈/系统提示）
- 每个分类需要的图标数量与具体名称（如不确定，采用本技能默认 **16 个 = 10 个基础图标 + 6 个领域图标**：4 导航 + 4 操作 + 2 状态，见 4.4）
- 领域专属图标：默认 **6 个**，按领域手绘，清单由 LLM 按领域确定（如烹饪 App 的锅/火/盘子/刀叉/厨师帽/汤勺），见领域图标章节
- **确定主题色**：按领域取品类视觉联想色（烹饪=食欲橙 `#EA580C`、健身=活力绿 `#15803D`、母婴=柔和米 `#D97706`、金融=沉稳蓝 `#1D4ED8`、教育=知性蓝紫 `#6D28D9`），与用户确认后定案。整套图标将直接用该颜色着色，无需任何主题切换。

## Step 2: 创建设计哲学

按以下骨架编写 `design-philosophy.md`（4-6 段，克制而完整的视觉美学宣言）：

1. **理念**：一句话核心信念（如"几何克制、少即是多")
2. **形式与空间**：网格世界的表达方式
3. **色彩与材料**：单色线条 + 语义色的主权分配
4. **节奏与层级**：导航(静)/操作(动)/状态(确) 的三段节奏
5. **工艺**：强调毫厘级校准、光学补偿、大师级执行
6. **结论**：这套视觉语法的可继承性与意义

命名规范：为体系起 1-2 个词的英文名 + 中文名（如 "Pulse · 律动")。

## Step 3: 定义视觉规范

在 `visual-spec.md` 中必须包含以下章节（完整模板见 `references/visual-spec-template.md`）：

| 章节 | 必含要点 |
|---|---|
| 设计网格 | 24×24 viewBox、关键线 2/4/12/20/22、安全区 20×20、视觉中心 y≈11.5 |
| 描边体系 | 2px 唯一线宽、round 端帽/连接、外角 R=2 |
| 标准尺寸 | 底部导航 24px / 工具栏 20px / 内联 16-18px / 状态 20px |
| 色彩体系 | 线条/填充统一使用**领域主题色**（如烹饪 `#EA580C`）；状态图标语义由图形传达（✓/!/✕），颜色与整套一致，保持单色统一 |
| 主题色规范 | 主题色取领域联想色并在规范中固定，SVG 内直接写入该色值（无运行时主题切换、无 CSS 变量层），校验脚本核对一致性 |
| 命名规则 | `nav-*` / `act-*` / `status-*` 前缀 + kebab-case |
| 绘制纪律 | 真圆片段、45°/30° 斜线、半整数坐标、2px 断口、光学重心校准 |
| 无障碍 | aria-hidden / role+title、对比度 ≥3:1、触控区 ≥44pt |
| 交付结构 | icons/ 三目录 + preview.html |

## Step 4: 一键构建图标系统（推荐路径）


**默认不逐文件手写**。用 `scripts/build_icons.py` 从模板库生成全套图标 + 自动校验 + 自动生成预览页：

```bash
# 按领域生成（自动取该领域主题色；产物默认保存到 当前工作空间/icon-system/）
python scripts/build_icons.py --domain cooking --name "App名"

# 或直接指定色值
python scripts/build_icons.py --color #EA580C --name "App名"

# 仅重新生成预览页（图标已改过时用）
python scripts/build_icons.py --preview

# 如需指定其他输出位置，才显式传 --out
python scripts/build_icons.py --domain cooking --out <其他位置>/icon-system/icons --name "App名"
```

> **输出位置（重要）**：不传 `--out` 时，全部最终产物默认生成到**当前工作空间**下的 `icon-system/` 目录（`build_icons.py` 会自动解析工作空间：环境变量 `MOBILEWORK_WORKSPACE` / `OPENCODE_WORKSPACE` → 否则取当前工作目录 cwd）。脚本完成时会打印实际输出路径。

脚本会：① 从 `assets/templates/`（10 个无颜色基础模板，占位符 `{{THEME_COLOR}}`）批量替换主题色生成 SVG；② 自动运行 `validate_svg.py` 校验一致性；③ 自动生成内联全部图标的 `preview.html`（含手绘的 `icons/domain/`）。配合 LLM 手绘的 6 个领域图标，一次产出 **16 个图标**。产出与手绘完全一致，秒级完成。

### 4.1 分类特征

| 前缀 | 类别 | 特征 |
|---|---|---|
| `nav-` | 导航 | 对称、静态、低动势 |
| `act-` | 操作 | 允许非对称动势，暗示可执行 |
| `status-` | 状态 | 闭合环 + 确定符号（对勾/叹号/问号/圆点） |
| `food-*` 等 | 领域图标 | 该领域的专属图标（默认 6 个：锅/火/盘子/刀叉/厨师帽/汤勺等），与基础图标同网格纪律、同主题色 |

### 4.2 模板 SVG 结构（直接写入领域主题色）

模板文件位于 `assets/templates/<分类>/`，颜色为占位符 `{{THEME_COLOR}}`，脚本替换为主题色（以烹饪 `#EA580C` 为例）：

```xml
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"
     fill="none" stroke="{{THEME_COLOR}}" stroke-width="2"
     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <!-- 路径内容 -->
</svg>
```

- 实心变体（如收藏星形）为 `fill="{{THEME_COLOR}}"` 且无描边属性。
- 语义性图标（状态类）可加 `role="img"` + `<title>`，装饰性图标用 `aria-hidden="true"`。
- **整套图标统一一个主题色**（`validate_svg.py` 核对一致性）；不要混用不同色值。

### 4.3 新增/定制图标（固定子流程：想好 → 一批写入 → 统一校验）

模板库未覆盖的图标，按以下**固定子流程**执行（不写一个验一个，不边写边规划）：

> **领域图标差异**：本子流程适用于基础图标（导航/操作/状态）的新增定制——复制模板、保留占位符、重跑生成。
> **领域图标（domain/）不适用**：不复制模板，手绘时直接写入主题色（非占位符）。手绘完成后用
> `python scripts/build_icons.py --preview` 重新生成预览页（自动纳入 domain/ 全部图标，默认输出到当前工作空间 icon-system/），
> 再跑 check_all 验证即可，见「领域图标不沉淀模板」章节。

1. **一次性想好全部新图标**：列出完整清单（每个图标的名称/分类/形态/实心或描边），把全部路径内容一次设计完毕。
2. **一个批次写入**：逐个复制 `assets/templates/<分类>/` 下最接近的模板，改路径内容，颜色全部保留占位符 `{{THEME_COLOR}}`；**全部新图标一次写完**再进入下一步。
3. **统一校验（一条命令，合并往返）**：`python scripts/check_all.py <icon-system目录> [主题色]`，同时出「校验 + 残留扫描 + 预览检查」三段结果，确认模板语法无误再生成。
4. **重新生成**：`python scripts/build_icons.py --domain <领域>` 重新生成全套 SVG 与预览页。
5. **再次合并往返验证**：生成后再跑一次 `python scripts/check_all.py <icon-system目录> [主题色]`，三段全过才算完成。

绘制纪律（不可妥协）：

1. 复制 `assets/templates/<分类>/` 下最接近的模板，改路径内容，颜色保留占位符 `{{THEME_COLOR}}`。
2. 圆弧必须是真圆或正椭圆片段（`A rx ry` 精确值），禁止徒手贝塞尔冒充弧线。
3. 斜线只允许 45° 与 30°（及 60°），不出现任意角。
4. 所有坐标落在 0.5 整数倍（x.0 / x.5），保证 1x 渲染清晰。
5. 两端开放的线段留足 2px 断口，避免视觉粘连。
6. 对勾、箭头等符号的光学重心需人工校准：宁可略大，不可显小。
7. 圆角半径统一 R=2（参考 `assets/templates/` 中示例的 arc 写法）。

### 4.4 默认图标清单（16 个 = 10 个基础模板 + 6 个领域手绘）

**基础图标（10 个，模板库内置，脚本一键生成）：**

- **导航 nav-***：home 首页、search 搜索、message 消息、user 我的
- **操作 act-***：share 分享、star 收藏(实心)、add 添加、edit 编辑
- **状态 status-***：success 成功(✓)、error 错误(✕)

**领域图标（6 个，每次运行按领域手绘）：**

- 每次运行默认手绘 **6 个**领域专属图标到 `icons/domain/`，清单由 LLM 按领域确定（如烹饪：锅/火/盘子/刀叉/厨师帽/汤勺），与基础图标同网格纪律、同主题色。
- 合计一次产出 **16 个图标**（10 基础 + 6 领域）。

> **领域图标不沉淀模板**：烹饪/健身等领域的专属图标（如锅/火/盘子）**不入模板库**，
> 每次运行由 LLM 按同一网格纪律单独手绘 6 个生成到 `icons/domain/`（见「领域图标不沉淀模板」章节）。
> 基础模板在 `assets/templates/` 下按分类目录存放（4 导航 + 4 操作 + 2 状态）；生成时脚本自动按领域色替换并输出到指定目录。

### 4.5 目录结构

```
<当前工作空间>/icon-system/          # 最终产物默认保存位置（build_icons.py / check_all.py 默认指向此处）
├── design-philosophy.md
├── visual-spec.md
├── icons/
│   ├── navigation/   (nav-*.svg，模板生成)
│   ├── actions/      (act-*.svg，模板生成)
│   ├── status/       (status-*.svg，模板生成)
│   └── domain/       (领域专属图标，按需手绘生成，不沉淀模板)
└── preview.html
```

## Step 5: 合并往返验证（一条命令）

修改/生成多个文件后，**只用一条命令**完成全部验证（合并往返，不再分步多次命令）：

```bash
# 默认检查 当前工作空间/icon-system（与 build_icons.py 默认输出位置一致）
python scripts/check_all.py

# 或显式指定目录（根目录或 icons 目录均可），主题色可作第二参数传入
python scripts/check_all.py <icon-system目录> [主题色]
```

一条命令同时输出三段结果：

1. **[1/3] SVG 校验**：复用 `validate_svg.py` 全部规则——XML 合法性、viewBox=0 0 24 24、stroke-width=2、linecap/linejoin=round、全部描边/填充色 == 主题色。
2. **[2/3] 残留扫描**：占位符 `{{THEME_COLOR}}` 残留（ERROR）、模板未生成（模板库有输出缺，WARN 提示重跑 build_icons.py）、陈旧图标（输出有模板无，WARN）、分类目录不一致（WARN）。
3. **[3/3] 预览检查**：preview.html 存在、内联 `<svg>` 数量 == 图标总数、预览图标名与磁盘文件一一对账、预览页无占位符残留。

三段全部 PASS 才算完成；任何 FAIL 先修复再交付。主题色不传时脚本自动从图标推断；目录参数可传 icon-system 根目录或 icons 目录。生成流程（build_icons.py）已自动完成大部分工作，此命令用于改文件后的统一确认。

## Step 6: 登记交付卡片（result_file，最终回复必做）

**每次执行的最后一步，必须在最终回复中调用 `result_file` 工具**把产物登记到「交付卡片」，用户点击卡片即可直接预览/下载。这是本技能的标准交付方式，不是可选项：

1. **preview.html 必须登记，且放在登记列表首位**：它是自包含文件（全部 SVG 内联），登记后用户点击交付卡片即可直接预览整套图标。
2. 同时登记 **design-philosophy.md、visual-spec.md 与全部 icons/*.svg**（含 `domain/` 手绘领域图标），用户可直接下载 SVG 文件交付前端工程。
3. 只登记最终交付物（preview.html、规范文档、icons/*.svg）；**不登记中间产物**（scripts 输出、日志、临时文件、未生成的模板）。
4. **只登记交付卡片，不提供任何预览地址**：不在回复中给 file:// 地址、不启动任何本地 HTTP 服务——预览一律通过交付卡片完成（点击 preview.html 卡片即看），从根上避免端口占用/旧进程残留/代理拦截等问题。
5. 登记完成后，在最终回复中明确告知：「已登记到交付卡片，点击 preview.html 即可预览」。

## 领域主题色 (Domain Theme Color)

**核心原则：图标颜色在生成时直接写入领域主题色，无任何运行时主题切换。**

**做法**：确定 App 所属领域 → 取该领域的主题色（品类视觉联想色）→ 用 `build_icons.py` 一键生成整套直接着色图标。换领域只需换一个参数重新生成（秒级），不需要 CSS 变量层、不需要 `data-theme` 属性、不需要切换逻辑。

```
1. 确定领域：烹饪 / 健身 / 母婴 / 金融 / 教育 / 通用……
2. 取主题色：烹饪=食欲橙 #EA580C、健身=活力绿 #15803D、母婴=柔和米 #D97706、
             金融=沉稳蓝 #1D4ED8、教育=知性蓝紫 #6D28D9（可与用户确认微调）
3. 一键生成：python scripts/build_icons.py --domain <领域>   # 产物默认保存到 当前工作空间/icon-system/
4. 自动校验：脚本内置 validate_svg.py 核对全部图标颜色 == 主题色
5. 自动预览：脚本生成 preview.html（内联全部图标，直接主题色）
6. 交付：SVG 文件即最终形态，可直接使用，无任何切换配套
```

**主题色推导规则**：主色取自该品类的视觉联想色，在规范中固定下来。状态图标（成功/警告/错误）与整套图标统一使用同一主题色，语义由图形传达（对勾/叹号/叉号），保持单色统一。

**完整主题色清单参考**：

| 领域 | 联想色 | 主题色 |
|---|---|---|
| 烹饪 | 食欲橙 | `#EA580C` |
| 健身 | 活力绿 | `#15803D` |
| 金融 | 沉稳蓝 | `#1D4ED8` |
| 教育 | 知性蓝紫 | `#6D28D9` |
| 母婴 | 柔和米 | `#D97706` |
| 通用（无明确领域） | 中性墨 | `#111827` |

完整规范见 `references/domain-theme-color.md`。

## 领域图标不沉淀模板 (Domain Icons, hand-drawn per run)

**场景**：App 所属领域有专属概念需要专属图标（如烹饪 App 的锅/火/盘子/刀叉/厨师帽/汤勺）。默认每次运行手绘 **6 个**领域图标。

**核心规则：领域图标不沉淀模板。** 领域专属图标每次运行由 LLM 按同一网格纪律**单独手绘 6 个**，
写入 `icons/domain/`（`food-*` 等前缀），**不入模板库、不生成占位符模板**。理由：
领域图标需求因 App 而异、复用率低，沉淀模板只会造成目录膨胀与维护负担。

```
icons/domain/            # 每次运行按需手绘 6 个，非模板生成（以烹饪为例）
├── food-pot.svg         # 锅
├── food-fire.svg        # 火
├── food-plate.svg       # 盘子
├── food-utensils.svg    # 刀叉
├── food-chef-hat.svg    # 厨师帽
└── food-soup.svg        # 汤勺
```

执行要点：

- 默认数量 **6 个**；领域图标与基础图标共用同一网格纪律与 `validate_svg.py` 校验，颜色统一为主题色（直接写入色值）。
- 手绘时**直接写主题色**（非占位符），与基础图标（模板生成）保持同一最终形态。
- 复合图标（如锅+火）由多个领域符号在 24×24 内组合，元素间 ≥2px 断口。
- 手绘完成后统一跑 `python scripts/check_all.py <icon-system目录> [主题色]` 验证；
  `domain/` 为手绘分类，check_all 自动豁免模板对账（不报"陈旧图标/目录不一致")。
- 预览页自动纳入 `icons/domain/` 全部图标，无需额外配置。

## 注意事项

- 图标是工程交付物：优先 SVG 矢量源文件，不输出位图（除非用户明确要 PNG/PDF 海报，此时可额外用画布方式渲染陈列页）。
- **领域图标不沉淀模板**：每次运行由 LLM 按同一网格纪律单独手绘生成到 `icons/domain/`，禁止复制回 `assets/templates/` 固化（见「领域图标不沉淀模板」章节）。
- 若用户只要 1-2 个图标而非整套系统，仍遵循同一网格纪律，但不强制产出 design-philosophy.md 与全套规范。
- 命名、色值、尺寸规范可随产品定制，但网格与描边纪律是底线，不可妥协。
- 运行环境零第三方依赖：所有脚本仅用 Python 标准库，禁止 pip 安装额外包（见「运行环境」章节）。

## Resources

### scripts/
- `build_icons.py` — **一键构建脚本**：从模板库生成指定领域主题色全套基础图标 + 自动校验 + 自动生成预览页。产物**默认保存到当前工作空间**下的 `icon-system/`（工作空间解析：环境变量 `MOBILEWORK_WORKSPACE`/`OPENCODE_WORKSPACE` → 否则取 cwd）。空模板目录自动跳过（领域图标手绘，不生成空目录）。用法见 Step 4
- `check_all.py` — **合并往返验证脚本（一条命令）**：同时输出「校验 + 残留扫描 + 预览检查」三段结果，改完多个文件后统一确认。`domain/` 为手绘分类，自动豁免模板对账。用法见 Step 5 与 4.3
- `validate_svg.py` — 批量校验 SVG 图标：XML 合法性 + 描边规范（stroke-width=2）+ 视图规范（viewBox=24 24）+ 主题色一致性（所有描边/填充色值必须等于指定主题色），被 build_icons.py / check_all.py 自动调用

### references/
- `visual-spec-template.md` — 可直接复制使用的完整视觉规范模板（含全部表格）
- `domain-theme-color.md` — 领域主题色规范：各领域主题色清单与推导规则、SVG 直接着色写法、状态语义、领域专属图标、交付清单

### assets/
- `templates/navigation/` — 4 个导航图标模板（nav-home/search/message/user），占位符 `{{THEME_COLOR}}`，生成时替换为主题色
- `templates/actions/` — 4 个操作图标模板（act-share/star/add/edit）
- `templates/status/` — 2 个状态图标模板（status-success/error）

> 模板库与默认 16 个图标套餐（10 基础 + 6 领域手绘）保持一致；如需扩展基础图标，按 4.3 子流程新增定制。

## 运行环境（零第三方依赖）

本技能所有脚本**仅使用 Python 标准库**（os / re / shutil / sys / argparse / subprocess /
xml.etree / pathlib），**无需 pip 安装任何第三方包**。
SVG 由字符串模板替换生成，校验用标准库 XML 解析，预览页为自包含 HTML。
若执行时出现 `ModuleNotFoundError`，说明有流程误用了第三方库（如 cairosvg/svgwrite），
一律改用标准库方案：看图直接点交付卡片的 preview.html，转 PNG 用浏览器截图（如 Edge headless），不要安装额外依赖。

Base directory for this skill: file:///C:/Users/lhy/.mobilework/skills-activated/skills/mobile-icon-system-design
Relative paths in this skill (e.g., scripts/, reference/) are relative to this base directory.
Note: file list is sampled.

<skill_files>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\scripts\validate_svg.py</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\scripts\serve_preview.py</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\scripts\check_all.py</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\scripts\build_icons.py</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\references\visual-spec-template.md</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\references\domain-theme-color.md</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\assets\templates\status\status-success.svg</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\assets\templates\status\status-error.svg</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\assets\templates\navigation\nav-user.svg</file>
<file>C:\Users\lhy\.mobilework\xdg\config\opencode\skills\mobile-icon-system-design\assets\templates\navigation\nav-search.svg</file>
</skill_files>