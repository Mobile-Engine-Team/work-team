# 文件预览面板合并 · 实施 PRD

> 配套审查图:`apps/app/pr/preview-panels-merge.html`
> 相关:`apps/app/pr/deliverable-pipeline.html`(交付物全链路)、PR #255(outbox 预览路径修复)

## 1. 背景与问题

交付物 / 结果文件当前有 **两条彼此独立的预览通道**,同样是「点开一个文件 → 右栏渲染」,却分属两套面板、两个 store、两条取数路径:

| | Panel A · 工作台 | Panel B · 产物 tab |
|---|---|---|
| 文件 | `panel/workbench-panel.tsx` | `artifacts/artifact-panel.tsx` |
| 状态 | `panel/workbench-store.ts`(会话级 `mode`) | `panel/panel-tab-store.ts`(多 tab) |
| 宿主 | 独立右栏「电脑」 | `panel/side-panel.tsx` 的一个 tab |
| 挂载 | `activeSidePanel === "workbench"` | `activeSidePanel === "panel"` |
| 取数 | 前端 `fetch(url)` 远端直链(需 CORS) | server client `read/downloadWorkspaceFile` |
| 读写 | 只读 | 可编辑可保存(乐观并发) |
| 分类 | 按扩展名 `classifyFilePreview` / `officeFamily` | 预置 `target.preview` 枚举 |

### 由此产生的具体问题

1. **体验割裂 · 交叉跳转**:`ResultFileRow.handlePreview`(`components/chat/message-list.tsx:252`)按 path 是否为远端 URL 分流——远端进 A、本地进 B。更糟的是 **A 面板内**「结果文件 / 文件目录」列表点击文件,`onOpenTarget` 实际是 session-page 的 `openTarget`,会把用户**从工作台弹去 Panel B**(见审查图第 2 节接缝)。
2. **能力不对齐**:A 支持音视频 / CSV 表格 / docx / 旧 Office 在线预览 / 实时网页,B 都没有;B 支持文本·md·表格**编辑保存**,A 没有。同一个 xlsx,在 A 只读、在 B 可编辑——取决于它是远端还是本地,用户无法预期。
3. **维护双份**:同格式两套渲染实现(xlsx、md/text),分类逻辑双轨,新增格式要改两处。

## 2. 目标 / 非目标

### 目标
- 收敛为**一套预览面板**,同时具备 A 的格式广度与 B 的编辑能力。
- 取数、分类、渲染、编辑门控四层各自单轨化,新增格式只改一处。
- 消除「工作台点文件跳去 Panel B」的交叉跳转;交付物卡「预览」始终落到同一个面板。
- 保持白标:面板内不出现上游引擎名(见 §7)。

### 非目标
- 不改交付物的**产出 / 登记 / 门控**链路(`result_file` 插件、`deriveOpenTargets`、outbox 收集、exists 回填)——那是 PR #254/#255 的范畴,本次只动**预览呈现层**。
- 不动 `side-panel.tsx` 的**浏览器 tab** 能力(Electron 原生 WebContentsView),它与文件预览正交,保留。
- 不改 server 端 API(取数复用现有 `/files/raw`、`readWorkspaceFile`、`downloadWorkspaceFile`)。

## 3. 设计:四层单轨化

> 术语:**source** = 交付物来源,`{ kind: "url", url }` 或 `{ kind: "workspace", workspaceId, path }`。

