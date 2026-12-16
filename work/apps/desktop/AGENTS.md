# apps/desktop — `@mobilework/desktop`

Electron 桌面壳（“MobileWork desktop shell”）：负责主进程、预加载桥与打包。它拉起并管理本地宿主栈（内嵌 openwork-server、opencode 引擎与 sidecar），并把它桥接给渲染端（`apps/app`）。根目录约定见根 `AGENTS.md`，同样适用于本目录。

## 技术栈与目录

- Electron 35 + electron-builder 25 + electron-updater。主进程代码是**普通 `.mjs`**（`"type": "module"`），入口 `electron/main.mjs`。`electron/` 没有 TypeScript 构建步骤 —— `tsconfig.electron.json` 只做类型检查（经 `pnpm typecheck:electron` 运行，复用服务端包的 `tsc`）。
- `electron/` —— 主进程核心：`main.mjs`、`browser-panel.mjs`（嵌入浏览器面板 + 菜单覆盖层，依赖注入工厂由 `main.mjs` 装配）、`workspace-store.mjs`（opencode 配置/命令/技能文件操作 + 旧工作区登记表到 server.json 的一次性迁移；桌面端 `openwork-workspaces.json` 登记表已退役 —— server.json 是唯一工作区权威，依赖注入工厂由 `main.mjs` 装配）、`ipc/`（`mobilework:desktop` 分发用例簇，经 `ipc/index.mjs#createDesktopInvoke` 装配）、`quit-lifecycle.mjs`（退出流程状态机 —— isQuitting / 关闭确认 / dispose 标记都收敛于此，main.mjs 把托盘、关闭、before-quit、信号、壳恢复接到它上面）、`security/`（可信 IPC 门面、壳文档策略 + 导航守卫、带显式状态机的壳恢复（`security/shell-document-lifecycle.mjs`）、原始 CDP 策略、渲染层高危能力的路径/出网授权（`security/desktop-capability-policy.mjs`：工作区判定、高敏目标拒绝、主进程原生确认、出网 origin 允许表与一次性写入凭据））、`preload.mjs`、`runtime.mjs`（宿主栈生命周期；引擎/服务端生命周期走 `runtime-lifecycle.mjs` 里的显式状态机 —— 未登记的迁移只告警并继续；`readServerWorkspaceEntries` 是 server.json 工作区列表与活动顺序的唯一事实读取点，供引擎启动目标选择和 `workspaceBootstrap` IPC 使用）、`updater.mjs`、`file-log.mjs`、`migration.mjs`，外加预加载脚本 `menu-overlay-preload.mjs` / `browser-content-preload.cjs`。
- `electron/mobilework/` —— 约 45 个 `.mjs` 模块（引擎、IPC、存储、凭据保险箱、oidc-*、mcp-proxy、model-proxy、skill-filesystem、预设等），多数在同目录配有 `*.test.mjs`。
- `scripts/` —— 构建/开发工具（`electron-dev.mjs`、`electron-build.mjs`、`prepare-sidecar.mjs`、预设构建器、校验脚本）。
- `server/` —— 嵌入式服务端产物（自带 `package.json` 与 `dist/`）。
- `resources/` —— 打包资产、预设、随包工具；`electron-builder.yml` —— 打包配置。
- **Windows PowerShell UTF-8 包装器** 位于 `resources/shell-wrappers/win32/<arch>/{powershell,pwsh}.exe`（Go 实现；用 `pnpm --filter @mobilework/desktop build:powershell-utf8-wrapper` 重建）。OpenCode 的 bash 工具以 `-NoProfile` 启动 PowerShell，并按 UTF-8 解码 stdout；在 CP936/GBK 的中文 Windows 上，这会把「执行命令 / 输出」面板里的中文变成 `U+FFFD`。包装器启动解释器前设置控制台代码页 65001，在 `-Command` 前加入 `chcp 65001` + `[Console]::OutputEncoding` + `$OutputEncoding` + `$PSDefaultParameterValues['*:Encoding'] = 'utf8'`；仅完整前缀允许跳过重复注入。未显式指定 Python 编码时，子进程补 `PYTHONIOENCODING=utf-8`，保留已有管道隔离与 500ms 排空窗口。接入链路：`win.extraResources` → `runtime.mjs` 前置 PATH + `MOBILEWORK_POWERSHELL_UTF8_WRAPPER` → 服务端 `buildOpenworkRuntimeConfigObject` 固定 OpenCode 的 `shell`。见 `resources/shell-wrappers/README.md`。
- LibreOffice（soffice）是**外置可选组件，不再随安装包分发**（瘦身二阶段，2026-10-22；`sidecar-archives.mjs` 的 `EXTERNALIZED_SIDECAR_ARCHIVES = ["libreoffice"]`，安装包里既无散文件也无归档）。组件包由 `scripts/libreoffice-sidecar.mjs` + `scripts/build-libreoffice-component.mjs`（`pnpm --filter @mobilework/desktop package:libreoffice`）单独产出 `libreoffice.7z` + `.meta`，CI 作为独立 artifact（`mobilework-<env>-components-<platform>-<arch>`）上传；运行期对象路径、校验和与「云端版本」写 `apps/desktop/.env.<env>` 的 `MW_LIBREOFFICE_COMPONENT_{OBJECT_KEY,SHA256,VERSION}_<平台>[_<发行版>]_<架构>`（OBJECT_KEY 逐平台必填，VERSION 可回落到通用键 `MW_LIBREOFFICE_COMPONENT_VERSION`；`SOURCE` / `FILE_NAME` 是 getobject 的固定参数，走全局键带内置默认值）。**下载只走文件服务 getobject 接口**（`{MOBILEWORK_FILE_SERVICE_BASE}/management/api/v1/download/getobject?source=&objectKey=&fileName=`，支持 Range）：预签名直连、过期判定与 `refresh-url` 续签已于 2026-10-30 整体删除，一次下发只发一次 GET。状态面与下发收在 `mobilework/component-service.mjs`（`getLibreofficeStatus` / `provisionLibreoffice`），下载实现在 `mobilework/component-download.mjs`（流式下载 + sha256 校验 + 断点续传：半成品留在 `.download/libreoffice.7z.partial`，重试时带 `Range` 续传，成功后清掉整个 `.download`、失败只保留半成品 + 7z 异步解压 + 暂存目录原子改名；组件目录内的入口布局只在 `componentEntryPath` 定义一次，转换侧的 `soffice-resolution.mjs#resolveSofficeBinAsync` 复用它），版本比对唯一实现在 `mobilework/component-version.mjs`（本地版本落在组件目录内的 `.component-version`；本地没有版本文件按「未知」处理，不催促更新，避免一阶段随包解压出来的旧组件每次升级都重下几百 MB）。**按需触发**：渲染层在预览 office 文件或打开知识库时才经 IPC `mobilework:components:provision-libreoffice` 触发，启动路径既不检查也不下载；进度经推送通道 `mobilework:components:provision-progress` 下发整数百分比（下载 0-90、解压 92/96、就位 98、完成 100，单调不减）。装好后调 `runtime.mjs#refreshOfficeConverter()` 就地改 `config.officeConverterBin`（server 每次请求读它），**不重启 server**。`resolveSofficeBin()` 仍按 env `OPENWORK_SOFFICE_BIN` → 组件目录 → 系统安装解析；缺失时服务端返回 501、渲染端回退 pptx-preview，因此它绝不能变成硬依赖。dev/演示可设 `MOBILEWORK_COMPONENT_MOCK=1` 走模拟下发（`mobilework/component-provision-mock.mjs`，只写占位入口，用于验证状态机与 UI，不用于功能验收）。
- LibreOffice 组件包在构建时由 `scripts/libreoffice-trim.mjs` **裁剪**（离线帮助、词典扩展、图库/模板/向导、firebird 以及 macOS `Frameworks/intl` 残留的 Firebird、内置 Python 脚本引擎和全部 21 套 UI 图标主题）。这是构建期杠杆，不是为了省磁盘：macOS 签名 + `@electron/osx-sign` 遍历 + 公证的成本都随**文件数**增长，裁剪把 macOS 产物从 20538 个文件 / 772 MB 降到 3489 个文件 / 468 MB，且 PDF 输出字节完全一致。绝不能裁剪 `share/fonts`（PDF 导出要嵌入字形）、`share/config/soffice.cfg`、`share/registry`、`program/*.so|dylib`，以及 LICENSE/NOTICE/CREDITS 归属文件。`scripts/libreoffice-sidecar.mjs` 会在裁剪后立刻在每个平台的 runner 上跑一次真实的 pptx→PDF 冒烟转换（`scripts/fixtures/soffice-smoke.pptx`）—— 这条冒烟测试是错误裁剪项与无声保真度回退之间的唯一防线，必须保持接线。设置 `MOBILEWORK_LIBREOFFICE_NO_TRIM=1` 可打进完整套件做保真对比；裁剪状态**以及** `LIBREOFFICE_TRIM_REVISION` 都属于组件包的版本标记，所以切换裁剪或提升该修订号（只要 `libreofficeTrimEntries` 变化就必须提升）都会强制重新准备。
- macOS 签名依赖 pnpm patch `patches/@electron__osx-sign@1.3.1.patch`，它把 `@electron/osx-sign` 的递归文件系统操作并发上限设为 32。未打补丁的遍历器会对整个 LibreOffice.app 树做嵌套 `Promise.all`，间歇性耗尽 GitHub runner 的文件描述符。两条 `package:electron` 命令里都必须保留 `test:osx-sign-walk-concurrency`，并在 `electron-builder` 变更其 `@electron/osx-sign` 版本时重新评估或迁移该补丁。
- 嵌套的 sidecar Mach-O（python `*.so`/`*.dylib`、node、LibreOffice.app）由 electron-builder/osx-sign 的应用级签名覆盖（遍历全部文件、按 `isbinaryfile` 内容嗅探签二进制，不看执行位）；压缩归档内的代码不在这一遍历范围，需要本地后处理入口展开后签名与公证。2026-08-25 那次公证 `Invalid` 的「+x 盲区」根因只是未经实证的推断（见修复记录 `2026-08-25-macos-notary-invalid-unsigned-pip-so.md`）；当时加的显式遍历签名（`scripts/macos-codesign-walk.cjs`，已删除）位于 afterPack 死代码路径里、可证实从未运行，而公证一直保持全绿。公证本身（`scripts/electron-after-sign.cjs`）会断言 `notarytool info` 为 `Accepted`，失败时转储 `notarytool log` —— `notarytool submit --wait` 即使结果是 `Invalid` 也退出 0，过去这个问题要很久之后才以一句含糊的 `stapler Error 65` 暴露出来。它有 `node --test` 套件接进 `package:electron` 预检（`test:electron-after-sign`）。
- 依赖：`better-sqlite3` + `drizzle-orm`、`zod`、`sm-crypto`、`undici`。`opencodeRouterVersion` 固定于 `package.json`。

