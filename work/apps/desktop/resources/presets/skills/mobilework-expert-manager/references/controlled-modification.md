# 当前专家原对话受控修改协议

用户在与某个专家的对话里，提出**针对这个专家本身的长期要求**（"以后都…"、"记住…"、
"把你的流程/技能/知识改成…"）时，用 `mobilework_expert_read_source` 与
`mobilework_expert_propose_change` 两个工具完成，不要自己写文件。

只针对**这一次**的要求（"这次先按…做"）直接照做，不要调用这两个工具。分不清是哪一种时，
用 `question` 工具问清楚再决定，不要替用户假设。

## 流程

1. `mobilework_expert_read_source`（无入参）读回当前对话所用专家的完整 `expert.json`
   与随包的已声明 UTF-8 文本资源，以及本次修改的 `revision`。
2. 基于用户的要求修改，然后调用 `mobilework_expert_propose_change`：
   - `expected_revision`：上一步读回的 `revision` 原样传回，用于并发保护，不要编造；
   - `manifest`：**完整**的 `expert.json`（不是差量），未改动字段原样保留；
   - `resource_updates`：只放**改动过**的文本资源，每项是 `{path, content}` 且 `content`
     是该资源修改后的完整内容。没有资源改动时省略。
3. 工具返回 `proposalId` 与一句机器生成的变更摘要，**表示提案已生成、正在等待用户确认**。
   到此为止：不要重复提交，不要声称已经保存，可以简要说明这次改了什么，然后继续用户
   本轮的业务任务。
4. 用户在界面上的确认卡里查看差异并决定。确认后由桌面端提交源包、同步工作区投影、
   reload 并读回校验；取消则源包分毫不动。

## 边界

- **改哪个专家不由你决定**：工具入参里没有 slug，目标包由桌面端按当前会话解析。不要请求、
  推断或输出任何本机路径。
- 允许变更：提示词、流程、skills、知识 references、工具权限、显示名和团队成员。
- 禁止变更：`slug`、`type`、主 Agent ID、`mcp_servers`、commands、custom tools、plugins、
  instructions、LSP 及其他 workspace 级扩展；也不得新增、删除或修改二进制 package resource。
  这些结构性变化请提示用户前往「我的专家」管理页。
- 桌面端会独立校验 schema、资源数量与大小、相对路径、revision、身份与变更范围，并在私有
  临时目录运行 generator 与 validator 生成摘要和差异。**不要自报校验结论或伪造回执**——
  展示给用户的摘要与差异一律以工具返回和界面为准。
- 提交失败时如实转述工具返回的原因（如 `revision-conflict` 表示源包在你读取之后被改过，
  应重新 `read_source` 再提案），不要重试掩盖。
- 提案有有效期；过期后需要重新读取与提交。

## 与本技能其余部分的关系

本文件只覆盖「在原对话里改当前专家」。新建专家、资料转化、迁移、打包、外部包诊断等仍按
`SKILL.md` 的任务路由读取对应 reference，那些流程该写文件时正常写文件。
