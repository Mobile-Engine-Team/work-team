# Work Team 架构与模块边界映射表

严格对齐三层架构（客户端层 / 服务端层 / 执行端层），所有新增代码按以下域归位，禁止反向依赖。

## 1. 客户端层
- `desktop/`：Electron 主进程、原生菜单、系统弹窗、个人办公容器
- `packages/ui-workspace-shell/`：独立主导航、个人区与团队协作窗口、智能体创建/编辑统一能力选择器、运行时配对接入
- `packages/ui-tasks/`、`packages/ui-inbox/`、`packages/ui-members/`、`packages/ui-squads/`：协作子插件
- `packages/multica-host/`：
  - **本地能力（Local）**：`device-preferences.js`、`project-workdirs.js`、`resource-knowledge.js`、`session.js`
  - **接入转发（BFF Relay）**：`transport.js`、`upstream.js`、`workspaces.js`、`tasks.js`、`inbox.js`、`members.js`、`squads.js`

## 2. 服务端层（`backend/workbench/server/`）
依赖规则：`Gateway -> Security / Orchestrator / Collab`；`Orchestrator -> Security / Collab`；`Security -> Collab`；**禁止 `Collab` 反向依赖 `Orchestrator`**。

| 架构域 | 统一路由入口 / 核心包 | 归属文件 |
|---|---|---|
| **统一接入与界面适配（Gateway）** | `internal/handler/routes_workbench.go` (`registerWorkbenchGatewayRoutes`) | `navigation*.go`、`preferences.go`、`action_inbox.go`、`unified_sessions.go`、`unified_context.go`、`search_workspace.go`、`workspace_link.go`、`suggestions.go`、`internal/middleware/work_host.go` |
| **权限管控与安全中心（Security）** | `internal/security/` + `routes_workbench.go` (`registerWorkbenchSecurityRoutes`) | `team_mcp_access.go`、`team_mcp_confirmation.go`、`team_mcp_gateway.go`、`team_mcp_send.go`、`hosted_team_mcp.go`、`team_skill_access.go`、`room_read_access.go`、`work_patrol_budget.go`、`model_catalog.go`、`model_probe.go`、`hosted_model.go`、`work_cli_creds.go`、`runner_pairing.go` |
| **智能体编排中枢（Orchestrator）** | `internal/orchestrator/` + `internal/relay/` + `internal/workbench/` + `internal/workdispatch/` | `work_planner.go`、`blueprint_dispatch.go`、`blueprint_run_input.go`、`side_work*.go`、`work_runner.go`、`work_loop.go`、`work_context.go`、`work_private_context.go`、`work_patrol*.go`、`agent_patrol*.go`、`agent_cooperation.go`、`relay.go`、`room_issue_link.go` |
| **本体与知识图谱（预留虚线扩展）** | 预留 `internal/ontology/` | 当前由 `resource_knowledge.go` 承接基础文档接口 |
| **协作核心服务（Collab）** | `internal/service/` + `pkg/db/` | `collaboration.go`、`collab_room_messages.go`、`collab_room_tasks.go`、`collab_room_members.go`、`squad_room.go`、`room_*.go`、`issue_*.go`、`task_history*.go`、`task_board_signals.go`、`task_labels.go`、`deterministic_reminders.go`、`receipts.go`、`team_agent_directory.go`、`workspace_files.go` |

## 3. 执行端层（统一最小守护进程 `workteam-runner`）
- `backend/workbench/server/cmd/workteam-runner/`（兼容 `cmd/remote-assistant/`）：单一二进制，统一多 Agent Harness（MobileWork / Claude Code / Codex / Chat Completions）。
  - **有桌面端**：由 `packages/execution-bridge/` 拉起并凭当前登录态自动绑定（默认 `member` 作用域）。
  - **无桌面端**：直接启动出站连接服务端，输出配对地址/配对码，用户在前端一键认领为 `workspace`（团队共享/24h）或 `member`（个人专属）作用域。