## 常用命令

```bash
pnpm dev                      # node scripts/electron-dev.mjs（通常经根目录 `pnpm dev` 调用）
pnpm build                    # node scripts/electron-build.mjs
pnpm package:electron         # build-stamp + 构建 + electron-builder（见下文「打包版本标记」）
pnpm check:electron           # 桥接自检
pnpm typecheck:electron
```

本地打包入口为 `scripts/package-windows-oneclick.bat`（转调 `.ps1`）、`scripts/package-mac-oneclick.sh`（可双击 `.command`）、`scripts/package-linux-oneclick.sh`。macOS 默认在 Apple Silicon Mac 上依次构建 x64、arm64 **未签名、未公证**的 DMG、ZIP 与外置 LibreOffice 组件；x64 工具通过 Rosetta 运行，每个架构使用独立源码快照、依赖与编译目录；相同版本的下载内容可复用。配置直接读取 `build-desktop-release.yml` 的默认输入和环境写入步骤：prod 禁用 DevTools、关闭 CDP，uat 启用 DevTools、允许 CDP。支持 `prod|uat|both`、`--arch=both|x64|arm64`、`--cdp|--no-cdp`、`--disable-devtools|--keep-devtools` 及 `--input=<工作流功能输入>=<值>`。详见 `docs/operation-runbooks/local-macos-packaging.md`。Windows/Linux 原有交互入口保持不变。

`MOBILEWORK_MAC_UNSIGNED=1` 是本地与 CI 的未签名模式：打包入口清除签名凭据并关闭公证；生成的 electron-builder 配置显式设置应用 identity=null、DMG sign=false。外置 LibreOffice 同时传 `--no-sign --no-notarize`。不得仅靠删除 `.p12` 环境变量来判断未签名，本机钥匙串仍可能存在证书。

未签名包的本地后处理入口位于仓库根目录 `scripts/sign-mac-package.sh`（`.command` 保留双击兼容），说明见 `docs/operation-runbooks/local-macos-signing.md`。交互选择 x64、arm64 或两者，接收拖入的 .p12 路径、隐藏输入的密码与钥匙串公证配置；公证配置默认 `mobilework-enterprise`，回车接受；默认最多 4 个独立进程并行处理，单包内部依次执行。输出目录交互确认/修改，默认 `~/Downloads/<包版本>-<yyyymmddhhmmss>`；`--out` 指定最终目录且跳过询问，已有目录禁止覆盖。交互终端固定显示阶段、公证状态、真实上传百分比、估算速度/剩余时间与分段耗时；详细输出写入日志。保留原始包，分别处理主应用、归档内代码与外置 LibreOffice；复用 `@electron/osx-sign`、`electron-after-sign.cjs` 的 Accepted 判据及归档工具。仅签外层应用不能覆盖压缩归档内的 Mach-O，必须展开签名、公证后重封装并重新封签外层；默认只生成分发 DMG 与新哈希，`--zip` 才额外生成分发 ZIP 及更新元数据；临时应用 ZIP 仍用于公证。密码只在终端隐藏输入，不进入脚本参数或仓库。

测试与源码同目录，命名 `*.test.mjs`，用**普通 node / `node --test`** 运行（本包不用 bun/vitest），例如 `node --test scripts/osx-sign-walk-concurrency.test.mjs`（`pnpm test:osx-sign-walk-concurrency`）。许多 `electron/mobilework/*.test.mjs` 没有脚本入口 —— 直接用 node 运行。

## 强制约束

### 公众版能力范围

公众版不再提供流程录制：不携带录制器、录制面板、录制工具或回调服务，不部署录制设备授权。历史个人文件与会话不自动删除；旧录制专家入口由 `retired-experts.mjs` 统一隐藏。浏览器自动化服务仍保留。

### HOME 与运行路径

任何从 `HOME`、`USERPROFILE`、`os.homedir()` 或 Electron 的 `app.getPath("home")` 读取/派生路径的改动，都必须同时兼顾开发态与打包态执行：

