# 应用图标资源说明（替换前必读）

本目录存放 MobileWork 桌面端各平台的应用 / 安装包图标，以及网页版的浏览器图标。
图标是**提交进仓库的静态产物**，常规构建不会重新生成——替换时踩坑点较多，务必先读完本文再动手。

## 一、文件清单与用途

| 文件 | 平台 / 用途 | 谁在引用 |
|------|------------|---------|
| `icon-source.png` | **设计源图**（方形；程序会裁掉四周透明外边与投影，只取中间圆角卡片）。当前为 332×332，1024 档是放大生成，Finder/启动台大图标会偏软；拿到 ≥1024 或矢量母版时替换重跑 | `scripts/build-app-icons.mjs` 的输入 |
| `icon.icns` | **macOS** 应用包图标（Finder / 启动台 / 打包后的 Dock） | `electron-builder.yml` `mac.icon` |
| `icon.png` | **Linux** 应用图标 + **Windows/Linux 运行时窗口图标（标题栏左上角）** + **系统托盘图标**（缩到 18×18） | `electron-builder.yml` `linux.icon`；`electron/main.mjs`（`BrowserWindow({ icon })`、`ensureTray()`） |
| `icon.ico` | **Windows** 安装包 / exe / 任务栏图标 | `electron-builder.yml` `win.icon` |
| `dev/icon.png` | **dev 模式** macOS 运行时 Dock 覆盖图（mac 网格版式 + 橙色 `DEV` 角标） | `electron/main.mjs`（dev 分支 `app.dock.setIcon`） |
| `dev/icon-dev.icns` | dev 图标的 icns 产物（打包场景备用；运行时**不用**，见踩坑点 3） | — |
| `dev/128x128.png`、`dev/128x128@2x.png`、`dev/32x32.png` | **dev 模式**运行时窗口图标候选 | `electron/main.mjs`（dev 分支） |
| `uat/icon.icns`、`uat/icon.png`、`uat/icon.ico` | **uat 包**的三件套（版式同顶层正式版 + 紫色 `#722ED1`「UAT」角标） | `scripts/electron-build.mjs`（按 `MOBILEWORK_ENV` 物化到 `app/`）；`electron/main.mjs`（按 `build-info.json` 的 `buildEnv` 选窗口 / 托盘图标） |
| `app/icon.icns`、`app/icon.png`、`app/icon.ico` | **构建期生成、不入库**（`.gitignore`）：当前环境那一套的副本，`electron-builder` 唯一认的应用包图标路径 | `electron-builder.yml` 的 `mac.icon` / `linux.icon` / `win.icon`；由 `scripts/electron-build.mjs` 写入 |
| `apps/app/public/mobilework-logo.png`（256）、`favicon-32x32.png`、`favicon-16x16.png`、`apple-touch-icon.png`（180） | **网页 / 浏览器**图标：标签页、收藏、桌面快捷方式、iOS 主屏 | `apps/app/index.html` |
| `../presets/skills/mobilework-skill-creator/assets/mobilework-product-icon.png` | **技能创建器**生成的报告页头产品 mark（与正式版 `icon.png` 同源的副本） | `mobilework-skill-creator/scripts/reporting.py`（内嵌进报告 HTML）；该技能 `SOURCE-MANIFEST.json` / `provenance.json` / 报告脚本 / 测试各锁了一份 sha256 |

> `icon-design.png` 等是设计小图/占位，不参与打包，勿混淆。

> ⚠️ **`dev/icon.png` 与 `uat/icon.png` 同名不同规格，别照抄**：
> `dev/` 那套是给 **dev 运行时 Dock 覆盖**用的，走 **mac 网格内缩**（1024 画布里内容只占 824）；
> `uat/` 那套对标的是顶层 `icon.png`，走 **全出血**（铺满画布）。
> 判据是「它替代的是哪个文件」，不是「它在哪个子目录」。
> 把 `uat/icon.png` 喂给 `app.dock.setIcon` 会踩踩坑点 3 的「灰边方块」——
> 也没这个必要：**打包后的 mac Dock 图标由 app bundle 的 `.icns` 提供**，
> uat 的 `.icns` 已经被 electron-builder 换掉了，运行时不需要任何 mac Dock 覆盖。

### 环境角标是怎么自动生效的

`uat/` 里的文件名与顶层正式版**一一对应**，切换发生在两处，都以 `MOBILEWORK_ENV`（`prod|uat`，
缺省 `uat`）为准：

