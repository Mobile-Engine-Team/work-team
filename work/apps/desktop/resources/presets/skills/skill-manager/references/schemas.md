# JSON Schema

本文档定义 skill-manager 使用的 JSON 结构。

---

## evals.json

定义技能的评估，位于技能目录内的 `evals/evals.json`。

```json
{
  "skill_name": "example-skill",
  "evals": [
    {
      "id": 1,
      "prompt": "用户的示例提示词",
      "expected_output": "预期结果说明",
      "files": ["evals/files/sample1.pdf"],
      "expectations": [
        "输出包含 X",
        "技能使用了脚本 Y"
      ]
    }
  ]
}
```

**字段：**

- `skill_name`：与技能 frontmatter 匹配的名称
- `evals[].id`：唯一整数标识符
- `evals[].prompt`：要执行的任务
- `evals[].expected_output`：便于人阅读的成功结果说明
- `evals[].files`：可选的输入文件路径列表（相对于技能根目录）
- `evals[].expectations`：可验证陈述列表

---

## history.json

在改进模式下跟踪版本演进，位于工作空间根目录。

```json
{
  "started_at": "2026-01-15T10:30:00Z",
  "skill_name": "pdf",
  "current_best": "v2",
  "iterations": [
    {
      "version": "v0",
      "parent": null,
      "expectation_pass_rate": 0.65,
      "grading_result": "baseline",
      "is_current_best": false
    },
    {
      "version": "v1",
      "parent": "v0",
      "expectation_pass_rate": 0.75,
      "grading_result": "won",
      "is_current_best": false
    },
    {
      "version": "v2",
      "parent": "v1",
      "expectation_pass_rate": 0.85,
      "grading_result": "won",
      "is_current_best": true
    }
  ]
}
```

**字段：**

- `started_at`：改进开始时的 ISO 时间戳
- `skill_name`：正在改进的技能名称
- `current_best`：表现最佳的版本标识符
- `iterations[].version`：版本标识符（v0、v1 等）
- `iterations[].parent`：该版本派生自哪个父版本
- `iterations[].expectation_pass_rate`：评分得到的通过率
- `iterations[].grading_result`：`"baseline"`、`"won"`、`"lost"` 或 `"tie"`
- `iterations[].is_current_best`：是否为当前最佳版本

---

## grading.json

评分器智能体的输出，位于 `<run-dir>/grading.json`。

```json
{
  "expectations": [
    {
      "text": "输出包含姓名 John Smith",
      "passed": true,
      "evidence": "在执行记录第 3 步发现：'提取的姓名：John Smith、Sarah Johnson'"
    },
    {
      "text": "电子表格的 B10 单元格包含 SUM 公式",
      "passed": false,
      "evidence": "未创建电子表格；输出是文本文件。"
    }
  ],
  "summary": {
    "passed": 2,
    "failed": 1,
    "total": 3,
    "pass_rate": 0.67
  },
  "execution_metrics": {
    "tool_calls": {
      "Read": 5,
      "Write": 2,
      "Bash": 8
    },
    "total_tool_calls": 15,
    "total_steps": 6,
    "errors_encountered": 0,
    "output_chars": 12450,
    "transcript_chars": 3200
  },
  "timing": {
    "executor_duration_seconds": 165.0,
    "grader_duration_seconds": 26.0,
    "total_duration_seconds": 191.0
  },
  "claims": [
    {
      "claim": "该表单有 12 个可填写字段",
      "type": "factual",
      "verified": true,
      "evidence": "在 field_info.json 中统计到 12 个字段"
    }
  ],
  "user_notes_summary": {
    "uncertainties": ["使用的是 2023 年数据，可能已经过时"],
    "needs_review": [],
    "workarounds": ["对不可填写字段改用文本覆盖方案"]
  },
  "eval_feedback": {
    "suggestions": [
      {
        "assertion": "输出包含姓名 John Smith",
        "reason": "一份凭空编造但提到该姓名的文档也会通过"
      }
    ],
    "overall": "现有断言检查了内容是否出现，却没有检查是否正确。"
  }
}
```

**字段：**

- `expectations[]`：包含证据的评分后预期
- `summary`：通过/失败数量汇总
- `execution_metrics`：工具使用情况和输出大小（来自执行器的 `metrics.json`）
- `timing`：实际耗时（来自 `timing.json`）
- `claims`：从输出中提取并验证的声明
- `user_notes_summary`：执行器标出的问题
- `eval_feedback`：可选的评估改进建议；仅当评分器发现值得指出的问题时出现