- `pnpm dev` 以 `MOBILEWORK_DEV_MODE=1` 运行。运行准备阶段，Electron 会把 `HOME` 与 `USERPROFILE` 重定向到隔离目录 `userData/mobilework-dev-data/home`。此后调用 `os.homedir()` 看到的已是受管开发目录，而不是系统用户的真实主目录。
- 正式包通常不启用 `MOBILEWORK_DEV_MODE`，使用系统用户的真实主目录。开发态修复不得改变打包态路径行为。
- 必须明确判定数据属于隔离运行目录还是持久化系统用户目录。持久化的 MobileWork 账户/配置数据，应在重定向前捕获稳定的系统主目录（如 `app.getPath("home")`），或使用 `store.configDir()` 这类权威入口，再把得到的绝对路径传给下游代码和子进程。禁止之后从已重定向的 HOME 重新计算。
- `electron/desktop-path-context.mjs#createDesktopPathContext` 是这一区分的桌面端权威。在 `main.mjs` 中创建一次，把它的绝对 `persistent` / `runtime` 路径注入消费方，并在新增跨进程文件时扩展该上下文；持久化消费方不得在实际桌面链路中再新增 `os.homedir()` 回退。
- 路径敏感的改动要在两种模式下都验证：运行期 HOME 重定向后的 `pnpm dev`，以及未设置 `MOBILEWORK_DEV_MODE` 的生产/打包路径。跨平台代码还须覆盖 Windows 的 `USERPROFILE` 行为。

`models:listNativeCatalog` 的 `readNativeModelCatalog` 仅使用主进程注入的 `desktopPaths.runtime`，只读显式配置的 OpenAI OAuth 与 `zhipuai-coding-plan` API 认证目录并返回四个展示字段；不得跨环境查找、复制认证、返回凭据或投影模型，catalog 可见性不能替代引擎运行验证。

### IPC 通道命名（白牌例外，PR #295）

Electron 主进程↔渲染进程的 IPC 通道已从 `openwork:*` 改名为 `mobilework:*`，因为 `ipcMain.handle` 抛错会通过 `Error invoking remote method '<channel>'` 把通道名暴露给用户。六个 electron 文件（`main.mjs`、`preload.mjs`、`updater.mjs`、`migration.mjs`、`menu-overlay-preload.mjs`、`browser-content-preload.cjs`）中的 `handle`/`invoke`/`on`/`send` 必须**成对**修改。**仍刻意保留 `openwork:`**：`openwork:native-menu:*` 窗口事件常量（通道名同时用作渲染端的 `window` 事件名 —— 跟踪于 #294），公众版系统协议由 `app-identity.cjs` 按渠道派生，不注册内网版的 `openwork://`。

### 开发态引擎插件预装

`apps/desktop/resources/opencode-plugin-seed` 是随包的离线运行依赖（构建产物，不入 Git）。当前 mobile-coder 自行写入原生插件接口，只在缺少 zod 时尝试联网安装；宿主仅预置完整 zod，不携带旧引擎插件、SDK 或 npm 锁文件，不另写一份插件接口实现。

`plugin-seed-runtime.mjs` 从当前引擎实际安装目录解析 zod，校验版本与引擎声明一致；不得从仓库其他依赖树补取缺失包。开发态先完成 vendor 运行时更新，再生成预置；打包态取本次发布资源的运行时。生成器不再调用包管理器或联网，准备失败阻止开发启动或打包。资源标记包含布局和原包内容摘要，同版本字节变化也会重建。手动准备：

```bash
node apps/desktop/scripts/prepare-opencode-plugin-seed.mjs --outdir apps/desktop/resources/opencode-plugin-seed
```

运行期复制到当前账号配置目录与工作区 `.mobile-coder`，由 `@openwork/mobilework-paths/opencode-seed` 统一执行暂存复制和发布。既有工作区不会因本次优化被自动删减依赖；不迁移旧包数据。原子登记、权限、重试和请求预算不变。真实引擎离线回归见 `vendor/mobile-coder-runtime/plugin-seed-live.test.mjs`，性能与兼容边界见 `docs/fix-records/2026-11-06-workspace-preparation-runtime-seed.md`。

本机残留 `opencode serve` 进程 / 死 Flock 锁的手工兜底：根目录 `pnpm clean:opencode`（杀掉本机所有 `opencode* serve` 并清理死锁目录）。桌面端启动时会自动清理本包 sidecar 与死锁，该脚本用于异常残留场景。

### 运行时 OIDC/后端配置（`.env.prod` / `.env.uat` · `MOBILEWORK_ENV`）

运行时 OIDC/上报/MAF 配置按环境分成两份**入库**文件：`apps/desktop/.env.prod`（生产）与 `apps/desktop/.env.uat`（测试）。选哪一份由环境变量 **`MOBILEWORK_ENV=prod|uat`**（缺省 `uat`）决定。解析分两套口径，**打包绝不读取个人覆盖**：

- 打包（`scripts/electron-build.mjs` + `scripts/electron-after-pack.cjs`，`resolvePackagedDesktopEnvFile`）：`uat` → `.env.uat`；`prod` → `.env.prod` → `.env.demo.local`（旧文件，仅作向后兼容回落）。**不读 `.env.<env>.local`**。
- dev（`scripts/electron-dev.mjs` 与 `electron/demo-env.mjs`）：`uat` → `.env.uat.local` → `.env.uat`；`prod` → `.env.prod.local` → `.env.prod` → `.env.demo.local`。dev 内联优先级在 `demo-env.mjs`，**改一处必须同步另一处**。

`.env.<env>.local` 是个人覆盖，gitignored，只影响本机 dev；两份基线文件入库（地址非密且必须 baked 进包）。**包内文件名固定是 `<resources>/.env.demo.local`**，不随环境变化——`electron-builder.yml` 的 extraResources、`loadDemoEnvFile()` 的 packaged 分支都认这个名字，构建时只是把选中的仓库基线拷成它。本地 `pnpm package:electron` / `pnpm dev` 不设变量即 uat；打生产包用 `MOBILEWORK_ENV=prod`。

桌面端登录固定走云犀统一认证（rbacmgr，无 provider 开关）：`OIDC_BASE_URL` 即完整 API base（UAT 含 `/mw2yunxi/rbacmgr/api` 前缀，PROD 新网关含 `/mw2yunxi/api/rbacmgr/api` 前缀），authorize/token/userinfo/登出端点与 `ResponseResult{code,message,data}` 包装的处理都在 `electron/mobilework/oidc.mjs`；`OIDC_CLIENT_SECRET` 可选（配置后 token 交换携带）。新增运行时 env 键时同步加进 `scripts/electron-dev.mjs` 的 `RUNTIME_ENV_INJECT_KEYS`，否则 `pnpm dev` 下 Electron 子进程读不到。

本地 `pnpm dev`：`scripts/electron-dev.mjs` 会按同一优先级解析 env 文件，把 `OIDC_*` / `CMCC_BASE` / `YUNXI_*` / `MOBILEWORK_ENV_NAME` / `MAF_*` **显式注入** Electron 子进程（并打印 `OIDC host=…`），不单靠子进程自己再读文件。启动后看终端这行或 `~/.mobilework/electron-dev/logs/main.log` 里的 `OIDC_HOST=` 即可对账。若仍连到生产 IP，先完全退出旧的 MobileWork 窗口再起——单实例锁会把第二次启动的焦点交回旧进程，旧进程的 OIDC 不会跟着变。

OTEL 遥测端点也按环境维护在这两份文件里：**`MW_OTEL_PLUGIN_ENDPOINT`**（`mobilework-otel` 插件的 OTLP http/json 采集地址；缺省/留空则插件完全不启用）。它不需要进 `electron-dev.mjs` 的显式注入清单——`runtime.mjs` 的 `buildChildEnv` 会把 env 文件全量键铺进嵌入 server 与引擎进程 env，插件（`apps/server/src/mobilecoder-plugins/mobilework-otel.ts`）在首个引擎事件时惰性读取。注意 `parseDemoEnv` 会过滤 `MOBILEWORK_`/`OPENCODE_` 前缀键，这类按环境区分的键一律用 `MW_` 前缀。

