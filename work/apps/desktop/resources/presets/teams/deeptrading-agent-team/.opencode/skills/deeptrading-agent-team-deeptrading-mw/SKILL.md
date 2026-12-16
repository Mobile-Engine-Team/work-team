---
name: deeptrading-agent-team-deeptrading-mw
description: deeptrading-mw playbook。
metadata:
  version: 2.1.0
---

# deeptrading-mw

按本团阶段 0→8 编排；阶段 2 并行四分析师；阶段 3 trading-research-manager、阶段 4 trading-trader 分开。

## 性能纪律（摘要）

- 阶段 2 四分析师 Task **同消息真并行**
- 创建 `99-url-cache/`；同日 intake / 同 ticker+trade_date 整次产物可复用
- HITL 仅歧义；失败才重试；expand ≤1；后处理不阻塞 markdown
- 阶段核验优先 **`node .opencode/scripts/phase-check.mjs <runDir> --phase <N>`** 单命令（存在/字数/`<cite>`/标题/章节），禁止四份长报告全文通读

详细步骤见本包 `.opencode/agents/deeptrading-mw.md`。
