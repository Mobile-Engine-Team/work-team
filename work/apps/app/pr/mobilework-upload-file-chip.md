# PRD:上传文件路径 → user message 前置「文件胶囊」

> 状态:已定稿(开放问题 A–D 已拍板),待实现。
> 关联:上传落盘现状见 `prompt-attachment-parts.ts`;设计 token 见 `mobilework-design-tokens.md`。

## 1. 背景与现状

落盘文件(非直传的普通文件)当前处理:`buildAttachmentParts`
(`apps/app/src/react-app/domains/session/sync/prompt-attachment-parts.ts:142-148`)
在 user message 的 **parts 末尾**追加一条 `text` part,内容是一段中文说明 + 路径列表:

```
用户上传了以下文件（已保存到工作区，路径如下）。请使用工具…读取并处理它们…：
- `.mobilework/inbox/report.xlsx`（mime: …）
```

该文本既发给模型、也**原样显示在用户气泡里**,又长又占地方、路径全暴露、观感差。

前端渲染入口:用户气泡在 `apps/app/src/components/chat/message-list.tsx` 的 `UserMessage`
(:860),文本经 `renderUserTextWithSkillChips`(:848)渲染——该函数**已有**把
`[skill NAME]` 标记渲染成 `UserSkillChip` 胶囊的先例(:840),本需求复用同一套机制。

## 2. 目标 / 非目标

**目标**
- 落盘文件在发给模型的 user message 里,改为**只列路径 + 特定格式标记**,置于消息**最前面**。
- 前端识别该格式,渲染成**胶囊(pill)**:默认只显示**文件名**;**hover 显示完整路径**。
- **有落盘附件时**,在本条消息的 system prompt 中补一句:提示模型有附件、需要时用工具读取、禁止凭空假设。

**非目标**
- 不改直传逻辑(图片/视频走模型多模态,仍以 `file` part 渲染缩略图)。
- 不改落盘目录(仍 `.mobilework/inbox/…`)。
- 不做点击胶囊打开预览(后续迭代;本期仅展示 + hover)。

## 3. 定稿决策(原开放问题 A–D)

- **A. token 格式 = `[附件文件:PATH]`**,保留自解释性;并在**有落盘附件时**往 system prompt 注入一句指示语(见 §6)。
- **B. 标记符号**:采用 A 的 `[附件文件:PATH]`。
- **C. 胶囊位置**:**内联在气泡文本最前**(复用 skill-chip 管线,改动最小)。
- **D. 多文件**:**每个文件一个胶囊**。

## 4. 特定格式定义

每个落盘文件一个 token,置于消息最前,彼此相连,末尾用换行与用户正文隔开:

```
[附件文件:.mobilework/inbox/report.xlsx][附件文件:.mobilework/inbox/notes.txt]
<用户正文…>
```

- 解析正则:`/\[附件文件:([^\]]+)\]/g`,捕获组 = 完整路径。
- 胶囊文案 = 路径 basename(`report.xlsx`);hover tooltip = 完整路径。
- 不再输出旧的「请使用工具读取」整段说明(说明语改由 system prompt 承载,见 §6)。

## 5. 数据流总览

```
落盘成功 → 收集 {path}
   │
   ▼ 生产端 buildAttachmentParts
产出一条「文件标记」text part：[附件文件:p1][附件文件:p2]…，置于 parts 最前
   │
   ▼ 发送端 draftToParts / onSend
parts 前置文件标记；若含落盘文件 → buildSendSystemPrompt 注入附件指示语
   │
   ▼ promptAsync({ parts, system }) 下发模型
   │
   ▼ 前端 message-list.tsx / renderUserTextWithSkillChips
识别 [附件文件:…] → UserFileChip 胶囊；hover → Tooltip 显示全路径
```

## 6. 详细改动

### 6.1 生产端:`prompt-attachment-parts.ts`

- `buildAttachmentParts` 现把 routedNotes 文本 push 到**末尾**。改为:
  - 文本内容从「说明 + `- \`path\`（mime）`列表」改为 `[附件文件:path]` 拼接串(每文件一个 token,`mime` 不再进文本);
  - 该文本 part 需位于**返回结果最前**。
- 为区分「前置标记文本」与「直传 file part」,建议返回结构改为
  `{ leadingText: TextPartInput | null; fileParts: Array<FilePartInput> }`,
  或返回 `{ parts, routedFileCount }`,由调用方决定拼接顺序。**推荐**后者,顺带把
  `routedFileCount` 作为 §6.3 system prompt 注入条件的单一事实来源。

### 6.2 发送端:`session-route.tsx`(`draftToParts`, :590)