---

## metrics.json

执行器智能体的输出，位于 `<run-dir>/outputs/metrics.json`。

```json
{
  "tool_calls": {
    "Read": 5,
    "Write": 2,
    "Bash": 8,
    "Edit": 1,
    "Glob": 2,
    "Grep": 0
  },
  "total_tool_calls": 18,
  "total_steps": 6,
  "files_created": ["filled_form.pdf", "field_values.json"],
  "errors_encountered": 0,
  "output_chars": 12450,
  "transcript_chars": 3200
}
```

**字段：**

- `tool_calls`：各工具类型的调用次数
- `total_tool_calls`：全部工具调用次数之和
- `total_steps`：主要执行步骤数量
- `files_created`：已创建的输出文件列表
- `errors_encountered`：执行期间发生的错误数量
- `output_chars`：输出文件的总字符数
- `transcript_chars`：执行记录的字符数

---

## timing.json

一次运行的实际耗时，位于 `<run-dir>/timing.json`。

**如何捕获：** 子智能体任务完成时，任务通知包含 `total_tokens` 和 `duration_ms`。应立即保存，因为这些数据不会在其他位置持久化，事后无法恢复。

```json
{
  "total_tokens": 84852,
  "duration_ms": 23332,
  "total_duration_seconds": 23.3,
  "executor_start": "2026-01-15T10:30:00Z",
  "executor_end": "2026-01-15T10:32:45Z",
  "executor_duration_seconds": 165.0,
  "grader_start": "2026-01-15T10:32:46Z",
  "grader_end": "2026-01-15T10:33:12Z",
  "grader_duration_seconds": 26.0
}
```

---

## benchmark.json

基准测试模式的输出，位于 `benchmarks/<timestamp>/benchmark.json`。

```json
{
  "metadata": {
    "skill_name": "pdf",
    "skill_path": "/path/to/pdf",
    "executor_model": "claude-sonnet-4-20250514",
    "analyzer_model": "most-capable-model",
    "timestamp": "2026-01-15T10:30:00Z",
    "evals_run": [1, 2, 3],
    "runs_per_configuration": 3
  },

  "runs": [
    {
      "eval_id": 1,
      "eval_name": "海洋",
      "configuration": "with_skill",
      "run_number": 1,
      "result": {
        "pass_rate": 0.85,
        "passed": 6,
        "failed": 1,
        "total": 7,
        "time_seconds": 42.5,
        "tokens": 3800,
        "tool_calls": 18,
        "errors": 0
      },
      "expectations": [
        {"text": "...", "passed": true, "evidence": "..."}
      ],
      "notes": [
        "使用的是 2023 年数据，可能已经过时",
        "对不可填写字段改用文本覆盖方案"
      ]
    }
  ],

  "run_summary": {
    "with_skill": {
      "pass_rate": {"mean": 0.85, "stddev": 0.05, "min": 0.80, "max": 0.90},
      "time_seconds": {"mean": 45.0, "stddev": 12.0, "min": 32.0, "max": 58.0},
      "tokens": {"mean": 3800, "stddev": 400, "min": 3200, "max": 4100}
    },
    "without_skill": {
      "pass_rate": {"mean": 0.35, "stddev": 0.08, "min": 0.28, "max": 0.45},
      "time_seconds": {"mean": 32.0, "stddev": 8.0, "min": 24.0, "max": 42.0},
      "tokens": {"mean": 2100, "stddev": 300, "min": 1800, "max": 2500}
    },
    "delta": {
      "pass_rate": "+0.50",
      "time_seconds": "+13.0",
      "tokens": "+1700"
    }
  },

  "notes": [
    "断言'输出是 PDF 文件'在两个配置中都以 100% 通过，可能无法区分技能价值",
    "评估 3 方差很高（50% ± 40%），可能不稳定或依赖模型",
    "不使用技能的运行在表格提取预期上始终失败",
    "技能平均增加 13 秒执行时间，但通过率提高 50%"
  ]
}
```

**字段：**

- `metadata`：基准测试运行信息
  - `skill_name`：技能名称
  - `timestamp`：基准测试运行时间
  - `evals_run`：运行过的评估名称或 ID 列表
  - `runs_per_configuration`：每种配置的运行次数（例如 3）