主进程出站 OTel 追踪（云犀/OTA/MAF 三类请求的 span 上报 MobileOPS）**已稳定、始终启用**：`MW_OTEL_EGRESS_ENABLED` 动态开关与 `build-info.json` 的 `otelEgressEnabled` 已于 2026-10-29 退役，不再有 workflow 输入、env 开关或开关解析模块。`MW_OTEL_EGRESS_ENDPOINT` 可覆盖 OTLP 端点（缺省复用 `MW_OTEL_PLUGIN_ENDPOINT`；本地用 ops 的 LGTM 镜像联调时在 `.env.<env>.local` 指向 `http://127.0.0.1:43180`）；两者都为空时不加载 SDK、不上报，只记一条 warn。`MW_OTEL_EGRESS_SAMPLE_RATIO` / `MW_OTEL_EGRESS_<CLASS>_SAMPLE_RATIO` 仍按类降采样。埋点与验收见 `docs/designs/mobilework-ops-egress-otel.md`。
引擎 run trace 续接：二开 OTEL 插件在每个 run 的 session span 创建后把 W3C traceparent（由上游 propagator 生成，不手拼）写入 `MW_ENGINE_TRACE_REGISTRY` 的 NDJSON `{s,r,tp,at}`（`electron/mobilework/engine-trace-registry.mjs` 启动清空、runtime.mjs 注入；解析/匹配唯一实现在 `@openwork/mobilework-paths/engine-trace-registry`）。两个读方：引擎内 maf-shield 读它把 `traceparent` 注入宿主桥 `/maf/moderate`；桌面主进程处理渲染层 `maf:moderate` IPC 时用同一 registry 读取（`engine-trace-registry.mjs` 的 `readEngineTraceparent`），把渲染层送检也并入当前任务（run）的 trace。以「任务记录」（runID = 用户消息 id）作为 trace 归属的单一事实源：每个任务一条 trace，迟到补投/重试都命中已有任务，子会话继承父任务（不单独建 run span，registry 写一条 r 为空的别名），idle 只结束 span 不清任务记录；跨轮关联用 span 上的 `session.id` / `input.x_msg_id`。moma 模型调用 trace 关联：model-proxy 把入站 W3C traceparent 的 traceId/spanId 写进 `MW_MODEL_TRACE_REGISTRY` entry，二开 OTEL 插件按 assistant 消息 llm span 精确匹配（标题生成等内部调用插队不再错位；trace 未开启时回退按序消费）。同开关还导出 OTel logs（`scope.log()` / `emitEgressEvent()`，与 traces 同端点 `/v1/logs`），带 span 上下文的日志在 Loki 里可反查 Tempo；主进程文件日志仍只落盘。
主进程与引擎 traces/logs 在批处理前共用 `@openwork/types/telemetry-privacy`：手机号保留前三后四、邮箱与银行卡号替换为脱敏标记，只处理遥测副本。`user.name` 与 `user.phone` 统一放在 Resource；手机号允许重号，不作为唯一账号键。身份逐条读取当前账号快照，span 固定开始时的身份，带同进程 span 上下文的日志沿用该身份；未登录或快照缺失不补造身份。HTTP 采集地址保持现状（2026-11-02 用户明确要求，本次不启用 TLS）。
`mobile_work.maf.moderate` 的 `input.value` 记录实际发送的 JSON 请求体，`input.mime_type` 为 `application/json`；请求体仅序列化一次，由业务请求与 span 共用，遥测副本统一脱敏。只记录 `buildMafBypassRequest` 生成的参数，不附加未发送的 IPC 历史、用户自定义信息或认证请求头。

后续新模块接入只需在唯一出网点调用 `traced-fetch.mjs` 的 `tracedRequestIntranet` / `tracedFetch` / `tracedEgress`（多步流程用 `withEgressSpan`，内部请求自动成为子 span），按类降采样用 `MW_OTEL_EGRESS_<CLASS>_SAMPLE_RATIO`（无需改采样代码）；接入指引见该设计文档 §4.9。会话 trace 由主进程 `mobilework/session-trace-context.mjs` 统一提供：`mobilework:invoke` 从 IPC payload 的 `sessionId` 建立 AsyncLocalStorage 作用域（读 engine run trace registry 该会话最近的 run traceparent），`traced-fetch.mjs` 统一消费父级与 `session.id` 属性；出站点（含 `account:fetchRemainTokenCount` 用量预检/checkTokens）不再各自传 traceparent 或判断会话。无会话 / 新任务首发 / registry 无条目时自动退回独立 root trace。

Linux 安装路径由 app-builder-lib 补丁的 Linux helper 从 extraMetadata.mobileworkLinux.installDir 集中派生，FPM 文件目标、desktop Exec 和安装/卸载钩子必须一致；路径各段不得含空白、反斜杠或越界段。实际程序（linuxExecutableName）、/usr/bin 入口（linuxCommandName）和 deb/rpm 包名（linuxPackageName）分别取身份字段：prod 安装到 /opt/CMCC/MobileWork，程序为 mobilework，入口为 /usr/bin/MobileWork，包名为 com.chinamobile.mobilework；UAT 对应 /opt/CMCC/MobileWork-UAT、mobilework-uat、/usr/bin/MobileWork-UAT。麒麟安装器和卸载器按 Debian 包名查已安装图标，包名与程序名不同，所以补丁在包内再放一份以包名命名的图标，不能改成 postinst 复制。身份、包名、协议与数据目录统一由 app-identity.cjs 派生。不能使用显示名生成实际路径，也不能通过 --no-sandbox 规避 Chromium SUID wrapper 对空格的拆分。安装后确保 chrome-sandbox root:root 4755，失败明确警告；卸载须区分升级且仅清理本包入口，不递归删除旧目录或用户数据。pnpm 的 app-builder-lib@25.1.8 补丁和锁文件保持同步，已有 Windows NSIS 修复必须保留。

`Build desktop release` GitHub Action 用 **`build_env` 输入（prod|uat）**（workflow 缺省仍是 **prod**，与本地缺省 uat 分开，避免误发测试配置的生产包）：默认直接用仓库里的那份文件，若设置了 `ENV_PROD_B64` / `ENV_UAT_B64`（整文件的 base64；prod 还兼容旧的 `ENV_DEMO_LOCAL_B64`）则以 secret 覆盖写。缺文件又缺 secret、或文件缺 `CMCC_BASE`/`MOBILEWORK_ENV_NAME`/`OIDC_BASE_URL`/`OIDC_CLIENT_ID` 时 fail fast。本地 `package:electron` 走 `electron-build.mjs --strict-env`，同样校验这四项，要求 `MOBILEWORK_ENV_NAME` 与 build env 一致，且 `CMCC_BASE`/`OIDC_BASE_URL` 是合法的绝对 http(s) 地址（纯 dev 的 `build:electron` 只 warn）。**改仓库文件即改配置；只有在用 secret 覆盖时才需要同步重新生成 base64**（`base64 -w0 apps/desktop/.env.prod`，PowerShell 用 `[Convert]::ToBase64String([IO.File]::ReadAllBytes("apps\desktop\.env.prod"))`）。产物 artifact 名带环境前缀 `mobilework-<env>-<platform>-<arch>`，未签名 Mac 额外带 `-unsigned` 后缀（组件 artifact 同样分开）。macOS arm64 在 `macos-15`、x64 在 `macos-15-intel` 上原生构建；矩阵守护测试为 `scripts/release-matrix.test.mjs`。七个目标可同时勾选：默认启用 `build_win_x64`、`build_mac_x64_unsigned`、`build_mac_arm64_unsigned`、`build_linux_x64`、`build_linux_arm64`；保留 `build_mac_x64`、`build_mac_arm64` 作为签名公证入口，默认关闭。一个目标都不勾会在 setup 明确失败；`ref` 缺省 `develop_public`。`obfuscate` 缺省 `on`（打包期混淆，`off` 仅供排障）。`upload_cos` 输入与 `upload-cos` job 已于 2026-10-29 移除，安装包只走 Actions artifacts。`notify_email` 默认 true；开启时打包成功后 `notify-email` job 发 SMTP 邮件，只通知完成并指向 Actions run 下载 artifacts，验证构建可显式关闭（需 `RELEASE_NOTIFY_EMAIL` + `SMTP_*` secrets）。

