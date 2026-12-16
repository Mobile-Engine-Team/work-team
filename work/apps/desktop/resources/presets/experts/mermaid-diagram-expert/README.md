# 图表设计与渲染专家

将自然语言转化为专业级Mermaid图表，支持6种图表类型、15种主题配色，秒级渲染出版级SVG与ASCII可视化

## 类型

单专家型（1 位主 agent）

## 功能

将自然语言转化为专业级Mermaid图表，支持6种图表类型、15种主题配色，秒级渲染出版级SVG与ASCII可视化

定位摘要：将自然语言转化为专业级Mermaid图表，支持6种图表类型、15种主题配色，秒级渲染出版级SVG与ASCII可视化

标签：Mermaid图表、SVG渲染、架构可视化

专业定位：图表设计与渲染专家

## 专家能力

| 项目 | 内容 |
|---|---|
| Agent ID | `mermaid-diagram-expert` |
| 名称 | 图表设计与渲染专家 |
| 专业定位 | 图表设计与渲染专家 |
| 核心职责 | Mermaid diagram design and rendering expert - writes Mermaid code from natural language, renders beautiful SVG/ASCII diagrams with 15+ professional themes, supports 6 diagram types with advanced layout engine |
| 触发场景 | 用户任务落在 `mermaid-diagram-expert` 源角色职责域时触发。 |

## 工作流程

- 遵循源 WorkBuddy agent 文件 `agents/mermaid-diagram-expert.md` 中的原始角色说明。
- 原始角色提示词保留在生成后的 agent Markdown 末尾“源 WorkBuddy 角色说明”章节，README 只展示聚智工坊规范化摘要。

## 内置技能

| 技能 | 用途 |
|---|---|
| `mermaid-diagram-expert-common` | 通用工作方法、交付格式和质量门控 |
| `mermaid-diagram-expert-mermaid-diagram-expert` | `mermaid-diagram-expert` 的角色工作指引 |
| `mermaid-render` | `mermaid-diagram-expert` 的补充专业技能 |

## 使用示例

- 画一个用户登录认证流程图
- 设计一个微服务架构的时序交互图
- 画一个电商系统的ER实体关系图

## 包结构

- `expert.json`：本包的唯一源文件；修改能力、角色、展示字段或权限时先改这里。
- `AGENTS.md`：由 `expert.json` 生成的包级操作说明。
- `opencode.json`：运行时 agent、权限和 MCP 配置。
- `.opencode/agents/`：生成的专家 / 专家团成员 Markdown 定义。
- `.opencode/skills/`：生成的通用和角色专属 playbook。

本包保留 MobileWork项目结构，不包含非运行必需的根级配置或隐藏目录。

## 外部工具 / MCP

未在 `expert.json` 中配置 MCP，因此生成的 `opencode.json` 不包含 MCP 占位。

## 注意事项

- 这是单专家包，不使用 TeamCreate，也不调度 subagent。
- 专家需要直接完成工作流，并在最终输出中说明证据、验证状态和剩余风险。
