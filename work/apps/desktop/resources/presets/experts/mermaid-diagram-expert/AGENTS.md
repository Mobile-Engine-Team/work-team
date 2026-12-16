# `图表设计与渲染专家` 的 AGENTS.md 指令

这是由 `mobilework-expert-manager` 生成的MobileWork `expert` 包。

## 源文件与生成边界

- `expert.json` 是本包的源 manifest。
- `AGENTS.md`、`README.md`、`opencode.json`、agent 定义目录和 skill 目录都是可重建产物。
- 如果要改变包行为，先更新 `expert.json`，再用 `create_expert.py` 重新生成。
- 不要向生成包添加非 MobileWork 运行所需的根级配置或隐藏目录。

## 包形态

- 包标识 Slug：`mermaid-diagram-expert`
- 类型：`expert`
- 语言：`zh`
- 专业定位：`图表设计与渲染专家`
- 分类 ID：`01-ProductDesign`
- 主 agent：`mermaid-diagram-expert`
- 子 agents：`无`
- 默认提示：`画一个用户登录认证流程图`

## 运行模型

直接使用生成的主 agent。这个包是单专家形态，由主 agent 直接执行专家工作流，并在完成前验证自己的输出。

开始工作前，先使用每个 agent 文件中声明的通用和角色专属 skill。保持角色边界清晰，完成前说明验证证据和剩余风险。

## 推荐问法

- 画一个用户登录认证流程图
- 设计一个微服务架构的时序交互图
- 画一个电商系统的ER实体关系图

## 验证

- 用 `mobilework-expert-manager` skill 中的 `scripts/validate_expert.py <package-dir>` 校验包结构。
- 确认 `expert.json` 可以被 JSON 解析器解析。
- 确认 `opencode.json` 可以被 JSON 解析器解析。
- 确认 `README.md` 是 MobileWork 中文介绍页，且包根目录保持当前运行结构。