外部 Skill 的 26 项业务配置（含 `CALL_ASSISTANT_AES_KEY`）仅从当前环境的云端配置接口获取。
开发态、UAT 和 PROD 使用同一路径；不再提供环境变量、workflow 输入或包内字段控制本地/云端来源。
`resources/skill-packaged-defaults/*.bin` 与 `.env` 中的 PID 内部密钥已移除，构建清除历史暂存配置，
`beforePack` / `afterPack` 拒绝携带受管业务值或本地默认配置的产物。
宿主仅向 server/引擎传递可信环境与网关，退役的开关、资源路径及内部密钥继续按大小写不敏感规则过滤。
授权时按 Skill 与变量名请求云端，失败不回退本地；响应只保留在当前会话的内存授权中。
公众版已退役 `CALL_ASSISTANT_PID`，不再获取内部 PID 密钥或生成、下发 PID；旧身份文件中的 PID 仍不读取。
登录、遥测和功能配置仍按原有运行配置加载；MAF 云端配置见下节。操作说明见
`docs/operation-runbooks/toggle-skill-cloud-config.md`（保留原路径兼容文档链接）。

### MAF 云端配置

`MAF_ENABLED`、`MAF_URL` 仅从云端获取：
`configType=skill`、`moduleName=mobilework-maf`。`MAF_URL` 是**完整**旁路检测接口地址
（当前为 `http://36.137.202.167:8081/maf/chat/completions`），送检时直接使用，本地不再拼路径。
同一请求还包含四类可选云端开关
`MAF_INPUT_ENABLED`、`MAF_STREAM_OUTPUT_ENABLED`、`MAF_TOOL_ENABLED`、`MAF_FINAL_OUTPUT_ENABLED`：
缺省/null/空字符串默认开启，显式 false/0 关闭；其中 `MAF_STREAM_OUTPUT_ENABLED` 已不参与送检，
解析放宽（非 true/1 按关闭，非法值不拒绝整份配置），其余三类非法非空值仍拒绝。
`MAF_APP_ID`、`MAF_API_KEY` 已退役：不再随请求下发，也不再参与配置校验；不读取同名 env。
`maf-credentials.mjs` 直接复用桌面
`cloud-credential-request.mjs`，不经过 Skill 授权触发。登录完成和启动恢复登录态时主动预取，
首次送检共享在途请求；成功值只驻主进程内存。登出、登录失效和换号同步清除缓存、取消请求，
迟到响应不得回填；失败不阻断登录，下一次送检可补拉，不能回退静态配置或自动 mock。

**送检已切换为网关旁路检测 API**（替换原 llm_shield `/v2/moderate`）：主进程用登录后获取的
OIDC access token 作 `Authorization: Bearer`，直接请求云端 `MAF_URL` 下发的**完整**旁路检测地址
（当前为网关的 `/maf/chat/completions`；不派生、不写死 IP）。请求体单轮整段：
`{ request_body: 当前消息文本, request_bodys: "", llm_enable: 1, model_choice: 1,
llm_conversation_mode: 1, llm_conf: [{ temp_name: "maf", weight: 1 }] }`，不携带
`History`/`Scene`/`Extensions`。响应 `attack=1` → BLOCK、`attack=0` → PASS；`errmsg` 非空
（服务端未完成检测，如 `Service access timeout.`、`Exceeded concurrency limit`）与网络失败
一律 throw，由调用方按 fail-mode 降级，不得当放行。单次默认超时 `MAF_TIMEOUT_MS=30000`。
**流式输出面不再送检**：主进程对 `facet=streamOutput` 直接本地放行、不出网，`maf:config` 下发的
facets 也把 `streamOutput`/`reasoning` 恒置 false（渲染层不装配流式输出门控）；assistant 终稿
仍由引擎插件 `text.complete` 复核。`MAF_APP_ID`/`MAF_API_KEY` 已退役，鉴权只用登录 token。

拉取失败不再「一次定终身」：可重试失败（不可达、超时、5xx、解密/格式偶发失败）在**本次
拉取内**静默重试至多 3 次（延迟 500ms/1s/2s；总预算 5s，超预算不再发起新尝试，只等最后一次
尝试自己的 10s 超时收口）；401/403/404 与配置本身不合法属确定性失败，只拉一次、不空转。
未登录（拿不到 token）与本地环境文件解析不出地址同样不重试。

渲染层经原有 IPC 送检；引擎插件经鉴权后的宿主桥 `/maf/moderate` 调用同一个 `maf.mjs`。
主进程每次送检采用云端总开关与四类开关；鉴权凭证是登录态 OIDC token（每次实时解析、不落盘），登录前预热的引擎无需重启。渲染层每次发送
读取当前配置，不缓存跨登录开关；逐模型策略保持原有缓存。仅显式 `MAF_MOCK` 启用演示。

**本机逐模型开关是 `moderate()` 的第一道闸门，位于拉云端配置之前。** `main.mjs` 装配时经
`setMafModelsPath(desktopPaths.persistent.modelsJsonPath)` 注入路径（与注入引擎的
`MAF_MODEL_POLICY_PATH` 同一份文件），`maf.mjs` 用
`@openwork/maf-shield/model-policy-fs` 的 `createMafPolicyReader` 按 mtime+size 读它：
本机把官方总开关或某个自建模型的开关关掉后，属于该范围的送检在**取云配置之前**直接回 PASS——
既不拉云也不出网；改开关的下一次送检即生效，不等配置缓存过期。送检请求经 gate 带 `provider`
（`MafGate`，见 `@openwork/maf-shield/host-contract`）：渲染层 `maf:moderate` 的 `payload.provider`、
宿主桥 `/maf/moderate` 的 `input.provider`、提示词润色的 `model.id`。
**`provider` 缺失 = 模型未知**（后台任务发起、插件实例重建后的补审、润色直调），
统一按本机官方总开关处理。判定逻辑只有一份（`packages/maf-shield/src/model-policy.mjs`，
原生 ESM，插件与主进程共用），主进程不另写一份解析。这条闸门只做减法：云端总开关与四类开关
照旧生效，两类都关即跳过。

发送照常，配置检查发生在**送检那一刻**：引擎插件输入面调宿主桥 `/maf/moderate` 时，
`maf.mjs` 才发现云端配置在不在。缺失时它抛 `MafConfigUnavailableError`，`main.mjs` 的路由
把它转成机器可读原因码 `MAF_CONFIG_UNAVAILABLE_CODE`（`@openwork/maf-shield/host-contract`）；
引擎侧 `createMafDesktopTransport` 据此抛 `MafConfigUnavailableError`，`ModerateClient`
**不走 retry 退避**（宿主已在拉取链路里重试过）直接降级并带 `degradedCause: "config-unavailable"`，
插件把这一轮的话术换成「安全合规检测服务配置信息拉取失败，请重试」。用户消息此时已由
`chat.message` 落库，渲染层按既有拒答识别（`mafRefusalKindFromErrorText` → `config-unavailable`）
把它显示成一条持久化的 assistant 提示气泡（与输入面拒答/降级同一形态、同一套本地记录）——
即「发送照常、以一条 assistant 消息收尾」，不做发送前拦截、不弹 toast。MAF 服务本身不可达
仍走原来的「暂时不可用」话术与暂停/重连流程，两条成因不混。
云端 MAF 配置与退役凭据键的同名旧静态值在运行环境与打包边界剥离；密钥不下发给渲染层、引擎或 Skill shell。
仅纯加解密函数复用 `@openwork/mobilework-auth/config-crypto`，不新增 Skill 变量注册。