- **应用包图标**（mac app bundle / Windows exe+安装包 / Linux 桌面项）：`scripts/electron-build.mjs`
  把选中环境的三件套**拷贝到固定路径 `resources/icons/app/`**（prod ← 顶层正式版，
  uat ← `icons/uat/`），`electron-builder.yml` 的 `mac|win|linux.icon` 只写这个固定路径。
  与 `.env.demo.local` 完全同一套路数：配置里的路径不变，环境差异只体现在构建期挑哪份
  源文件。源图缺文件会**直接失败**，不会静默回落到正式版图标。

  > 🚨 **不要改成 `--config.<platform>.icon` 命令行覆盖。** 最早的实现就是那样，结果
  > uat 包发出去带的是正式版图标 —— 实测（2026-08，electron-builder 25.1.8）这些点号
  > 参数在 CI 上会被**静默忽略**。同机制的 `--config.version` / `--config.buildVersion`
  > 也从未生效（安装包名和 Info.plist 一直是 package.json 的版本号，不是 `JZA-MW-*`）。
  > 本地直接跑则会因 `version` 不是合法配置属性而 schema 硬报错。物化成文件后不经过
  > electron-builder 的配置合并，无从静默失败。
- **运行时窗口图标 + 系统托盘图标**：`scripts/electron-build.mjs` 把 `buildEnv` 回填进
  `resources/build-info.json`，`main.mjs` 的 `resolveAppIconPath()` 据此优先取
  `<resources>/icons/uat/icon.png`。该图同时喂给 `BrowserWindow({ icon })` 和
  `ensureTray()`（缩到 18×18），所以标题栏和托盘会一起变成角标版 —— 不会出现
  「任务栏带角标、标题栏不带」的割裂。

GitHub Actions 的 **Build desktop release** 已经把 `build_env` 输入透传成 `MOBILEWORK_ENV`，
所以选 `uat` 打出来的包自带 UAT 角标，无需额外开关。缺省环境就是 uat，因此**本地不设
`MOBILEWORK_ENV` 直接打包也会带角标** —— 与它实际内嵌的那份 `.env` 一致，不是 bug。

新增环境（例如 sit）时：在 `desktop-env-file.cjs` 的 `SUPPORTED_ENVS` 加上它，在
`scripts/build-app-icons.mjs` 的 `ENV_BADGES` 里加一条（label + 颜色），并参照 `uat/` 的
输出段落补一组 `<env>/` 产物，跑一次脚本；`electron-build.mjs` 与 `main.mjs` 的按环境
切换逻辑无需改动。

## 二、两套圆角规范（不能混用）

不同平台的图标外形规范不同，**同一张全出血方图不能塞给所有平台**：

- **macOS（`.icns` / dev icns）** —— 走苹果图标网格：
  - 1024 画布，内容缩到 **824×824 居中**（四周各留 **100px** 透明边距）；
  - 圆角半径 **185**（≈苹果连续圆角）；
  - 生成完整 iconset（16→1024 各档 + `@2x`）后用 `iconutil` 打包。
  - ⚠️ 若把**全出血直角方图**直接塞进 `.icns`，Dock/启动台里会显出「灰边方块」，
    与旁边的圆角图标格格不入——这正是本次修复前的问题。

- **Windows（`.ico`）/ Linux（`icon.png`）** —— 走全出血小圆角：
  - 铺满画布，圆角**半径比 0.2**；
  - ⚠️ 不要给 Win/Linux 用 macOS 那种大内缩，否则任务栏里图标会显得很小。

- **带环境角标的图标（`dev/`、`uat/`）** —— **底图规范与它替代的那个文件完全相同**
  （`uat/icon.icns` 走 mac 网格内缩，`uat/icon.png`、`uat/icon.ico` 走全出血 0.2 圆角），
  只是右上角多一块丝带角标：
  - 丝带是内容方块右上角的等腰直角三角形，直角边 ≈ **0.385 × 内容边长**，并被内容方块的
    圆角矩形裁切；文字沿 45° 旋转、居中在角平分线上。几何常量见 `scripts/build-app-icons.mjs`。
  - 颜色刻意互不相同：dev = 橙 `#FA541C`，uat = 紫 `#722ED1`。
  - 代码刻意让各环境与正式版**视觉可区分**（见 `main.mjs` 注释），替换时请保留角标或等价区分手段。

## 三、九个必看踩坑点

1. **`icon.png` 一图三用**：Linux 图标 + Windows/Linux 标题栏窗口图标 + 系统托盘图标
   （`ensureTray()` 缩到 18×18）。改它会**同时影响三处**；`uat/icon.png` 在 uat 包里承担
   同样的三个角色。`.ico` 现在由生成器**直接从设计源图逐尺寸渲染**，不再经过 `icon.png`，
   所以不要手工拿 `icon.png` 再转 ico（会二次套圆角）。另外托盘只有 18×18，带「MobileWork」
   字标的新图标在托盘里必然偏糊，属已知观感取舍；要更清晰需另做简化 mark（当前无此资产）。

