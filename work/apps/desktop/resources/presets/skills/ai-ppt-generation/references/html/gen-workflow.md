# 网页演示生成工作流

本文件是 **`delivery=html`** 的唯一入口策略。

**核心**：网页演示与**质量档排版 PPT**共用同一条写页链（design_note → 手写内容槽 → 三模板壳层组装），**组装到 `index.html` 即交付**，不调用 html2pptx 转成 `.pptx`。澄清弹框**只含三模板**、**不含**快速/质量题，也**不问**风格 A/B；页数/呈现/配图与质量档**同一套静默默认**（见 Step 0），无配置确认摘要。

排版 PPT（`.pptx`）仍用 Step 0：三模板 + 制作方式（快速 / 质量）。

## 与排版 PPT 的分流（Hard）

| 交付 | 是否问制作方式 | 澄清必问 | 静默（不问不确认） | 执行 |
|---|---|---|---|---|
| 排版 PPT | **必须问** | 三模板 + 快速/质量 | 快=精确 10 页（含封面/目录/尾）+ `agent` + `multi`；质=13–15 + balanced + lite | 快速 → pptxgen；质量 → 写页 + html2pptx → `.pptx` |
| **网页演示** | **不问** | **只问三模板** | 与质量档同一套：13–15 + balanced + lite | 质量写页 + `assemble --delivery html` → `index.html` |

用户已明确「网页 / HTML / 网页演示」后：

1. **禁止**再问「快速模式 / 质量模式」（题单物理上不得含制作方式选项；网页固定质量写页）。
2. **禁止**改问风格 A 典雅画报 / 风格 B 简约商务（旧风格 A/B 分流已废止）。
3. 澄清**只问**三个风格模板（与排版同一话术；**不含**文字「自定义」）。**禁止**问场景/页数/呈现/配图。
4. **Hard NEXT**：`python scripts/step0_commit.py --project <工程> --delivery html --template <id>`  
   （脚本强制 `delivery=html` + `mode=quality` + 质量静默字段）。**禁止**手写残缺约束；**禁止** `--mode fast`（exit 2 / `user_constraint_errors` 硬拒）。**禁止**发配置确认摘要，commit 后立刻开工。

## 为什么可行

质量档本来就是「先生成完整 HTML 页，再可选转 PPTX」。网页交付只是在转 PPTX 之前停下：

```
读材料 → 大纲 → design_note / 手写槽 → assemble 拼壳
 → publish_html_delivery → index.html ← 网页到此结束
 →（仅 pptx）html2pptx → .pptx
```

组装脚本：`python scripts/assemble_html_deck.py --project <dir> --template <三模板id> --delivery html --mode quality` 
（`--mode fast` 会被忽略并打印 NOTE；引擎固定质量写页组装。）

## 澄清话术（须与 SKILL.md Step 0 一致）

网页路线澄清：**只**用 Step 0 三模板标准话术。静默字段与排版·质量相同。

**禁止**：未选模板时默认某一风格却不告知；把「制作方式」写进对用户话术；本版澄清列出或代选文字「自定义」（`custom` 实现保留、下版再开）；发「将按以下配置执行」等用户点头。

## 执行顺序（摘要）

1. 读材料（与全局 SPEC §5.0 相同）。
2. 澄清：一次弹框依次问交付形态与模板（**无制作方式、无共用扩展题**）→ 写约束并开工。
3. 写大纲：按**质量档**内容密度与页型规则（见 SPEC §1.2 质量侧）；`outline` / `layout` / 手写 `html_output/cNN.html`。
4. 逐页写内容槽（质量档门禁：铺满、字号、配方等）。
5. `assemble_html_deck.py --delivery html --template <id>` → 浏览器打开 `index.html` 验收。
6. 登记 `index.html`（及同级壳层底图若有）；**不要**再跑 html2pptx。

## 过渡说明

旧路径「快速 HTML = pptxgen layouts→HTML」与「风格 A/B」澄清已废弃。仓内若仍留有 `pptxgen` HTML 后端 / Lucide 试验代码，仅作资产参考，**不得**作为网页演示默认入口。