### 3.1 取数层(最硬)· `loadArtifactContent` ✅ 已落地(Phase 1)
`artifacts/artifact-content.ts` 里一个**与 React 无关的纯函数**(而非 hook),输入 `source` + `mode`,输出判别联合:
```ts
export type ArtifactSource =
  | { kind: "url"; url: string }
  | { kind: "workspace"; client: OpenworkServerClient; workspaceId: string; path: string };
export type ArtifactContent =
  | { kind: "text"; data: string; contentType: string | null; updatedAt: number | null }
  | { kind: "binary"; data: ArrayBuffer; contentType: string | null; updatedAt: number | null };
export function loadArtifactContent(source, mode, onProgress?): Promise<ArtifactContent>;  // mode 重载精确定型
```
- `source.kind === "url"` → `fetchWithProgress`(带 `DownloadProgress`,回报进度)。
- `source.kind === "workspace"` → `client.readWorkspaceFile`(文本)/ `downloadWorkspaceFile`(二进制)。
- **不含门控/缓存**:两面板各自在原有 `useQuery` 里调用它——统一取数的同时保留各自的 query key、门控(exists、url 不入此路)、以及 ArtifactPanel 保存的乐观并发语义(workspace 二进制 `updatedAt` 恒返回 null,由调用方用 `target.updatedAt` 回填)。
- 采用纯函数而非 hook,是为**零改动 B 的保存/编辑耦合**、且可脱离 QueryClient 单测。
- 落地:A(`remote-file-preview.tsx` 的 3 处 URL 取数)与 B(`artifact-panel.tsx` 的 queryFn)均改用;新增 `scripts/artifact-content.test.ts`(5 pass);app typecheck 0 error。