2. **macOS 有两套观感，别搞反**：`.icns` = 内缩大圆角；`icon.png`/`.ico` = 全出血小圆角。

3. **macOS 运行时 Dock 只能喂 PNG**：`nativeImage.createFromPath` **不支持 `.icns`**
   （Electron 仅支持 PNG/JPEG，实测 `.icns` 返回空图，`setIcon` 静默不生效，Dock 退回
   Electron 默认图标）。因此 dev 模式的 Dock 覆盖用 **`dev/icon.png`**（与 `dev/icon-dev.icns`
   同版式：mac 网格内缩 + DEV 角标）；打包后的 Dock 由 app bundle 的 `.icns` 提供，
   `main.mjs` **不做** prod 覆盖。—— 换 mac 图标只需保证 `.icns` 与 `dev/icon.png` 同源；
   **不要**给 `app.dock.setIcon` 传 `.icns` 路径（无效），也**不要**把全出血的 `icon.png` 喂给 mac Dock。

4. **Windows 标题栏 ≠ 任务栏**：标题栏左上角图标来自 **`icon.png`**（`BrowserWindow` 的 `icon`），
   任务栏/exe 图标来自 **`icon.ico`**。两者圆角比例必须一致（都 0.2），否则会出现
   「标题栏方、任务栏圆」的不一致。

5. **`.icns` / `.ico` 无构建期再生成**：它们是提交进仓库的静态文件，`pnpm build` 不会重算。
   换图必须重跑 `build-app-icons.mjs` 并把产物提交。脚本是「一次性手动工具」，不在常规 build 流程里。

6. **别只换一个平台**：一次替换要覆盖 `icon.icns` + `icon.png` + `icon.ico` + 全部 `dev/*`
   + 全部 `uat/*` + 网页图标（`apps/app/public/` 四个文件），否则各平台/各入口会呈现新旧混杂。
   现在一条 `node scripts/build-app-icons.mjs` 会全部生成；`app/` 目录由打包脚本在构建期重新物化，不用手工改。

7. **打包后需重装验证**：标题栏/Dock 用的是安装包里的资源，改完要**重新打包 + 重装**才能看到效果，
   开着的旧版不会热更新图标。

8. **网页图标也是品牌资产，别漏换**：`apps/app/public/mobilework-logo.png`、两个 `favicon-*`、
   `apple-touch-icon.png` 是浏览器标签页 / 收藏 / iOS 主屏图标，历史包袱里曾长期是上游
   OpenWork 的「W」标。它们与桌面三件套同源，换图时由同一个脚本一起生成。

9. **技能创建器报告页里的产品 mark 是 `icon.png` 的副本，必须同步**：
   `presets/skills/mobilework-skill-creator/assets/mobilework-product-icon.png` 与正式版
   `icon.png` 同源，且被该技能的 `SOURCE-MANIFEST.json`、`provenance.json`、
   `scripts/reporting.py`、`tests/test_reporting.py` 四处用 sha256 锁住。换图标后要复制新
   `icon.png` 过去并同步这四处（含 bytes），再跑该技能测试。

## 四、替换步骤（推荐流程）

1. 准备一张**方形无圆角**的高清源图（≥1024，内容铺满；四周若带透明外边/投影，脚本会自动裁掉
   只取中间的圆角卡片）。放到 `resources/icons/icon-source.png`。
   > 当前仓库里的 `icon-source.png` 是 332×332 的设计导出图（1024 档为放大生成，大图标会偏软）；
   > 拿到更高分辨率/矢量母版时直接替换重跑即可。
2. 在 macOS 上运行一次生成器：
   `node apps/desktop/scripts/build-app-icons.mjs`
   —— 会同时产出正式版三件套、`dev/*`、`uat/*`、以及 `apps/app/public/` 下的网页图标。
   依赖：系统自带 `iconutil` + monorepo store 里的 `@napi-rs/canvas`（`pnpm install` 后即可用）。
3. 同步技能创建器的产品 mark：把新的 `icon.png` 复制到
   `presets/skills/mobilework-skill-creator/assets/mobilework-product-icon.png`，并按踩坑点 9
   更新该技能四处 sha 锁。
4. 自检：`node --test apps/desktop/scripts/app-icons.test.mjs`（校验尺寸、角标颜色、ICO/ICNS 分档齐全）。
   `package:electron` 预检也会自动跑这条（图标缺失/角标串色会直接拦打包）。
5. 重新打包 + 重装，逐平台核对 Dock / 任务栏 / 标题栏 / Finder / 启动台 / 浏览器标签页（prod 与 uat 各一遍）。
