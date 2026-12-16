# Tech 模板 — SVG 生成提示

中国移动科技模板。画布 1280×720。

## Token

读 `themes/tech.json`。primary `#0972FF`，accent `#4F96FD`，secondary_accent / deep `#114EFB`（以 theme JSON 为准，勿用手写旧 CM 蓝）。

背景：`assets/tech/tech_static/cover.png` / `content.png`。

> `features.toc=false` + `lit_toc=true`，`toc_per_page=10`（点亮页密度）。**不出总目录 `00*_toc`**（仅 cmext 保留）；点亮页为电蓝圆盘风格，避开右波纹；当前章 tech 主题色高亮。每章首内容页前自动一张点亮页 `NNa_lit_toc.svg`（仅章节化 deck，旧大纲不出，F-88）。禁止 `page_type:toc` 进 `outline.pages`。

## 规则

同 cmit SVG 合同。封面标题微软雅黑 54pt 加粗，长标题按墨迹折行、不画出页面；内容页标题微软雅黑 27pt 加粗。科技风可在栏头加细线或 accent 色条（`<rect>`/`<line>`），图标请用图片或简单几何，勿嵌入未展开的 Lucide HTML。

## 内容页母题（与六模板共用）

脚手架走 `beta_layouts`（`apply_theme(tech)` 换肤）。配图井+辅区统一 `paint_media_with_aux`（F-78）；`四栏页-1` 格内左图右文。表格 `table_data`、栏数容量：见 `references/layout-data-contract.md`。
