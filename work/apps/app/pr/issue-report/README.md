# 问题报告机制（离线诊断包）· 方案

> 归档说明：用户在真实会话中遇到**非预期行为**时，一键采集诊断数据、脱敏后打成 ZIP，**离线上报**（仅产出文件，用户自行发送，不自动上传）。
> `/sync/history` 是核心诊断数据源。

## 0. 一句话

会话工具栏加「上报问题」按钮 → 同时采集 **`/sync/history`（引擎真相源）+ `session.messages`（用户视角）+ 环境元信息** → 脱敏 → 打包 ZIP → 下载离线上报。

## 1. 流程图

![问题报告机制](./issue-report.svg)

> 见 `issue-report.svg`。用户触发 → 并行采集器（history / messages / env / 可选 产物·日志）→ 脱敏 → 打包 → 下载（不自动外发）。

## 2. 为什么同时采 `/sync/history` 与 `session.messages`

| 数据源 | 是什么 | 诊断价值 |
| --- | --- | --- |
| `/sync/history`（`sync.history.list`） | 引擎**原始事件日志** `{id,aggregateID,seq,type,data}[]`，含被 UI 合并/丢弃的细节 | **真相源**：工程师可本地 `sync.replay` **完整复现**该会话的真实状态机演化 → 定位引擎/数据层 bug |
| `session.messages`（+`session.children`） | **投影读模型**：用户实际看到的 messages/parts | **用户视角**：定位渲染层/感知层的非预期 |

> 两者的 **diff 正是「非预期行为」的黄金诊断信息**——精确区分「用户看到的 vs 引擎实际发生的」。单有任一个都不足以高效定位。

## 3. 报告包结构

```
issue-report-<sessionId>-<timestamp>.zip
├── report.json          # 用户描述（现象/期望）+ 复现步骤 + 元信息（时间·sessionId·workspace）
├── sync-history.json     # /sync/history events[]（主 + 子会话 aggregates）— 真相源
├── messages/             # session.messages 投影（用户视角）
│   ├── <sessionId>.json
│   └── <childSessionId>.json
├── env.json              # app 版本 · opencode 版本(constants.json opencodeVersion) · OS · host runtime(direct) · 脱敏 config
├── logs/                 # （可选）最近 server / app 日志片段
└── assets/               # （可选）相关产物文件（默认不含，可能敏感）
```

## 4. 入口与交互

1. **入口**：会话工具栏「上报问题」按钮。
2. **弹窗**：
   - 必填：遇到的现象 / 期望行为 / （可选）复现步骤。
   - 勾选包含项：默认 `history + messages + env`；`产物 / 日志` 可选（默认关）。
   - 脱敏确认 + 清单/体积预览。
3. **生成**：进度提示（长会话分页抓取时显示 `已采集 N 条`，见下方备注）→ 下载 ZIP。
4. **上报**：离线——用户自行通过邮件 / IM / 工单发送。**不自动上传。**

> 备注（分页抓取的可感知性）：`session.messages` 分页是**后台 API 循环**，把数据拼进内存，**不驱动页面滚动、不重渲染转录区**，用户感知不到滚动；唯一应暴露的是**按钮上的进度态**（`正在采集…`），避免长会话误以为卡死。

## 5. 隐私与脱敏（硬要求）

- `env.json` / config **去除** token、密钥、`authorization`、provider key 等敏感字段（统一 redact 规则）。
- `assets/` 产物**默认不含**（可能含业务敏感内容），用户显式勾选才打包。
- 生成前提供**清单预览 + 体积**，用户确认后再产出。
- 离线优先：本功能**不外发任何数据**，仅在本地产出文件。

## 6. 实施清单

