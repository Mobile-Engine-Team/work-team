# AGENTS.md — DeepInsight 深度洞察专家团（三档量级合并版）

本仓库是 `deepinsight-mw`：把三条量级的深度研究专家流程合并为一个专家团包。用户 @deepinsight-dispatcher 后由入口 Agent **每次请求都 question 弹窗**让用户选择 light / medium / high（无免弹窗例外），选中后读取该档位编排契约并**内联执行**——直接 Task 派发该档 worker（第二层，与原单包结构一致）；三条档位流程各自独立、互不混装。

根目录只保留团队清单与说明文件，其余全部在 `.opencode/` 内。会话与工具由宿主平台提供；本团只负责量级路由与各档位内部的研究编排、证据契约、质量门和报告交付。

## 专家团打包形式

```text
AGENTS.md                    运行时编排说明（本文件，dispatcher 层）
Skills.md                    对外 Skills 声明
expert.json                  团队清单（dispatcher primary、27 个隐藏 subagent、技能与头像映射）
avatars/                     团队与各成员头像（三档成员 + dispatcher）
opencode.json                会话配置（subagent_depth、停用旧搜索通道，无本地 MCP）
.opencode/agents/            deepinsight-dispatcher + 三档编排契约（dispatcher 内联执行，兼作隐藏 subagent）+ 24 个档位 worker
.opencode/scripts/           确定性脚本，按档位分域：
  light/                     light 档状态机（pipeline-state/pipeline-commit/validate-run）
  medium/                    medium 档状态机与产物链（safety-check-lite/finalize-web-research/publish-report 等）
  high/                      high 档状态机与产物链（build-evidence-review-packet/assemble-parts/publish-report 等）
  shared/citation-style.mjs  三档共用的引用样式契约（numeric [N] / labeled [SRC-01] 的唯一实现）
.opencode/pipeline/          三份权威 DAG 契约（light/ medium/ high/ 各自 deepinsight-dag.json）
.opencode/skills/            7 个技能：三档各 2 个档位技能 + 共享 report-render 渲染引擎
.opencode/lib/               echarts.min.js、marked.min.js（随包分发，渲染时离线内联，成品不依赖外网）
```

`deepinsight-dispatcher` 会话入口 Agent 为 `mode: primary`，用户可直接 `@deepinsight-dispatcher` 调用。执行结构为**两层 Task 链**：dispatcher 弹窗选档后 `read` `.opencode/agents/deepinsight-<tier>.md` 编排契约并逐条内联执行，直接派发该档 `dl-*` / `dm-*` / `dh-*` worker（第二层，与原单包 primary→worker 结构一致，前端任务面板可见 worker 进度）。三个档位契约文件同时保留为隐藏 subagent（deepinsight-light / deepinsight-medium / deepinsight-high），供宿主直接 Task 召唤的备用入口。

## 三条档位

| 档位 | 编排专家 | worker 前缀 | 搜索通道 | 研究轮次 | 特征 |
|---|---|---|---|---|---|
| light | `deepinsight-light` | `dl-*`（7） | 宿主 `mobilework_search` | 最多 2 轮 | 自动路由不确认、4 批并行写作、单状态原子提交 |
| medium | `deepinsight-medium` | `dm-*`（7） | 宿主 `mobilework_search` | 最多 2 轮 | 非阻塞计划展示、搜索直落盘一次统一提炼、约三万字 |
| high | `deepinsight-high` | `dh-*`（10） | 宿主 `mobilework_search` | 最多 3 轮 | 反思路由、独立证据核验（有界审查包）、可带缺口交付 |

各档位的 DAG、workspace 协议、执行流程与失败纪律**完整定义在对应编排专家的 agent 文件里**（`.opencode/agents/deepinsight-light|medium|high.md`），本文件不重复；调度契约定义在 `.opencode/agents/deepinsight-dispatcher.md`。

## 三档共享的统一契约