### 搜索云端凭据

开发态、UAT 与 PROD 均不读取本地搜索 JSON，也不随安装包分发搜索配置。
搜索协议参数由 `@openwork/types/search-contract` 的 `SEARCH_POLICY` 统一提供；
新闻日期检索采用已测试的宽松候选与本地发布时间筛选；候选覆盖有限，不保证全网召回或原网页时间已核验。
历史搜索配置文件与构建入口已移除，构建清理旧的 `resources/mobilework-search.config.json`。
默认开发态与 UAT 共用 `.env.uat` 网关；显式选择 PROD 时沿用 `.env.prod` 的
`CMCC_BASE`，由 `cloudConfigResolveUrl()` 拼接统一接口路径，不另建搜索专属地址来源。
PROD 地址已配置，真实接口验证等待生产上线。

密钥始终由当前统一身份经 `cloudConfigResolveUrl()` 获取：
`configType=skill`、`moduleName=mobile_search`、`configKey=[MOBILEWORK_SEARCH]`。
`search-credentials.mjs` 复用现有云端加密响应协议，以用户 token 与随机 requestId 解密；
成功值仅写入主进程 `MOBILEWORK_SEARCH_API_KEY`，不落盘、不经 IPC 返回。
登录完成与启动恢复登录态时异步预取；每次搜索读取当前环境变量，缺失时共享一次补拉。
拉取失败不再「一次定终身」：可重试失败（不可达、超时、5xx、解密/格式偶发失败）在**本次
拉取内**静默重试至多 5 次（延迟 500ms/1s/2s/4s/8s；总预算 30s，超预算不再发起新尝试，只等最后一次
尝试自己的 10s 超时收口）；401/403/404 与凭据值不合法属确定性失败，只拉一次、不空转。
未登录（拿不到 token）与本地环境文件解析不出地址同样不重试。
获取失败不影响登录，也不回落旧配置。身份变更同步清空并取消在途请求，迟到响应不得回填。
密钥由云端维护，再次登录或重启后重新获取，不需要重新打包。

`runtime.mjs` 的环境组装与实际 spawn 边界、受管引擎及 Skill shell 均剥离搜索私有变量。
`search-service.ts` 每次出站前调用宿主注入的云端凭据解析器，不接受 shell 静态密钥兜底；
未注入解析器的独立服务端返回搜索未配置。插件与客户端服务端均不设置搜索并发数量上限，
独立查询直接执行，不按会话拒绝或在客户端排队。相同日期查询的在途守卫、超时与取消保留。

### 模型云端策略（首页深度洞察的 auto 候选清单）

首页「深度洞察」四个专家团（深度研究 / 智慧巡察 / 财经专家 / 商品推荐，内置团队 slug：
`deepinsight-mw`、`deepinsight-zyzx-mw-light`、`deeptrading-agent-team`、`shoppers-pro`）
使用「自动」模型时，出站请求体里的 `plugins[auto-router].allowed_models` 改为云端下发：
`configType=skill`、`moduleName=mobilework-models`、`configKey=[ALLOWED_MODELS]`。变量值是
JSON 数组字符串，元素为 `provider/model` 模型引用；重复元素去重保序，任一元素不合法则整份
作废（不部分采纳）。

- **契约唯一源**：`@openwork/types/model-policy-contract`（`packages/types/src/model-policy-contract.mjs`）
  登记策略定义（moduleName/configKeys）、变量解析器与能力（哪些内置团队使用哪些策略）。
  新增一份云端变量只加契约，`cloud-model-policies.mjs` 的缓存/重试/生命周期代码无需改动。
- **主进程**：`cloud-model-policies.mjs` 负责预取、3 次静默重试（500ms/1s/2s，总预算 5s）、
  确定性失败只拉一次、按策略 + 身份代次缓存、换号清理；成功值只驻主进程内存，不落盘、
  不经 IPC 返回明文。`model-policy-sessions.mjs` 是会话 → 能力的纯内存登记表（容量 2000），
  渲染层发送前登记主会话，模型代理按请求头沿父会话把子代理会话继承登记。
- **注入**：`model-proxy.mjs` 的 `setAutoRouterAllowedModelsResolver()` 由 `main.mjs` 装配；
  代理只在有效模型为 `moma/coding-auto` 时调用解析器，未命中能力或策略未拉取成功时回退
  `MOMA_AUTO_ROUTER_PLUGIN.allowed_models` 的内置清单，模型调用绝不因策略缺失失败。
- **预取与补拉**：启动恢复登录态、登录成功时 `void prefetchAll()`，与搜索/ MAF 预取并行、
  不 await；失败不缓存也不阻断。失败后渲染层每次用这四个专家团发消息前经
  `modelPolicy:prepareSession` 登记会话并触发补拉（IPC 立即返回，补拉异步），成功后本次
  启动期间不再拉取；普通会话发送不触发补拉。换号/登出同步 clear 缓存与登记。
- **生效范围**：严格限定登记的团队 slug。子代理是独立引擎会话（请求带 `x-session-affinity`
  或 `x-session-id` 与 `x-parent-session-id`），主进程按父会话继承能力；未登记会话的
  「自动」请求不调用解析器，行为与接入前完全一致。会话内换/退专家后，渲染层下一次发送
  发现不再命中能力时调 `modelPolicy:forgetSession` 撤销登记；草稿 lead 只在新建任务首发
  （`firstSend`）允许回退，已有会话只看会话自己的 lead。
- **接入新能力**：契约里加能力（或给能力加团队 slug），并在该入口的发送 choke point 调用
  渲染层 `prepareModelPolicyForSend()`；新增云端变量时才需要加契约 definition/parser，若
  还要注入 auto-router 以外的请求字段，再在 `model-proxy.mjs` 加同形态 resolver 并装配。
  完整设计、前后时序图与被否决方案见 `docs/designs/cloud-model-policy-allowed-models.md`。
- **禁止**：不得在第二个模块重写策略缓存/重试；不得让云端清单作用到未登记会话；不得让
  策略失败阻断发送、登录或模型调用；不得把变量值落盘或下发给渲染层/引擎。

### 内网地址的唯一事实来源（`CMCC_BASE` → `electron/mobilework/endpoints.mjs`）

模型网关 / 资产平台 / 门户外链 / 上报 / OIDC 全都挂在**同一个网关 origin** 上，只是路径不同。那个 origin 只有一个来源：env 文件里的 **`CMCC_BASE`**（缺失时回落 `OIDC_BASE_URL` 的 origin）。`endpoints.mjs` 是唯一的派生点：

