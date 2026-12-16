# 领域主题色规范 (Domain Theme Color Specification)

> 图标按 App 所属领域的主题色**直接着色**：确定领域 → 取主题色 → 整套 SVG 直接写入该色值。无运行时主题切换、无 CSS 变量层、无 `data-theme`。SVG 文件即最终形态，可直接交付使用。

## 0. 一键构建（推荐）

用 `scripts/build_icons.py` 从模板库（`assets/templates/`，占位符 `{{THEME_COLOR}}`）生成全套图标、自动校验并生成预览页。**最终产物默认保存到当前工作空间**下的 `icon-system/`（工作空间解析：环境变量 `MOBILEWORK_WORKSPACE` / `OPENCODE_WORKSPACE` → 否则取 cwd）：

```bash
python scripts/build_icons.py --domain cooking --name "App名"          # 默认输出: 当前工作空间/icon-system/
python scripts/build_icons.py --color #15803D --name "App名"           # 或直接指定色值
python scripts/build_icons.py --preview                                # 仅刷新预览页
python scripts/build_icons.py --domain cooking --out <其他位置>/icon-system/icons --name "App名"  # 仅需改位置时才传 --out
```

| 领域 | 联想色 | 主题色 | 脚本 `--domain` 值 |
|---|---|---|---|
| 烹饪 | 食欲橙 | `#EA580C` | `cooking` |
| 健身 | 活力绿 | `#15803D` | `fitness` |
| 母婴 | 柔和米 | `#D97706` | `baby` |
| 金融 | 沉稳蓝 | `#1D4ED8` | `finance` |
| 教育 | 知性蓝紫 | `#6D28D9` | `education` |
| 通用（无明确领域） | 中性墨 | `#111827` | `general` |

换领域 = 换一个参数重新生成（秒级），无需重画任何图标。

**改完多个文件后的统一确认（一条命令，合并往返）**：

```bash
python scripts/check_all.py                          # 默认检查 当前工作空间/icon-system
python scripts/check_all.py <icon-system目录> [主题色] # 或显式指定目录/主题色
```

同时输出「校验 + 残留扫描 + 预览检查」三段结果（见 SKILL.md Step 5），全过才算完成。

推导规则：主色取自该品类的视觉联想色，在规范中固定。**整套图标（含状态图标）统一使用主题色**，状态语义由图形传达（成功=对勾、警告=叹号、错误=叉号），保持单色统一。

## 2. SVG 直接着色写法

所有描边/填充直接写入主题色（以烹饪 `#EA580C` 为例）：

```xml
<!-- 描边图标 -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"
     fill="none" stroke="#EA580C" stroke-width="2"
     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M4.5 11.5 12 5l7.5 6.5"/>
</svg>

<!-- 实心变体（如收藏星形） -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"
     fill="#EA580C" stroke="none" aria-hidden="true">
  <path d="M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9z"/>
</svg>
```

- 子元素如需独立着色（如实心圆点），同样使用主题色。
- 换领域 = 把 `#EA580C` 全部替换为新领域主题色重新生成一遍即可。
- 统一确认：`python scripts/check_all.py <icon-system目录> #EA580C` —— 一条命令核对全部颜色 == 主题色、残留与预览。

## 3. 状态图标

状态图标（success/warning/error/info）与整套图标统一使用主题色，语义由图形传达（对勾/叹号/叉号/字母 i），预览页按语义分区标注：

```xml
<!-- status-success.svg —— 与整套统一主题色 -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"
     fill="none" stroke="#EA580C" stroke-width="2"
     stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="12" cy="12" r="8.5"/>
  <path d="M8.5 13.2 11 15.7l5-5"/>
</svg>
```

## 4. 领域专属图标

领域专属图标（如烹饪的锅/火/盘子/刀叉/厨师帽/汤勺）与基础图标放同一套目录（`icons/domain/`，`food-*` 等前缀），**同一网格纪律、同一主题色**。默认每次运行手绘 **6 个**领域图标（清单由 LLM 按领域确定）：

```
icons/domain/
├── food-pot.svg       # 锅
├── food-fire.svg      # 火
├── food-plate.svg     # 盘子
├── food-utensils.svg  # 刀叉
├── food-chef-hat.svg  # 厨师帽
└── food-soup.svg      # 汤勺
```

默认套餐合计 **16 个图标 = 10 个基础图标（模板生成）+ 6 个领域图标（手绘）**。

复合图标（如锅+火）由多个领域符号在 24×24 内组合，元素间 ≥2px 断口、光学重心 y≈11.5，颜色同为主题色。

## 5. 预览页要求

- 内联全部 SVG，按 导航 / 操作 / 状态 / 领域 分区展示。
- 图标直接显示主题色，**不提供任何主题切换按钮**。
- 页头标注领域与主题色（如「烹饪主题 · #EA580C」）。
- 交付时用 `result_file` 将 preview.html **登记到交付卡片**（放在登记列表首位），用户点击卡片即可预览整套图标；**不提供本地地址、不启动任何本地 HTTP 服务**。

## 6. 交付清单

- [ ] 已与用户确认领域与主题色
- [ ] 所有 `.svg` 的 stroke/fill 均为主题色（运行 `check_all.py` 确认：校验段 PASS）
- [ ] 整套图标色值完全一致（无混用其他颜色）
- [ ] 无模板/占位符残留（`check_all.py` 残留扫描段无 ERROR）
- [ ] 预览页无主题切换按钮，图标直接显示主题色
- [ ] preview.html 已通过 `result_file` 登记到交付卡片（登记列表首位），用户点击卡片即可预览
