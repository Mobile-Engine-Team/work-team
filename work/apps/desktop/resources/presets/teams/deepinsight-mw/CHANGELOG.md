# 变更记录

本文件记录专家团包的版本演进，版本号与 `expert.json` 的 `version` 保持一致（expert.json / Skills.md / CHANGELOG.md 三处一致性由 `validate-package.sh` 机器校验）。规则：纯修复升 patch；新增能力加修复升 minor；破坏兼容升 major。**每次修复或变更必须同步升版本号并登记条目。**

## 1.2.0（2026-10-12）

### 变更

- **medium 档移除研究计划确认门**（产品决策）：计划改为 high 同款**非阻塞展示**——展示摘要（核心问题/证据路线/查询/篇幅/二轮条件/交付物）+「可随时补充修改」提示后立即路由进入研究，不等待确认、不发 question；仅用户明确要求「确认后再做」时阻塞。状态机同步：删除 `confirm` 命令与 `plan_confirmation` 字段、研究节点 start 门禁与 validate 检查移除该前置、route 后状态改为 `plan_ready_for_research`，DAG planning 节点条件改 `always_non_blocking_plan_display`。medium 保留的阻塞点：安全检查失败（人工确认边界）、intent 关键歧义/不支持的引用格式（澄清）、缺口使任务失去意义（needs_user_material）。
- 三档交互节奏自此统一为：light 全自动 / medium 展示不阻塞 / high 展示不阻塞（反思自治），阻塞仅在安全、歧义与任务失去意义三类必要场景。

## 1.1.2（2026-10-12）

### 修复

- 三档契约的包根探测候选补 `experts/personal/deepinsight-mw` 变体（Windows/Linux 各一条）：实测部署路径为 `~/.mobilework/experts/personal/`，原候选仅含 preset/installed，会话 cwd 不在包根时探测必然 miss。
- dh-web-researcher 体积预算从「建议算术」升级为硬规则（起因：v1.1.1 实测会话 16 查询把 findings 写成 26143 字节，模型未执行软预算，状态机拒收后整轮返工）：每 query 区块硬预算 `18000÷查询数` 字节且**写入时逐块截断**（不得写完再总压缩）；计划查询 ≥12 条时默认每块最多 2 条证据；「可量化数据」表与 meta 的 `quantitative_facts` 重复，数据点 >5 条时省略；落盘后必须 `Get-Item` 回读字节数并写入回执 `findings_bytes`（≤23000），供编排层与验收对账。

## 1.1.1（2026-10-12）

### 修复