| 用途 | 派生自 | 消费方 |
|---|---|---|
| 模型网关 | `${origin}/llm/v1`（不继承云犀 API 前缀） | `store.mjs` 的 `defaultModels()`（内置模型 baseUrl）|
| 资产平台（云溪） | `${origin}${MW_GATEWAY_PATH_PREFIX}/asset/api/v1/admin` | `assets-proxy.mjs` |
| 门户 / 个人控制台 / 协议页 | `${origin}` | `network-check.resolvePortalBaseUrl` → `portalBaseUrl` IPC |
| 云犀「我的用量」页（PROD） | `${origin}/mw2yunxi/portalfront/#/agentCenter/myUsage?platform=mobilework` | `runtimeEndpoints.yunxiMyUsage` / `oidcWebLoginUrl` → `account:openUsageExternal`、`account:openAdminExternal` |
| 云犀「我的用量」页（UAT 老网关） | `${origin}${MW_GATEWAY_PATH_PREFIX}/bbsweb/#/agentCenter/myUsage?platform=mobilework` | 同上 |
| 用量余额查询（积分） | `${origin}${MW_GATEWAY_PATH_PREFIX}/tokensmgr/api/tokensCheck/getRemainTokenPoint` | `account:fetchRemainTokenPoint` IPC |
| 单轮积分消耗查询 | `${origin}${MW_GATEWAY_PATH_PREFIX}/tokensmgr/api/tokensCheck/getPointUsed`（请求头 `x-msg-id`） | `account:fetchPointUsed` IPC |
| 轮次结束确认（失败返还积分） | `${origin}${MW_GATEWAY_PATH_PREFIX}/tokensmgr/api/tokensCheck/checkMessage`（请求头 `x-msg-id`、`x-msg-status`） | `account:checkMessage` IPC |
| 知识百科技能云端配置同步 | `${origin}/ota/management/api/v1/api/mobilework/client-config/v1/resolve` | `knowledge-cloud-sync.mjs`（mobilework-knowledge 运行时云同步轮询） |
| 意见反馈工单页 | `${origin}/pjcustomer/pjcust/order/billoflading.html` | `feedback:open` IPC（kf token 由 `/gm/user/kf/info` 签发） |
| 启动网络门禁探测 | `OIDC_BASE_URL` 优先，回落 `CMCC_BASE` | `network-check.checkOfficeNetwork` |

网关 API 前缀由 env `MW_GATEWAY_PATH_PREFIX` 唯一定义（UAT `/mw2yunxi`，PROD 新网关 `/mw2yunxi/api`）；`endpoints.mjs` 的 `gatewayPathPrefix()` / `gatewayApiBase()` 是唯一派生点。**代码里不允许再出现写死的内网 IP。** 派生不出来时 `endpoints.mjs` 一律返回 `null`，调用方必须明确降级（内置模型列表为空 / 资产请求报「资产平台地址未配置」/ 外链提示未配置），**绝不回落到某个具体地址** —— 回落会让「配置缺失」表现成「能用，但连的是另一个环境」，测试包静默连生产是最难发现的一类故障。

Web 前端（门户）挂载路径与 API 前缀不同，由 `yunxiWebAppPath()` 唯一派生：API 前缀以 `/api` 结尾（PROD 新网关）时去掉该段并挂 `portalfront`（`/mw2yunxi/portalfront/`），否则（UAT 老网关）保持 `bbsweb`（`/mw2yunxi/bbsweb/`）。「我的用量」「管理控制台」两条跳转都走它，所以 UAT 行为与改造前一致，不额外引入配置项。

渲染进程读不到 env 文件，需要拼内网地址时走 **`runtimeEndpoints` IPC**（`getRuntimeEndpoints()` in `apps/app/src/app/lib/desktop.ts`，一次拿到 portal / llmGateway / assetsAdmin / yunxiMyUsage）或 `portalBaseUrl`；web 模式没有主进程，只能靠构建期注入的 `VITE_MOBILEWORK_PORTAL_BASE` / `VITE_MOBILEWORK_GATEWAY_BASE`，未注入就没有内置模型、外链给出明确提示。`apps/app` 的 dev proxy（`vite.config.ts`）也读同一份 desktop env 文件，所以缺省或 `MOBILEWORK_ENV=uat` 时代理走 uat，`MOBILEWORK_ENV=prod` 时切生产。

`CMCC_BASE` 的旧名是 `CMCC_OPENAPI_BASE`（2026-08 改名，无兼容别名）：改名涉及 `oidc.mjs`、两份 env 文件与相关文档，历史 PR/plan 文档里的旧名保持原样、不回改。

**连接器内核（内嵌 openwork-server）的云犀环境跟随同一派生点**：`runtime.mjs` 的 `resolveYunxiServerEnv()` 在 `startOpenworkServer` 启动时把 `YUNXI_BASE_URL`（= `gatewayOrigin()`，即 CMCC_BASE 的 origin；显式 `YUNXI_BASE_URL` 优先）与 `YUNXI_API_PREFIX` 注入 `serverEnv`，与登录（`OIDC_BASE_URL`，同网关 origin + rbacmgr 前缀）同一事实来源——`MOBILEWORK_ENV=uat|prod` 切环境时登录与连接器/单点 ticket 链路自动同步切换，不会出现「登录连生产、换 ticket 打 UAT」。不要在 env 文件里硬编 `YUNXI_BASE_URL`（已注释说明，仅显式覆盖用）。

### 打包版本标记（`package:electron`）

`pnpm --filter @mobilework/desktop package:electron` 执行 `scripts/package-electron.mjs` —— 本地可能先运行 `scripts/release/build-stamp.mjs`（CI 设置 `MOBILEWORK_SKIP_BUILD_STAMP=1`，复用版本标记任务的 `build-info.json`，使 prod/uat 共享同一个 productVersion）。它会**交互确认是否升级版本**（本地；CI 传 `--version-mode=keep|fix|major|minor`），自动提交版本号（`chore(mobilework): release MW-V…`，仅本地），创建**唯一的本地 git tag** `release/{productVersion}-{YYYYMMDDHHmmss}-{shortSha}`（不推送），并把 `resources/build-info.json`（gitignored）写入产物。构建标识（`{productVersion}+{shortSha}`）通过 `appBuildInfo` 桥显示在**设置 → 软件配置 → 版本信息**。产品版本由 `constants.json` 持有；不要手改 3 个同步发布的 `package.json`（app / desktop / server）semver 字段 —— 用 `apps/app` 的 `pnpm bump:*`。CI 的 `build_env=both` 在一次工作流内用同一个版本标记构建 prod+uat。

### 打包期混淆（`MOBILEWORK_OBFUSCATE`）

`package:electron` / `build:electron` 支持构建期混淆，开关只有 `MOBILEWORK_OBFUSCATE=off|on` 两档（缺省 `on`）：
- `off`：显式关闭，完全回退到基线。server 打包副本与主进程保持明文，不生成 `.electron-dist`/stamp，也不做压缩或混淆；`electron-builder.yml` 的 L0 规则仍排除测试文件与 sourcemap。
- `on`：默认档位，全部开启。一次跑完 L1 压缩（去注释/空白、缩短局部名）与 L2 字符串数组/标识符重命名；`mobilecoder-plugins` 与 `service/prompt-enhancement-entry.js` 不做 L2，渲染层不参与混淆（部分覆盖）。L2 出问题时只能回退到 `off`，没有“只做 L1”的中间档。

`l1` / `l2` 不再接受，传旧值会直接失败。直调 `electron-builder` 的旧工作流（`build-electron-desktop.yml`、`release-macos-aarch64.yml`、`alpha-macos-aarch64.yml`）未接入 staging，已显式设置 `MOBILEWORK_OBFUSCATE=off`；新增直调路径必须同样处理或改用 `electron-builder-run.mjs`。约束：混淆打包只支持 `package:electron`（`electron-build.mjs` → `electron-builder-run.mjs`）；`electron-before-pack.cjs` 会在 `on` 且未走 runner 时直接失败。`apps/server/dist` 保持明文，供 dev/bun test 使用；只有 `apps/desktop/server` 与 `.electron-dist` staging 被处理。`pnpm --filter @mobilework/desktop test:obfuscation` 覆盖开关、L1/L2 与 fail-closed，`package:electron` 预检会自动执行；`javascript-obfuscator` 固定 `5.9.0`，升级需重跑该测试并做一次 `on` 打包启动。

### 桌面文件日志

