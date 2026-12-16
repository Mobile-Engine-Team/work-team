# result_file / result_url 预览渲染方式

对话流里的交付物卡片右侧有按钮，点击后在右侧「工作台」预览：
- **`result_file`**（`output_path`）：「预览」按钮 → 按文件类型渲染（见下表）。
- **`result_url`**（`output_url`）：「打开」按钮 → 用 `<iframe>` 打开该网页（`asWebpage`），不做扩展名分类。

分类逻辑见 `file-preview.ts`（`classifyFilePreview`），渲染分支见 `../panel/workbench-panel.tsx`（`FilePreviewView`）。

**工作台宽度**：点击「预览」/「打开」时，右栏临时拉宽到页面的 **1/2**（程序化调整不写入持久化
默认值）；打开工具详情/子智能体等其它情况复位为默认宽度。

## 各类文件渲染方式

| 分类 kind | 扩展名 | 渲染方式 | 依赖 |
|---|---|---|---|
| **image** | png, jpg, jpeg, gif, webp, svg, bmp, avif, ico | 公网直链：原生 `<img>`；资产服务需鉴权地址：`loadArtifactContent` → `blob:` 再 `<img>` | 需鉴权地址走 `assets:fetch` |
| **video** | mp4, webm, mov, m4v, ogv | 同上，原生 `<video controls>` | 需鉴权地址走 `assets:fetch` |
| **audio** | mp3, wav, ogg, oga, m4a, aac, flac | 同上，原生 `<audio controls>` | 需鉴权地址走 `assets:fetch` |
| **pdf** | pdf | 公网直链：`<iframe src=URL>`（浏览器内置 PDF 阅读器）；资产服务需鉴权地址：`loadArtifactContent` → `blob:` 再交给 iframe | 需鉴权地址走 `assets:fetch`；公网直链不 fetch（避免无 CORS 的对象存储失败） |
| **office（表格）** | xlsx, xlsm | 前端 `fetch` 取 ArrayBuffer → **ExcelJS** 解析（懒加载）→ 自绘 `<table>`，还原加粗/斜体/字色、单元格底色、对齐、合并单元格、列宽，多 sheet 用顶部 tab 切换（`xlsx-model.ts` / `XlsxPreview`） | **需源地址可 fetch（跨域需 CORS）** |
| **office（文档）** | docx, docm | 前端 `fetch` 取 ArrayBuffer → **docx-preview** `renderAsync`（懒加载）渲染进容器，保留样式/表格/图片/编号（`DocxPreview`） | **需源地址可 fetch（跨域需 CORS）** |
| **office（工作区旧版文档）** | doc | 工作区上传/生成的 DOC 按 `document` 收集到预览栏，经 `GET /workspace/:id/files/pdf-preview` 由服务端 LibreOffice 转 PDF → iframe 连续阅读（`WorkspaceOfficePdfPreview`）；等待时显示转换耗时，转换失败或 501 时提示下载或使用系统应用打开；下载仍返回原 DOC | 工作区服务需配置 LibreOffice；沿用工作区路径校验及会话 inbox 授权 |
| **office（幻灯片）** | pptx, pptm | **soffice→PDF 优先，pptx-preview 兜底**：工作区文件经 `GET /workspace/:id/files/pdf-preview` 由服务端 LibreOffice 转 PDF → iframe 渲染（`#toolbar=0` 隐藏 PDFium 工具栏）；画布对齐其它预览（灰底 `#F5F7FA` / `--mw-gray-9`、左右 `px-6`、`.mw-preview-scroll`）；转换期间显示阶段文案 + 已耗时秒数（超 30s 追加「首次转换可能较慢」）；转换失败或 501 时回退 **pptx-preview**；公网 URL 始终走 pptx-preview，失败再回退微软在线预览器（`WorkspaceOfficePdfPreview` / `PptxPreview`） | **需源地址可 fetch（跨域需 CORS）**（前端渲染路径；回退时依赖微软） |
| **office（旧二进制/其余）** | doc, ppt, pot, potx, xls, xlsb, odt, odp, ods | 公网直链：微软在线预览器；资产服务鉴权地址：无法交给微软（源站不可达、无 token），显示不可预览 | 微软只吃公网直链 |
| **html** | html, htm | 前端 `fetch` 取源码 → 注入 `<base>` → `<iframe srcDoc>` 内联渲染（绕开对象存储 Content-Type/Disposition 导致 `<iframe src>` 空白下载的问题） | **需源地址可 fetch（跨域需 CORS）** |
| **text（表格）** | csv, tsv | 前端 `fetch` 取内容 → 自带 CSV/TSV 解析（支持引号、转义、字段内换行、CRLF）→ HTML 表格渲染（首行表头、表头吸顶、斑马纹） | **需源地址可 fetch（跨域需 CORS）** |
| **text（其它）** | md, markdown, mdx, txt, log, json, jsonc, yaml, yml, toml, xml, srt, vtt | 前端 `fetch` 取内容后：`.md/.markdown/.mdx` → MarkdownPreview 渲染；其余 → PlainText 等宽纯文本 | **需源地址可 fetch（跨域需 CORS）** |
| **mindmap（脑图）** | markmap | 前端 `fetch` 取 Markdown 缩进大纲 → **markmap-lib** 解析 + **markmap-view** 渲染成可折叠/可缩放的交互式 SVG（`MarkmapPreview`）；渲染失败就地报错，无在线回退 | **需源地址可 fetch（跨域需 CORS）** |
| **other** | 其余未列出的扩展名 | 兜底 `PreviewUnavailable`（不渲染内容，仅顶部「打开」按钮在浏览器中打开） | 无 |

