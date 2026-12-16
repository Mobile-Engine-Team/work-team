# ai-ppt-generation

Agent skill：6 套中国移动/聚智模板 → **约束化 SVG** → **可编辑 PPTX**。

## 模板

| id | 说明 | CSS 源 |
|----|------|--------|
| cmit | 经典 | style.css |
| simple | 简约 | yingxiao_style.css |
| tech | 科技 | tech_style.css |
| beta | 聚智 Beta | beta_style.css |
| cmext | 外部汇报 | cmext_style.css |
| cmint | 内部汇报 | cmint_style.css |

样式与背景来自 `D:\project\html2pptx\html2pptx\static`（已复制到 `assets/` / `themes/`）。 
版式与规划以 `planning.md` 和 `references/layout-data-contract.md` 为准。 
导出走 `scripts/html2pptx/`。`svg_to_pptx` 已在 2.0.0 删除。

## 快速验收

```bash
# 务必 python -m pip（与跑脚本同一解释器）；Mobile Work 勿用系统裸 pip
python -m pip install -r requirements.txt
python scripts/postprocess.py --action init_project --project examples/demo_cmit --template cmit
# 放入 outline.json / layout_raw.txt 后：
python scripts/postprocess.py --action normalize_outline --input examples/demo_cmit/outline.json
python scripts/postprocess.py --action validate_outline --input examples/demo_cmit/outline.json
python scripts/postprocess.py --action validate_layout --project examples/demo_cmit --template cmit
python scripts/postprocess.py --action build_page_briefs --project examples/demo_cmit --template cmit
python scripts/postprocess.py --action render_cover --project examples/demo_cmit --template cmit
python scripts/postprocess.py --action scaffold_all_pages --project examples/demo_cmit --template cmit
python scripts/postprocess.py --action render_end --project examples/demo_cmit --template cmit
python scripts/svg_quality_lite.py examples/demo_cmit
python scripts/assemble_html_deck.py --project examples/demo_cmit --template cmit --mode quality
```

完整流程见 [SKILL.md](./SKILL.md)。规格见 [SPEC.md](./SPEC.md)。 
布局字段契约（表格 `table_data`、栏数容量、禁止改布局堆重复页）：[references/layout-data-contract.md](./references/layout-data-contract.md)。

## Mobile Work 分发

```bash
python scripts/pack_mobile_work.py
# → dist/ai-ppt-generation-mobile-work.zip

# 功能分支：另起目录，勿覆盖默认包
python scripts/pack_mobile_work.py \
 --output dist/branches/feature-f25-enrichment-migration/ai-ppt-generation-mobile-work.zip
```

解压到 `<项目>/.mobile-coder/skills/ai-ppt-generation/`。打包口径见 [MOBILE_WORK.md](./MOBILE_WORK.md)「打包事项」。