### 3.2 分类层 · 单一 `preview` 派生 ✅ 已落地(Phase 2)
- 前端:抽出 `previewForPath(path): OpenTargetPreview`(`open-target.ts`）作为**唯一事实源**;`classifyOpenTarget` / `targetFromFile` / `fileTargetFromCatalogPath` 都经它派生,前端不再有第二套按扩展名的 `preview` 映射。
- server:`artifactPreviewForPath` 补齐 `video` 分类,与前端 `previewForPath` 达成**逐项一致**(此前 `.mp4` 等在 server 漏判 → `external`,导致同一文件按来源不同分类不一致)。
- **漂移守卫**:app `scripts/preview-classify.test.ts` 与 server `artifact-preview-classify.test.ts` 断言**同一张映射表**(各 20 例),任一侧改动即报警。
- 跨包代码级共享(app↔server 不共用包)留作后续;当前以「同规则 + 双侧测试锁定」保证一致。
- A 侧渲染仍用 `file-preview.ts` 的 `classifyFilePreview`(FilePreviewKind,含 office/audio 更细粒度 + `officeFamily`);其与 `previewForPath` 的合并留待渲染注册表统一(Phase 3)。

### 3.3 渲染注册表 · A∪B 超集
一张 `kind → Renderer` 注册表,key 为 `ArtifactRenderKind`(`artifact-render-kind.ts`,超集:webpage/image/video/audio/pdf/sheet/doc/slide/office/html/csv/text/unsupported)。叶子渲染器复用现有共享件(`artifacts/preview.tsx`、`office-preview.tsx` 的 `PptxBytesPreview`)。合并后每种格式**只保留能力最强的一个实现**:

> **拆分实施(每子步一 PR):**
> - **3a** ✅ 已落地:`ArtifactRenderKind` + `artifactRenderKind()` 派生 + 工作台 `FilePreviewView` 改为穷举 `switch` 注册表(A 单侧,行为不变;`renderRemoteArtifact`)。
> - **3b**:渲染器接收「已加载内容」(取数解耦),注册表脱离 URL 耦合。
> - **3c**:Panel B 只读渲染改用同一注册表(共享渲染器)。
> - **3d**:编辑门控 + B 的文本/表格编辑器纳入注册表(仅 workspace 源可编辑)。
> - **3e**:工作台 file-preview 接管 workspace 源;交付卡本地预览/文件列表点击不再外跳。

| kind | 合并后渲染器 | 来源 |
|---|---|---|
| image / video / audio / pdf | 原生标签 | A |
| markdown / text | `MarkdownPreview` / `PlainText` + 可选编辑 | B 编辑 + A 只读 |
| csv/tsv | `CsvPreview` 自绘表格 | A |
| sheet(xlsx/xlsm) | `SheetEditor`(可编辑),只读源降级只读 | B(能力更强) |
| doc(docx/docm) | `DocxPreview`(docx-preview,失败回退在线) | A |
| slide(pptx/pptm) | `PptxBytesPreview` | 共享 |
| legacy office | 微软在线预览器 iframe | A |
| html | `HtmlDocPreview`(srcDoc+base) / `HTMLPreview` | A/B 择优 |
| webpage(result_url) | 沙箱 iframe | A |

### 3.4 编辑门控
- **可编辑 = `target.kind === "file"` 且 source 为 workspace(非远端 URL)且格式属可编辑集(text/markdown/sheet)。**
- URL 交付物(COS 直链 / replay public)强制只读——无 server 写回路径。
- 保存沿用 B 的 `writeWorkspaceFile` / `writeWorkspaceBinaryFile` + `baseUpdatedAt` 乐观并发。

### 3.5 宿主落点
- 以**工作台(Panel A)为品牌承载面**,把 B 的「server 读 + 本地编辑」并入工作台的 `file-preview` 模式。
- `side-panel.tsx` 收敛为**纯浏览器面板**(移除 artifact tab 分支);`panel-tab-store` 的 artifact tab 相关状态随之下线(浏览器 tab 逻辑保留)。
- 工作台「结果文件 / 文件目录」点击 → 走**工作台自身** file-preview,不再 `onOpenTarget` 外跳。

## 4. 分阶段实施

> 每阶段独立可合、可回滚;顺序自底向上,先把地基铺平再拆旧面板。

**Phase 0 · 抽取共享(无行为变化)** ✅ 已合并(PR #255)
- 把 A 的远端预览子系统(`fetchWithProgress` → `FilePreviewView`,含 CSV/xlsx/docx/pptx/html 渲染器)从 `workbench-panel.tsx` 抽到 `artifacts/remote-file-preview.tsx`,工作台引用。
- 验收:UI 零变化,typecheck 通过。

**Phase 1 · 统一取数层** ✅ 已落地
- 落纯函数 `loadArtifactContent(source, mode)`(`artifacts/artifact-content.ts`);A 的 `remote-file-preview` 与 B 的 `artifact-panel` 都在各自 `useQuery` 里改用它取数,保留各自门控/缓存/保存语义。
- 验收:`bun test scripts/artifact-content.test.ts` 5 pass;app typecheck 0 error。远端交付物 + 本地文件预览取数路径不变(行为保持)。

**Phase 2 · 统一分类层** ✅ 已落地
- 前端抽出 `previewForPath` 唯一事实源;server `artifactPreviewForPath` 补 `video` 达成逐项一致;双侧测试(各 20 例)锁定同一映射表。
- 验收:app/server preview-classify 各 20 pass;open-target(19)/list-artifacts(3)回归通过;两端 typecheck 0 error。

**Phase 3 · 合并渲染注册表 + 编辑门控**(拆 3a–3e,每子步一 PR,见 §3.3)
- **3a** ✅ 已落地:`ArtifactRenderKind` + `artifactRenderKind()` + 工作台 `FilePreviewView` 改为穷举 `switch` 注册表(A 单侧,行为不变)。验收:`artifact-render-kind` 22 pass;app typecheck 0 error。
- **3b** ✅ 已落地:内容类渲染器拆「载入器 + 纯展示视图」——`CsvTable`/`TextDoc`/`HtmlDoc`/`XlsxTable`/`DocxDoc`/`PptxDoc` 只接收**已加载内容**、不再自取数;载入器（`useArtifactText`/`useArtifactBinary`）改按 `ArtifactSource` 取数,queryKey 用新纯函数 `artifactSourceKey(source)`,脱离 URL 耦合;office 回退直链/HTML baseHref/markdown 判定作为展示线索单独下传。原生标签类仍直接用 URL。A 单侧行为不变。验收:`artifact-content` 9 pass(含 4 例 `artifactSourceKey`);app typecheck 0 error。
- **3c** ✅ 已落地:新增共享 content-driven 注册表 `renderArtifactContent(kind, content, hints)`(穷举 `ArtifactRenderKind`,复用 3b 纯视图 + 原生标签,媒体 `mediaUrl` 由调用方给远端直链/工作区 blob objectUrl)。Panel B 只读渲染经 `renderKindForPreview(target.preview)` 收敛到此注册表(取代原 ~8 个内联分支),编辑(文本/表格编辑器)、取数、保存(乐观并发)、工具条**均不动**;B 顺带获得 video 预览。A 仍走各自取数载入器(内部同调这批纯视图),两条派发留待 Phase 4 收敛。验收:`artifact-render-kind` 32 pass(含 10 例 `renderKindForPreview`);open-target/file-preview/preview-classify/artifact-content 回归 57 pass;app typecheck 0 error。
- **3d** ✅ 已落地:抽出编辑门控纯模块 `artifact-edit.ts`——`isTextContent`/`isEditableTarget`/`canEditAsText`/`usesSheetEditor`/`autoEditsOnOpen`/`textEditorLanguage`,核心门控**仅工作区文件(`kind==="file"`)可编辑、远端 URL 只读**;并保留 csv/tsv 归 sheet 但只读用表格编辑器、编辑用文本的既有二相性。Panel B 的编辑器选择/工具条显隐/保存守卫全部改经此模块(分支结构与行为不变,workspace-only 门控显式化,供 3e 判定远端只读/工作区可编辑)。编辑器仍挂在 Panel B,物理并入共享可编辑面板留待 3e。验收:`artifact-edit` 11 pass;`artifact-render-kind`(32)/`open-target` 回归通过;app typecheck 0 error。(注:`artifact-spreadsheet` 2 例为 0710 既存陈旧测试失败,与本步无关——测试仍按旧 `{name,text}` 调用而模型已改 `{name,content}`。)
- **3e** ✅ 已落地:工作台 file-preview 接管 workspace 源。工作台会话状态新增 `artifactTarget`(与远端只读 `filePreview` 互斥)+ `openArtifact`/`openWorkbenchArtifact`;工作区交付物就地复用 Panel B 的 `ArtifactPanelView`(读+编辑+下载,零改其内部),关闭返回待办。`session-page` 的 `openTarget` 把工作区(`kind==="file"`)交付物从「外跳 Panel B artifact tab」改为 `openWorkbenchArtifact`——交付物卡 / 文件列表 / 文件树 / 自动打开一律就地落工作台,不再外跳。验收:`workbench-store` 5 pass;相关 7 套回归 100 pass;app typecheck 0 error。(Panel B 经 artifact rail 仍可达,彻底下线留待 Phase 4。)
- 最终验收:xlsx/md 在本地可编辑保存、远端只读;音视频/CSV/docx/旧 Office/实时网页在统一面板可预览。

**Phase 4 · 下线 Panel B,收敛宿主**(拆 4a/4b,每子步一 PR)

> **终态方向(用户定)**:会话右栏 rail 最终**只保留「工作台」按钮**。产物 rail 本期直接删除(不重定向,产物已由工作台「文件→结果文件」列表覆盖);浏览器 rail 本期保留,**后续单独阶段**再并入工作台。

- **4a** ✅ 已落地:删除「产物」rail 按钮 + `openArtifactRailPane` 处理器 + 随之失效的本地量(`hasArtifactTargets`/`artifactTargetCount`/`openTab`/`selectTab`/`FileText`)。工作区产物改由工作台「文件→结果文件」列表进入(3e 已就地预览)。此后 Panel B 的 artifact tab **无任何活入口**(浏览器 tab 不动)。验收:7 套回归 100 pass;app typecheck 0 error。
- **4b** ✅ 已落地:删除 Panel B 的 artifact-tab 死码——`side-panel.tsx` 的 `activeTab.type==="artifact"` 分支(SidePanel 收敛为纯浏览器面板,连带删除仅供 ArtifactPanel 的 `client`/`workspaceId`/`workspaceRoot`/`isRemoteWorkspace` 入参)、`artifact-panel.tsx` 的 `ArtifactPanel` tab 包装、`panel-tab-store.ts` 的 artifact-tab 机制(`ArtifactPanelTab` 类型、`PanelTab` 联合窄化为 `BrowserPanelTab`、`syncArtifactTargets`/`reconcileOpenArtifactTabs`、`isSameTab`/`syncBrowserTabs` 的 artifact 分支);`syncTranscriptArtifacts` 简化为只维护 `transcriptArtifactTargets` 登记表(交付物卡/工作台产物列表/accessibleTargets 仍读)。浏览器 tab 与 `ArtifactPanelView`(工作台复用)保留。验收:7 套回归 100 pass;app typecheck 0 error;全库无 artifact-tab 残留引用。
- 验收:全部预览入口只进工作台一个面板;浏览器 tab 不受影响;白标零回归。

## 5. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 取数抽象漏掉某来源的边界(CORS 失败 / 远端 stat 缺失) | Phase 1 保留两套 fallback 分支;错误态复用 `PreviewError` |
| 编辑门控误判导致远端文件出现「保存」按钮却写不回 | 门控以 source.kind 为准,URL 源在类型层就无 workspace 写路径 |
| 下线 Panel B 影响 accessible targets / rail 按钮 / auto-open 等旧入口 | Phase 4 前先把这些入口重定向到工作台;逐一列清单验证 |
| 白标回归:合并时误引入上游引擎名字符串 | 走 `t()` + `brand.ts`;§7 检查项 |
| 持久化:`panel-tab-store` 的 localStorage(`openwork:panel-tabs:v1`)残留 artifact tab | 保留浏览器 tab 的 persist,artifact tab 在 merge 时忽略(已 `partialize` 只存 browser) |

## 6. 验收标准

1. 任一交付物(远端 URL / 本地路径 / result_url)「预览」只进**一个**面板。
2. 本地 text/md/xlsx **可编辑保存**;远端同格式**只读**,无误导性「保存」按钮。
3. 音视频、CSV 表格、docx、旧 Office、实时网页在统一面板均可预览(能力不回退于合并前的 A)。
4. 工作台内文件列表点击**不再外跳**。
5. 浏览器 tab 能力不受影响。
6. 白标零回归(§7)。
7. `pnpm typecheck` 0 error;新增/既有回归测试通过。

## 7. 白标检查(硬约束)

- 面板内所有用户可见字符串走 `t()`,品牌名 / 色板取自 `react-app/shell/brand.ts`(`PRODUCT_NAME` / `BRAND`),不硬编码。
- 现存 `#0052D9` 硬编码(`message-list.tsx:283/350`、`workbench-panel.tsx:935/1010` 等)在触及行**顺手迁移到 token**(`var(--mw-brand)` / `primary`),不新增。
- 不在 UI/日志暴露 OpenWork / OpenCode / Cowork;内部包名 `@openwork/*`、`openwork:panel-tabs` storage key 等技术标识**保留不动**。

## 8. 测试计划

- 取数层:`useArtifactContent` 对 url / workspace 两源的单测(文本 + 二进制 + 错误态)。
- 分类层:扩展名 → preview 派生表回归(含 office 家族 sheet/doc/slide/legacy)。
- 编辑门控:workspace 源可编辑、url 源只读的判定单测。
- 端到端手测:远端交付物、本地交付物、result_url、docx/xlsx/pptx/csv/音视频各跑一遍;明暗主题各一次。
- 命令与结果按仓库约定写入 PR 描述,用户可见流程附截图/录屏。