- 当前顺序:`[用户文本/paste/agent/skill] → firstLineLocalFileParts → buildAttachmentParts(末尾)`。
- 改为:**文件标记 text part 置于 parts 最前**(用户正文之前);直传 file parts 位置不变。
- `draftToParts` 返回值扩展为 `{ parts, uploadedFileCount }`(供 system prompt 条件用)。
  改签名影响两处调用(:3125、:3731)+ 相关测试。
- 顺序约束:文件标记放在语言前缀(若有)**之后**、用户正文之前,避免破坏
  `stripSessionLanguageUserPromptPrefix` 的 `^\s*START…` 匹配(该前缀现已改由 system
  prompt 下发,新消息通常无此前缀,属防御性约束)。

### 6.3 System prompt 注入(A 的新增要求)

- 新增 `buildAttachmentSystemPrompt()`(建议放
  `apps/app/src/react-app/domains/session/sync/language-system-prompt.ts`,与
  `buildSessionLanguageSystemPrompt` 并列),返回类似:

  > 本条消息附带了用户上传的文件(见消息中以「附件文件」标注的路径)。需要时请使用工具
  > (读取文件、运行命令等)实际读取其内容后再作答,禁止凭空假设文件内容。

- `buildSendSystemPrompt`(:684)增加参数 `hasUploadedFiles: boolean`,为真时把
  `buildAttachmentSystemPrompt()` 并入 `mergeSystemPrompts(...)`(:700)。
- 两处发送点(:3125-3168、:3731-3741)在 `draftToParts` 后拿到 `uploadedFileCount`,
  以 `hasUploadedFiles: uploadedFileCount > 0` 传入 `buildSendSystemPrompt`。
- 条件仅针对**落盘文件**;直传图片/视频不触发该指示语。

### 6.4 前端渲染:`message-list.tsx`

- 新增 `UserFileChip({ path })`,仿 `UserSkillChip`(:840):
  - 显示 `basename(path)`(可复用 `fileNameFromUrl` 或简单 split);
  - Base UI `Tooltip`(参考 `subagent/subsession-pills.tsx` 的 `@base-ui/react/tooltip`)
    hover 显示完整 `path`;
  - 样式走 token(`--mw-brand` / `--dls-*`),不新增硬编码 hex。
- 扩展 `renderUserTextWithSkillChips`(:848):在 `[skill …]` 分支基础上增加
  `[附件文件:…]` → `<UserFileChip>` 分支(合并 token 正则或串联 split);函数可更名为
  `renderUserTextWithChips`。
- 胶囊内联出现在气泡文本最前(因标记被前置),契合「加在最前面」。

## 7. 边界与风险

| 项 | 处置 |
|---|---|
| 只传文件、无正文 | 前置标记即唯一文本,气泡只显示胶囊行 —— 可接受。 |
| 落盘失败回退直传 | 走 `inlineFilePart`(`file` part),不进标记文本,由 `FileMessage` 渲染,现状不变;不触发 system prompt 指示语。 |
| 历史会话(旧格式消息) | 旧消息为「中文说明+列表」,新正则不匹配 → 原样按普通文本显示,不报错、不迁移。 |
| 路径含 `]` | inbox 文件名不会有;`[^\]]+` 已够用。 |
| 直传图片位置 | 维持 `file` parts,不受前置影响。 |
| system prompt 误注入 | 条件严格取 `routedFileCount>0`(仅落盘文件),避免纯图片/纯文本消息误注入。 |

## 8. 测试计划

- 单测 `prompt-attachment-parts`:落盘文件 → 断言产出**前置** text part、内容为
  `[附件文件:…]` 拼接、无旧说明语、`routedFileCount` 正确;直传图片仍为 `file` part 且
  `routedFileCount=0`。
- 单测 `language-system-prompt`:`buildAttachmentSystemPrompt()` 文案存在;
  `hasUploadedFiles` 为真/假时 `mergeSystemPrompts` 含/不含该句。
- 单测/快照 `renderUserTextWithSkillChips`:`[附件文件:.mobilework/inbox/a.txt]正文`
  → 1 个胶囊(文案 `a.txt`)+ 正文;`title`/tooltip 为全路径;`[skill …]` 仍正常。
- 手动 E2E(`run-mobilework`):上传 `.xlsx` + 文字发送 → 截图核对胶囊只显文件名、
  hover 出全路径、模型能读到文件;并确认纯文本消息不带附件指示语。

## 9. 影响文件清单

- `apps/app/src/react-app/domains/session/sync/prompt-attachment-parts.ts`(标记文本 + 前置 + 计数)
- `apps/app/src/react-app/shell/session-route.tsx`(`draftToParts` 顺序/返回值、两处发送点、`buildSendSystemPrompt`)
- `apps/app/src/react-app/domains/session/sync/language-system-prompt.ts`(`buildAttachmentSystemPrompt`)
- `apps/app/src/components/chat/message-list.tsx`(`UserFileChip` + 渲染函数扩展)
- 相应单测文件