- 三档契约的包根探测序列补齐 Linux/macOS 候选路径（`$MOBILEWORK_EXPERTS_DIR` / `$HOME/.mobilework/experts/{preset,installed}/deepinsight-mw`）：原 light/medium 仅 Windows 环境变量、high 为「本机克隆绝对路径」占位符，Linux 会话（`/home/Admin` 环境）探测必然全部 miss 导致 SCRIPT_NOT_FOUND 阻塞；另修正 high 一处过期探测路径（`scripts\pipeline-state.mjs` 缺 `high\` 子目录）。命中后 `cd` 包根再以相对路径执行。
- 运维提示：会话内脚本期缺失（探测仍全 miss）多为专家源包保存/投影部分落地（同结构包当日 09:39 会话状态机完整可用，证据：findings 24KB 校验正常触发），重新保存专家包并开新会话即可恢复；连续两次保存后仍缺失再考虑方案 B（脚本内嵌进随技能分发的目录）。

## 1.1.0（2026-10-12）

### 变更

- 执行架构：dispatcher 由「派发档位主编的三层 Task 链」改为「弹窗选档后 read 档位契约并内联执行」——worker 回到第二层（与原单包 primary→worker 结构一致，前端任务面板可见 worker 进度）；task 白名单改为三组 worker 前缀，bash 白名单并入三档脚本并集（21 条），max_turns 15→150，三份档位 .md 同时保留为宿主可直派的隐藏 subagent。
- 量级判定：改为**永远弹窗、无免弹窗例外**；用户点名档位只影响推荐位与超时默认（未点名默认 medium，平台 question 120 秒超时自动继续）；「深度研究」「证据可追溯」等团队通用话术明确为非档位信号（修复"深度"关键词误触发直接路由 high）。
- 搜索通道统一：三档全部改用宿主 `mobilework_search`——high 档弃用 mw_search_batch MCP（source-engines 白名单、DAG 策略、派发契约、SEARCH360 凭证链全链更新，保留 webfetch 原文核验与来源双层准入）；medium 档弃用 oc_search MCP（raw 转写 + finalize 派生架构不变，引擎标识与状态机校验更新）。本地 MCP 全部退役：opencode.json 注销、两个 python server 删除，零 360 API key 依赖。
- light 档 worker 前缀 `di-` → `dl-`（agent 文件、头像、DAG 绑定、manifest、白名单、契约文本全链重命名）；三档前缀统一为 `dl-` / `dm-` / `dh-`。

### 修复

- 平台投影失败（MW105050913）：补齐 8 个缺失的 medium 档头像（`dm-*.png` + `deepinsight-mw-medium.png`；medium 源包 avatars 目录本就缺失自身头像）——manifest 引用的每个文件必须真实存在；另确认与已安装旧三包存在 agent ID / 技能名 / MCP 名全局冲突，需删除旧包后安装本包。
- MCP 启动命令 `python3` → `python`：Windows 下 `python3` 解析到 Microsoft Store 别名桩（不可执行），真实解释器为 miniconda python。
- dh-web-researcher findings 正文超 24KB 被状态机拒收（实测 35KB 返工）：原契约"16 查询 × 每块合法配额"上限约 40KB 与预算数学矛盾。契约补预算算术（每 query 区块 ≈ `18000 ÷ 查询数` 字节，预留综合发现与数据表；超限先截摘录再减证据条数、不删查询区块），并新增落盘后 `Get-Item` 回读实际字节数的确定性自检（worker 开放只读 Get-Item/Get-ChildItem/ls 三条白名单）。

### 优化

- report-render 渲染引擎三层库兜底：①包内 `.opencode/lib/` echarts/marked 离线内联（主路径，成品不依赖外网，冒烟实测 1.1MB HTML、0 个 CDN 标签残留）→ ②npmmirror 锁定版本 CDN 标签（marked 12.0.2 / echarts 5.5.1）→ ③浏览器端纯文本与图表转数据表降级。
- 高配档渲染链合并：删除 dh-html-renderer / dh-pdf-exporter 与自有渲染脚本，dh-viz 改 report-render 薄壳一次产出 visual JSON/HTML/PDF（扁平 data 契约 + 每个图表数值须以同口径出现在正文），publish-report.mjs 确定性兜底，PDF 导出失败降级交付不阻塞（DAG 12→10 节点）。
- citation-style 契约三档共享：medium/high 接入 `[N]` / `[SRC-01]` 引用样式校验（intent 提取 output_format、build-requirements 规范化、postprocess 统一改写并附映射注释、validate-run 拒绝样式漂移与未登记编号）；expected_headings 期望标题校验三档统一（唯一事实源：批准大纲的确定性投影）。
- workspace 档位前缀（`light-` / `medium-` / `high-` `<run-id>`）防跨档撞目录；light 包不带 node_modules（非运行时依赖）。

### 已知边界

- `labeled` 引用标记在 HTML/PDF 中以纯文本呈现、不可点击跳转（vendor 渲染引擎仅链接化 `[N]`，各档 viz 薄壳不得改写共享技能）。
- 三档统一依赖宿主 `mobilework_search`，纯 OpenCode 环境中研究阶段会如实报告搜索通道不可用。

## 1.0.0（2026-10-12）

- 初始版本：三档量级合一专家团——dispatcher 弹窗路由 + 三档编排契约（light/medium/high）+ 24 个档位 worker + 共享 report-render 渲染引擎与 citation-style 引用契约；合并自 deepinsight-mw-high、deepresearch-mw-light、deepresearch-mw-medium 三包。