1. **入口 + 弹窗**：工具栏按钮、描述输入、包含项勾选、脱敏确认、清单预览。
2. **采集 history**：`sync.history.list({ directory, workspace, ... })`。若 sync loop 未启（`sync.start` 未跑）→ 可调用 `sync.start` 后重试，或**回退仅 messages** 并在 `report.json` 标注 `syncHistory: "unavailable"`。
3. **采集 messages**：使用会话采集模块（`session.messages` 分页 + `session.children` 递归子会话）。
4. **采集 env**：app 版本、`constants.json` 的 `opencodeVersion`、host runtime（direct）、OS/平台、脱敏后的 `config`。
5. **（可选）日志 / 产物**：按勾选采集。
6. **脱敏过滤器**：集中式 redact（key 名单 + 正则），覆盖 env/config/logs。
7. **打包**：`fflate` 生成 ZIP（`report.json` + `sync-history.json` + `messages/` + `env.json` [+ logs/ + assets/]）→ 下载。
8. **测试**：脱敏有效性（断言无密钥泄漏）；含/不含子会话；history 缺失回退路径；大会话体积与进度态；中文文件名 ZIP。

- **工作量**：中（约 2 人天）。使用 messages 抓取 / 脱敏 / 打包底层；增量主要是 `/sync/history` + env 采集 + 脱敏规则 + 弹窗。
- **无新后端**：纯客户端采集 + 本地打包，符合"离线上报"。

## 7. 实施记录（执行状态）

**状态：✅ 已落地（v1），随分支 `mobilework-session-bundle`。**

### 共用底层模块 `domains/session/bundle/`
| 文件 | 导出 | 说明 |
| --- | --- | --- |
| `pull-messages.ts` | `pullAllMessages` / `pullSessionTree` | 后台抓取会话+子会话树（BFS，子会话源 = `session.children` ∪ `task` part 的 `metadata.sessionId`），不碰渲染；`onProgress({sessions,messages})` |
| `redact.ts` | `redact(value, extraKeys?)` | 深克隆按 key 名脱敏、循环安全、不改原对象 |
| `zip-bundle.ts` | `zipBundle(entries)` | **零新依赖** ZIP（原生 `CompressionStream("deflate-raw")` + STORE 兜底，UTF-8 文件名 bit11） |
| `download.ts` | `downloadBlob(blob, name)` | 浏览器「另存为」，headless 下 no-op |

### 问题报告 `domains/session/issue-report/`
- `build-issue-report.ts`：`buildIssueReport()` —— `pullSessionTree` + `sync.history.list`（空 body 全量，按会话树 aggregate 过滤+排序，不可达优雅降级）+ env（脱敏）→ `zipBundle`。产出 `report.json` / `sync-history.json` / `messages/<sid>.json` / `env.json` / `manifest.json`，文件名 `issue-report-<sid>-<ts>.zip`。
- `issue-report-button.tsx`：「上报问题」按钮 + `ModalShell` 弹窗（现象/期望必填、复现可选、隐私提示、进度态、错误态）。仅本地下载，不外发。

### 接线
- `session-surface.tsx`：消息区右上角常驻悬浮按钮，有会话时显示，复用已有 `opencodeClient` memo。
- 弹窗经 `createPortal` 渲染到 `document.body`。

### 验证
- `pnpm test:issue-report` 3/3（history 过滤排序 / env 脱敏 / history 不可达降级）。
- `pnpm test:session-bundle` 5/5（redact ×2 / zip 完整性+UTF-8 / pullSessionTree BFS）。
- 当时 `pnpm typecheck` 为 0 错误；本节为实施时的验证记录。

### 踩坑修复
- **弹窗塌成竖条**：悬浮按钮外层的 `backdrop-blur`（=`backdrop-filter`）成为 `position:fixed` 弹窗的包含块，把 `fixed inset-0` 限制到按钮宽度。修复：移除 `backdrop-blur` + 弹窗 `createPortal` 到 `document.body`（双保险）。
- **中央目录漏文件名字节** / **TS5.7 typed-array 与 BlobPart 不变体**：均已修。
- macOS 自带 `unzip` 不识别 UTF-8 名标志位（工具局限，非 bug）→ 测试改用「标志位+字节」断言。

### v1 已知留口（不阻塞）
- `meta` 的 appVersion/opencodeVersion/hostRuntime 暂传 `"unknown"`（精确版本需 provider 串接）。
- 产物 `assets/` / 日志 `logs/` 采集暂未做（plan 标注可选）。