1. **report-render 渲染引擎**：三档可视化阶段统一使用 `.opencode/skills/report-render/`（viz-contract 扁平 data 契约 + 确定性渲染/导出脚本）。渲染时优先把包内 `.opencode/lib/` 的 echarts/marked 内联进 HTML（离线可用、成品不依赖外网）；包内缺失时保留模板中 npmmirror 锁定版本的 CDN 标签兜底；浏览器端还有纯文本与图表转数据表两道保底。PDF 导出失败均走确定性降级，不阻塞 Markdown/HTML 交付。
2. **citation-style 引用样式契约**：唯一实现位于 `.opencode/scripts/shared/citation-style.mjs`。事实源是各档 `01-requirements.json` 的 `output_format`（intent 阶段提取、确定性脚本规范化）：默认 numeric（`[3]`）；用户明确要求时 labeled（`[SRC-01]` 前缀 + 零填充）。各档 postprocess/validate-run 共享同一实现——正文出现与配置样式不一致的标记即验收失败，不允许静默降级。
3. **期望标题校验**：三档验收都以批准大纲的确定性投影（light 的 `writing_plan`、medium/high 的 `11-writing-plan.json` `expected_headings`）为唯一事实源，逐项校验最终 Markdown 的标题存在性、唯一性与顺序；不硬编码"摘要/引言"。
4. **workspace 档位前缀**：三档运行目录分别为 `tmp/research-workspace/light-<run-id>/`、`medium-<run-id>/`、`high-<run-id>/`，防止跨档撞目录。
5. **原子写**：light 的状态文件写盘统一 tmp+rename 原子替换（01-run-state.json）；medium/high 的 trace 写盘维持各自原实现。

## 团队隔离（硬规则）

三档编排专家与 worker 只允许派发/使用本档位的 agent、脚本与技能（`dl-*` 只配 light 脚本、`dm-*` 只配 medium 脚本、`dh-*` 只配 high 脚本；共享物仅限 report-render 技能、citation-style 契约与包内 lib）。严禁跨档混装流程、借用其它档位的 worker 或脚本。所有中间产物与交付物只写入本次任务 workspace。

## 调用入口

用户直接调用：

```text
@deepinsight-dispatcher <研究需求和附件路径>
```

dispatcher 每次请求都 question 弹窗三选一（无免弹窗例外；用户点名某档时该档为推荐位与超时默认，未点名时默认 medium）后 Task 透传给档位编排专家。也可以由宿主主 Agent 委派：

```text
Task(subagent_type="deepinsight-dispatcher", description="深度研究：<中文主题>", prompt="<用户原始研究需求，完整传递>")
```

不得把用户原始输入缩成一句泛化主题后丢失细节。

## 开发与验收

**版本纪律**：每次修复或变更必须同步升版本号并登记 `CHANGELOG.md` 条目（纯修复升 patch、新增能力加修复升 minor、破坏兼容升 major），`expert.json` / `Skills.md` / `CHANGELOG.md` 三处版本由 `validate-package.sh` 机器校验，不一致即验收失败。

修改 Agent 后需要重启会话，配置不保证热加载。最低静态验证顺序：

```bash
node --check .opencode/scripts/light/*.mjs
node --check .opencode/scripts/medium/*.mjs
node --check .opencode/scripts/high/*.mjs
node --check .opencode/scripts/shared/*.mjs
node --check .opencode/skills/report-render/scripts/*.mjs
bash .opencode/scripts/validate-package.sh
opencode debug agent deepinsight-dispatcher --pure
opencode debug agent deepinsight-light --pure
opencode debug agent deepinsight-medium --pure
opencode debug agent deepinsight-high --pure
git diff --check
```

运行环境：三档统一使用宿主 `mobilework_search` 搜索，无本地 MCP 依赖、无需 360 智搜 API key；该工具仅在 MobileWork/WorkBuddy 宿主内可用——纯 OpenCode 环境中三档的研究阶段会如实报告搜索通道不可用。

静态验证与 `debug agent` 只能证明配置可加载。完整交付还必须对三条档位各执行至少一次真实研究（检查 workspace、引用、证据核验、Markdown/HTML/PDF，并确认 mobilework_search 真实返回结果）；静态测试与真实搜索是不同证据，不得混淆。
