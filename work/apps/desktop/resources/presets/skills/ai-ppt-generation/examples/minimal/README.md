# minimal 最小业务样例（S6）

端到端冒烟最小集：1 份短文 → 解析 → 出片。用于环境自检与集成验收。

```bash
# 1) 环境自检（依赖 + 最小解析链路，直接消费本样例）
python scripts/selfcheck.py

# 2) 端到端出片（约 2-4 页，验证完整链路）
python scripts/parse_all.py --input examples/minimal/input.md --output <work_dir>
# ……照 SKILL.md 步骤 2-5：分片写大纲 → save_outline --auto-parts → pipeline_tail
```

验收标准：
- `selfcheck.py` 退出码 0（SELFCHECK: PASS）
- 端到端后 `<work_dir>/_final_result.json` 的 `final.status = done`