- `runs[]`：逐次运行结果
  - `eval_id`：评估的数字标识符
  - `eval_name`：便于人阅读的评估名称（在查看器中用作章节标题）
  - `configuration`：必须为 `"with_skill"` 或 `"without_skill"`；查看器使用这些精确字符串进行分组和配色
  - `run_number`：整数运行编号（1、2、3……）
  - `result`：包含 `pass_rate`、`passed`、`total`、`time_seconds`、`tokens`、`errors` 的嵌套对象
- `run_summary`：每种配置的统计汇总
  - `with_skill` / `without_skill`：分别包含 `pass_rate`、`time_seconds`、`tokens` 对象，每个对象含 `mean` 和 `stddev`
  - `delta`：形如 `"+0.50"`、`"+13.0"`、`"+1700"` 的差值字符串
- `notes`：分析器生成的自由形式观察

**重要：** 查看器会精确读取这些字段名。若使用 `config` 代替 `configuration`，或把 `pass_rate` 放在运行对象顶层而不是 `result` 下，查看器会显示空值或零值。手动生成 `benchmark.json` 时必须参考本结构。

---

## comparison.json

盲测比较器的输出，位于 `<grading-dir>/comparison-N.json`。

```json
{
  "winner": "A",
  "reasoning": "输出 A 提供了完整解决方案，格式正确且包含所有必填字段。输出 B 缺少日期字段，并存在格式不一致。",
  "rubric": {
    "A": {
      "content": {
        "correctness": 5,
        "completeness": 5,
        "accuracy": 4
      },
      "structure": {
        "organization": 4,
        "formatting": 5,
        "usability": 4
      },
      "content_score": 4.7,
      "structure_score": 4.3,
      "overall_score": 9.0
    },
    "B": {
      "content": {
        "correctness": 3,
        "completeness": 2,
        "accuracy": 3
      },
      "structure": {
        "organization": 3,
        "formatting": 2,
        "usability": 3
      },
      "content_score": 2.7,
      "structure_score": 2.7,
      "overall_score": 5.4
    }
  },
  "output_quality": {
    "A": {
      "score": 9,
      "strengths": ["解决方案完整", "格式良好", "所有字段齐全"],
      "weaknesses": ["标题存在轻微样式不一致"]
    },
    "B": {
      "score": 5,
      "strengths": ["输出可读", "基本结构正确"],
      "weaknesses": ["缺少日期字段", "格式不一致", "数据提取不完整"]
    }
  },
  "expectation_results": {
    "A": {
      "passed": 4,
      "total": 5,
      "pass_rate": 0.80,
      "details": [
        {"text": "输出包含姓名", "passed": true}
      ]
    },
    "B": {
      "passed": 3,
      "total": 5,
      "pass_rate": 0.60,
      "details": [
        {"text": "输出包含姓名", "passed": true}
      ]
    }
  }
}
```

---

## analysis.json

事后分析器的输出，位于 `<grading-dir>/analysis.json`。

```json
{
  "comparison_summary": {
    "winner": "A",
    "winner_skill": "path/to/winner/skill",
    "loser_skill": "path/to/loser/skill",
    "comparator_reasoning": "比较器选择胜者的简短原因"
  },
  "winner_strengths": [
    "提供了处理多页文档的清晰分步指令",
    "包含能发现格式错误的验证脚本"
  ],
  "loser_weaknesses": [
    "'适当处理文档'这条指令含糊，导致行为不一致",
    "没有验证脚本，智能体被迫临时发挥"
  ],
  "instruction_following": {
    "winner": {
      "score": 9,
      "issues": ["轻微问题：跳过了可选日志步骤"]
    },
    "loser": {
      "score": 6,
      "issues": [
        "没有使用技能提供的格式模板",
        "没有遵循第 3 步，而是自行设计方法"
      ]
    }
  },
  "improvement_suggestions": [
    {
      "priority": "high",
      "category": "instructions",
      "suggestion": "把'适当处理文档'替换为明确步骤",
      "expected_impact": "消除导致行为不一致的歧义"
    }
  ],
  "transcript_insights": {
    "winner_execution_pattern": "读取技能 → 遵循五步流程 → 使用验证脚本",
    "loser_execution_pattern": "读取技能 → 方法不明确 → 尝试三种不同方法"
  }
}
```
