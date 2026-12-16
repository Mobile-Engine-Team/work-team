# html2pptx 限制（质量档 · OPT-TE-22）

改写自 TE ppt-slide 的 html2pptx 使用要点，去掉 TE 路径与专有脚本名。入口仍是 `assemble_html_deck.py`（可用 `--batched`）。

## 优先原生形状

- 文字、矩形、圆、线、简单 path → 原生 DrawingML。
- `transform`、复杂滤镜、无关 `canvas`/`video` → 易被收成整页截图（report 里 `warned`）。
- 壳层用 `shell_html` 誊成绝对定位文本/色块；不要整页包一张 SVG 位图当交付。

## warned / dropped 视为失败

转换后读 `.temp/*.pptx.report.json`（或 batch 报告）：

| 报告 | 含义 | 写页动作 |
|------|------|----------|
| `warned` 且落在文字区 | 该区可能已栅格化 | **当失败**：改 HTML 去掉 transform/复杂样式后重转 |
| `dropped` | 元素丢失 | **当失败**：简化 DOM 或拆形状后重转 |
| 全 `ok` | 可交付 | 继续 spotcheck / 抽样截图 |

质量档：html2pptx 失败再试 1 次；仍无 PPTX 则交付已写好的 HTML，并在摘要写明「PPT 未生成」（保留 MW 兜底，不照抄 TE「禁止 HTML 顶替」）。

## 分批与合并

- 全量易崩时用 `--batched`（默认 batch-size 5）+ ZIP `merge_pptx_zip`。
- **禁止**工程内 `python-pptx relate_to` 私合并（末批×N）；`publish_pptx` Hard 拦重复页块。

## 画布

固定 **1280×720**。不要按 768 写坐标。