Electron 主进程把诊断镜像到 `<userData>/logs/`（见 `electron/file-log.mjs`）：`main.log`、`renderer.log`、`services.log`、`updater.log`。打包态路径：`~/.mobilework/electron/logs/`（macOS）/ `C:\Users\<user>\.mobilework\electron\logs\`（Windows）；开发态用 `~/.mobilework/electron-dev/logs/`。总量（含 Crashpad 转储）上限 30MB，单文件到 8MB 轮换为 `.old.log`，另有定时清理 —— 写入失败必须静默，绝不允许向被观测的代码链路抛错。「设置 → 调试」有「打开日志目录」按钮可打开该目录。**引擎审计历史目录（`<日志目录>/engine/<环境>/<组件>/sdk/audit/`，设置页「沙箱审计日志」的数据源）不参与这次回收**：它是只写不改的业务记录，时间戳永远比诊断日志旧，按 mtime 回收会最先被删掉（2026-10-21 实测：本机日志总量顶到预算后审批记录被清空，审计页变空列表），改由引擎自己按 30 天保留；目录内其余文件照旧按预算收口。

托管引擎（mobile-coder）登录后使用当前账号的 `MOBILE_CODER_LOG_ROOT`（`<账号根>/engine-logs`），未登录时回落共享 `<日志目录>/engine`。共享根的唯一推导入口为 `mobilework/engine-otel-log.mjs#managedEngineLogDir()`。调试页从当前根递归读取 `mobile-coder.log.v1` 结构化遥测日志，跳过业务审计、诊断快照及链接，不再读取旧 `xdg/data/opencode/log`。意见箱通过 `feedback-report.mjs#buildFeedbackEngineLogDirs` 收集两种布局：账号根递归收集；共享根在登录后只收顶层文件（保留 `maf-engine.log` 等），未登录时递归。禁止把其他账号的日志混入报告。

MAF 送检日志与引擎自身日志同在 `<日志目录>/engine/`（`MAF_LOG_DIR` = `<日志目录>/engine`，`runtime.mjs` 经 `managedEngineLogDir()` 注入；登录态的引擎日志根 `MOBILE_CODER_LOG_ROOT` 由账号作用域 env 提供、指向 `<账号根>/engine-logs`，`vendor/mobile-coder-runtime/compat-config.mjs` 只在它缺席时才把 `MAF_LOG_DIR` 设成 `MOBILE_CODER_LOG_ROOT`——所以 `maf-engine.log` 仍写在共享树，不随账号分根），走独立的缓冲批量写通道（`electron/mobilework/maf-log.mjs`，**不是** file-log 的同步 appendFileSync——`maf:moderate` 承载的送检流量逐条同步写会堵主进程事件循环）：主进程桥写 `maf.log`，引擎进程里的 maf-shield 插件写 `maf-engine.log`；standalone server 未注入 `MAF_LOG_DIR` 时插件回落 `MAF_IDENTITY_DIR/logs`。两个文件同样 8MB 轮转并被 janitor 的目录预算收口。

同一个目录里还有**「关闭校验」会话的跨进程事实源** `maf-session-degrade.ndjson`（`electron/mobilework/maf-session-degrade.mjs`，插件侧镜像 `packages/maf-shield/src/session-degrade-journal.ts`——**格式与生命周期改一处必须改两处**）：MAF 重试预算耗尽后两个送检点都维持 fail-close，由渲染层弹出「MAF 不可用」连接暂停流程；用户在暂停流程里点「关闭校验」（确认担责）后，渲染层经 `maf:degrade-session` 追加 `{"s":sessionID,"at":ms}`，引擎插件与渲染层输出门控都据此跳过该会话后续所有送检（其他会话不受影响）。**该文件由主进程持有：应用启动时清空**（= 客户端重启即该会话恢复校验，是文件生命周期的结构性保证，不比较时钟），并把绝对路径经 `runtime.mjs` 的 `MAF_DEGRADE_JOURNAL` 注入引擎——插件只读不清。运行期内条目一直有效（不自动恢复校验，是否重新校验由用户重开应用决定）；引擎单独 reload 不丢状态。主进程按 1s 轮询（仅 size 变化时读盘，定时器 unref），集合增长时经 `mobilework:maf:session-degraded` 广播给渲染层；渲染层经 `maf:degraded-sessions` 做订阅时对齐，`preload.mjs` 的 `onMafSessionDegraded` 是订阅出口。`maf:moderate` 入口另有兜底：请求 `Extensions.session_id` 已在集合里就直接失败返回，不依赖推送时序（也不产生 MAF 流量）。文件被 janitor 清理只会让状态回到未关闭校验，该会话恢复送检。

### Electron / Chromium 易错点

- 禁止把 `window` 原生方法（`setTimeout`、`clearTimeout`、`requestAnimationFrame`、`addEventListener` 等）作为裸函数引用传递 —— Blink 要求接收者为 `window`，否则抛出 `TypeError: Illegal invocation`。依赖注入时在注入点包装，例如 `setTimeout: (fn, ms) => setTimeout(fn, ms)`。（见 PR #516：裸引用 `setTimeout` 导致首次发送白屏。）
- 渲染端没有全局 ErrorBoundary：React effect 中同步抛出的异常会卸载整棵树（白屏），而异步链路里的同类异常只留下一条 `Uncaught (in promise)` 日志。所有控制台红色错误 —— 包括 Promise 错误 —— 都必须当作真实缺陷处理，而不是噪声。
- 注入的测试替身（假时钟、假定时器）永远不会调用真实的平台全局方法，因此抓不到上面这类接收者/上下文陷阱。要在注入点包装平台 API，而不是指望调用方每次都能正确传入。

流程录制专家保留包内 runtime 与浏览器 Skill 的绑定和权限；录制前只加载 cmjt-record-replay-runtime，生成确认后加载 mobilework-skill-creator，回放确认后按需加载 cmit-browser / 全局 cmjt-desktop-auto（外部技能沿用 ask，缺失或禁用则阻塞）。仅该专家的 recording_start / recording_stop / recording_status 配置为 allow，保留插件 context.ask 与 Host 身份、证明、会话及占用检查；不修改用户全局权限或其他专家策略。

Recorder 结束续接由 RecordingService 事务登记的 stop_message_id 与 finish receipt 决定；Host 发出对话 stop 前必须登记，失败不得发送停止。对话归属的 callback 正常鉴权收件，但投递 cancelled/recording_stop_current_turn，不调用 prompt_async、不伪造 accepted/completed；面板回调先到保留唯一通知。重复、迟到和重启不得反转归属，精确 owner 释放仅限确认停止失败且未收回调。停止工具 continuation 只指导当前回复或通知回复接续，参数仍为 {}。

流程录制专家 cmjt-record-replay 不随安装包预置；保留 apps/desktop/experts 下可导入源码与既有“我的专家”。preset 目录、manifest、P0 allowlist 和场景分类同步排除；不删除 Recorder 或全局 cmjt-desktop-auto。专家不携带旧 cmit-desktop-auto，也不复制全局桌面技能；按其自身 CLI 与依赖说明回放。

### 公众版系统身份

`electron/app-identity.cjs` 分别定义系统安装名称（正式版 MobileWork、UAT 为 MobileWork_UAT）和应用内品牌（MobileWork），并统一定义协议、目录和本机端口；渲染层由 Vite 注入应用内品牌后通过 `brand.ts` 消费。主窗口、关于面板和应用菜单使用应用内品牌，系统托盘提示、快捷方式与开机登录项使用安装名称。正式、测试、开发渠道分别隔离，公众版不再承诺与内网版同机使用。资源清单仍在 `electron-builder.yml`；直接打包必须使用 `electron-builder.config.cjs`，标准 runner 也从身份源生成覆盖，Linux 安装钩子由 `electron-build.mjs` 物化。OIDC 的默认回调随渠道派生，认证平台需登记对应地址，详细核对见 `docs/designs/public-edition-coexistence.md`。
