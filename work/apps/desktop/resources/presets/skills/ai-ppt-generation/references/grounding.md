# 内容真实性 / Grounding（保观感）

目标：**关键数字零发明、表图有源、论点论据可回溯**，同时保持 dense 成片（总览 + 标题:正文 + 真表）。

关闭门禁（仅排障）：`AIPPT_NO_GROUNDING=1`。

## 能保证 / 不保证

| 能 | 不能 |
|----|------|
| 图表/metrics/表单元格中的数字出现在 `source.txt` / `tables.json` / `search_results.txt` | 全句法学级逐字出处 |
| `表格页-洞察` 具备论点/论据形态 | 自动证明概括句「语义正确」 |
| `evidence[].quote` 能在原文中找到（≥12 字窗） | 搜索结果一定优于原文（冲突仍以原文为准） |

## 字段

```json
{
 "title": "短中长期建设路径",
 "lead": "先治理、再调用、后沉淀…",
 "insight": "论点：…。论据：…。",
 "evidence": [
 {"quote": "原文连续摘录不少于8字", "loc": "§建设路径"}
 ],
 "table_headers": ["阶段", "核心论点", "重点建设（论据）", "阶段性验收"],
 "table_data": [["短期", "…", "…", "…"]]
}
```

- **L1 数字白名单**：`chart.*` / `metrics[].value` / `table_data` / `section.cells` 中的 `%`、亿/万、小数、≥10 的数，必须能在语料中找到。缺数 → 换强调/步骤等母题，**禁止编占比**。
- **L2 摘录**：优先 `evidence[].quote`；表/图页至少满足其一——evidence / quote / lead·insight·points 与原文 ≥12 字连续重合。
- **表形态**：`表格页-洞察` 的 headers 含「论点/论据/验收/建设/结果」，或 points/insight 写「论点：」「论据：」。

## 流水线

1. `parse_all` / `ingest_source` → `source.txt` + `tables.json` 
2. （推荐）整理 `excerpts.json` 或页级 `evidence[]` 
3. 写密 outline（dense + 标题:正文），数字只从语料抄 
4. `validate_outline` → `validate_layout`（含 grounding）→ 可选 `validate_grounding` 
5. scaffold → convert 

```bash
python scripts/postprocess.py --action validate_grounding --project <p>
```

## 与观感的关系

用**原文填密度**，不用空话或假数填密度；出处默认进 `evidence` / 备注，主视觉仍是「内容总览 + 要点 + 表」。
