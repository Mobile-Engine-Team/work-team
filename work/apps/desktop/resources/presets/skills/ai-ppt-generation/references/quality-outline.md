# 质量档：完整大纲与编排

> 运行期细则。权威策略见 `SPEC.md` §1.2。快速档仍用薄清单，**不要**套用本节字数天花板反方向去砍质量要点。

## 质量档要落的东西

| 步骤 | 本技能 |
|------|--------|
| 完整分页大纲 | `outline.md` + 一份 `outline.json` |
| 确认页面清单 | **先**落盘完整 `outline.md`+`outline.json`，**再**展示清单并获确认；确认后才写 HTML。快速档禁止此弹框 |
| 逐页设计 | 本页 `layout/page_N.json` 的 **`design_note`（含坐标）**；顺序见 `content-design-prompt.md` |
| 写完即检 | 填图 → HTML → `slide-audit` → 抽样看图（SPEC §1.2.4–1.2.5） |

**不是**：旧厚 `outline.part01…` 多片流水线。完整大纲仍是**一份 MD + 一份 JSON**。

## 完整大纲模板（`outline.md`）

```markdown
# 《主题》完整大纲

## 第1页：封面
- 页型：封面
- 标题：…
- 副标题/日期：（有则写）

## 第2页：目录或点亮
- 页型：目录 / 点亮
- 章节列表：…

## 第3页：〈信息架构短题〉
- 页型：内容
- 章节：第 N 章 · 章名
- 布局提示：双栏 / 横向流程 / 矩阵…（意向即可）
- 逻辑意向：并列 | 流程 | …（可写页时再定死）
- 要点：（源句；够写本页画面即可；禁止套用快速 ≤80 薄条后再注水）
  1. …
  2. …
  3. …
- 配图说明：（无则写「无」）

## …内容页继续…

## 末页：结束
- 页型：尾页
- 文案：谢谢聆听！（或模板约定）
```

## 结构化落盘（`outline.json`）

内容页至少含：`title`、`chapter`（≥4 内容页时整本 `chapters`）、`points` 或 `sections[].points`（源句够密）、可选 `images` / 配图注。写页阶段再补 `layout/page_N.json` 的 `logic`、`content_type`、`layout_mode`、`design_note`。

## 编排顺序（Hard）

1. 调研/读料完成 → 写完整 `outline.md` → 落 `outline.json`。  
2. **`save_outline` 成功** → 脚本自动落盘 `_quality_pages_confirmed.txt` + 写页 `NEXT=`。  
3. **原样执行 NEXT=**：Write `layout/page_N.json`（design_note）或本页 image-plan → HTML → `--check-only`。  
4. 一页闭环：`design_note` → 填图（失败 1+1 次后降级继续）→ HTML → `--check-only`（**仅 ERROR 改页，Soft 只记**）→ 下一页。材料=本页字段 + 一次 content-design-prompt + 本行 plan。  
5. 全量 assemble 默认一次；>2 分钟无新文件 → `pipeline_run.py` 原样执行 NEXT=/STALL=。  
6. 不做：薄要点过门再补；无 `design_note` 先堆 HTML；批量后检；失败改快速骨架。

## 自检（写 HTML 前）

- [ ] 每页一主题；并列过多已拆页  
- [ ] 要点来自源材料 / `search_results.txt`，无杜撰 KPI  
- [ ] 质量要点够写画面（SPEC §1.2.5 Soft），不是快速薄条硬套  
 
- [ ] 相邻内容页布局意向已错开  
- [ ] `_quality_pages_confirmed.txt` 已由脚本写入；正在执行写页 NEXT=  