## 说明

- **等待与下载进度**：`PreviewProgress` 的 `processing` 模式用于 Office 转换、网页预览准备和表格解析，仅显示转圈与阶段文案，不显示字节数或比例进度条；Office 转换保留已耗时及超 30 秒提示。下载模式沿用实际已接收字节：总量已知时显示百分比和比例进度条，总量未知时显示已接收字节与转圈，不用固定长度的闪烁条暗示完成比例。
- **判定输入**是 `result_file` 的 `output_path`。绝对 `http(s)` URL会显示「预览」按钮；普通相对工作区路径仍依赖已核验的 OpenTarget 命中后再显示预览。
- **顶部工具条**对所有类型都提供「打开」链接（新标签页打开原始 URL，可下载）。
- **CORS / 外部服务**：图片/视频/音频/PDF 对资产服务需鉴权地址走 `assets:fetch` + blob，公网直链仍原生标签/iframe；**html、csv/tsv、md 等文本类，以及 xlsx/docx/pptx（ExcelJS / docx-preview / pptx-preview 本地渲染）都是前端 `fetch` 渲染**——外部 http(s) 源需对端开启 CORS。仅旧二进制 / ODF 等前端库不支持的格式在**公网直链**上回退微软在线预览器（不需要 CORS，但依赖微软；鉴权 static-resource 不会交给微软）。
- **Office 本地化进度**：xlsx/xlsm（ExcelJS）、docx/docm（docx-preview）、pptx/pptm 均已本地渲染去微软。pptx 保真度有限：工作区文件预览优先由服务端 soffice 转 PDF，转换不可用/失败时回退 pptx-preview，再失败回退微软；公网 URL 交付物不经我方服务、无法转换，仍走 pptx-preview。工作区 `.doc` 使用同一转换服务并以文档方式连续阅读，不交给 docx-preview；转换失败就地提示下载或系统打开。公网直链的旧二进制（.doc/.ppt/.xls）、.xlsb、ODF 仍走微软回退。`officeFamily()`（`file-preview.ts`）按扩展名区分 sheet/doc/slide/legacy，决定远端文件的渲染路径。
- **依赖与体积**：`exceljs` / `docx-preview` / `pptx-preview` 均通过 `await import()` 懒加载，仅在预览对应类型时才进 bundle（pptx-preview 含 echarts，较大）。

## 脑图（mindmap）

- **扩展名约定**：脑图文件固定用 `.markmap`（不是 `.md`）。`.md` 走 text 通道按 Markdown 文本展示，不会渲染成脑图；只有 `.markmap` 才会被识别为 mindmap 渲染类型。
- **分类链路**：`classifyFilePreview`（`file-preview.ts`）按扩展名返回 `"mindmap"` → `ArtifactRenderKind` 加 `"mindmap"`（`artifact-render-kind.ts`）→ `renderKindForPreview` / `renderArtifactContent` / `renderRemoteArtifact`（`remote-file-preview.tsx`）三处分发到 `MarkmapPreview`（`mindmap-preview.tsx`）。前端 `previewForPath`（`open-target.ts`）与 server 端 `artifactPreviewForPath`（`server.ts`）均已加 `.markmap → "mindmap"`，两端测试同步覆盖。
- **渲染实现**：`MarkmapPreview` 懒加载 `markmap-lib`（Transformer 解析 Markdown 大纲为节点树）+ `markmap-view`（SVG 渲染，支持节点折叠/滚轮缩放）。本地工作区文件（`ArtifactPanel` 已加载文本走 `renderArtifactContent`）与远端交付物（`FilePreviewView` 走 `renderRemoteArtifact`）两条路径复用同一组件。
- **产出 skill**：内置 skill `mindmap`（`apps/desktop/resources/presets/skills/mindmap/SKILL.md`）指导 agent 把结构化内容写成缩进式 Markdown 大纲并保存为 `.markmap`，右侧栏即可渲染。
- **工作区取数特判**：服务端 `/files/content` 文本接口的扩展名白名单（`isSupportedWorkspaceTextFilePath`）**不含 `.markmap`**，工作区 `.markmap` 走该接口会被 `MW209110040` 拒绝。因此 `loadArtifactContent`（`artifact-content.ts`）在 workspace + text 模式下对 `.markmap` 特判改走 `downloadWorkspaceFile`（`/files/raw` 二进制接口）+ `TextDecoder` 解码。同时 `artifact-edit.ts` 的 `TEXT_EDIT_PREVIEWS` 收录 `"mindmap"`，使 `.markmap` 被判定为文本内容、按文本加载/编辑。
- **失败处理**：渲染异常时就地展示 `PreviewError`，不回退外部服务（与本地 pptx 一致）。
