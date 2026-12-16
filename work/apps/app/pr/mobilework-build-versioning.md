# MobileWork 版本信息展示与打包打 tag 约束

## 背景 / 目标

用户与测试人员反馈问题时，需要能**精确定位到具体某一次打包的安装包，以及它对应的代码**。为此本次落地两条硬要求：

1. **设置里展示版本信息** —— 在「设置 → 软件配置 → 版本信息」展示每次打包生成的构建标识（Build ID），并支持一键复制，方便随反馈一起提交。
2. **打包时创建对应 git tag** —— 每次打包在本地创建一个唯一 tag 指向当前代码，便于问题排查时定位到确切 commit。

## 版本模型（两段，务必分清）

Build ID 形如 **`v0.15.4+6700c30a`**，由两段组成：

| 段 | 含义 | 何时变 |
|---|---|---|
| `v0.15.4` | **语义版本**。由 3 个 package.json 同步维护（app / desktop / server），`app.getVersion()` 取自 `apps/desktop/package.json`。 | **只在想标记正式版本节点时手动升**，用 `pnpm bump:patch\|minor\|major\|set`，**不要手改 package.json**（会漏、会被 `verify-tag.mjs` 判不一致）。 |
| `+6700c30a`（+构建时间） | **git 短 SHA + 构建时间**。 | **每次打包自动变、零手动操作**。 |

> 「每次打包唯一可区分」由自动的 SHA/时间负责，**不依赖手动升版本**。即使 `v0.15.4` 连续多次打包不变，各包的 Build ID 与 tag 也各不相同。

## 打包流程（`package:electron`）

`apps/desktop` 的 `package:electron` / `package:electron:dir` 依次执行：

```
build:stamp  →  electron-build.mjs --keep-build-info  →  electron-builder
```

### 1. `scripts/release/build-stamp.mjs`（本地 + CI 共享）

- **版本号确认（硬要求）**：
  - **本地**（TTY、未传 `--version-mode`、非 CI）：交互式**强制询问是否修改版本号** —— 不修改 / patch / minor / major。
  - **CI / 非交互**：用 `--version-mode=keep|patch|minor|major`（默认 `keep`），不弹交互。
- **选择升级 → 自动 commit**：调 `pnpm bump:<mode>` 改好 3 个 package.json，并**自动提交** `chore(mobilework): release vX.Y.Z`。保证 tag 精确指向包含新版本号的 commit。**只本地提交，不 push。**
- **创建唯一 tag**：`release/v{version}-{YYYYMMDDHHmmss}-{shortSha}`，指向当前 HEAD。**只本地创建、不推送**（何时 `git push origin <tag>` 由人工决定）。`--no-tag` 可跳过。
- **写 `apps/desktop/resources/build-info.json`**（gitignore，不入库）：
  ```json
  { "version", "gitSha", "gitShaFull", "buildEpoch", "buildId", "tagName", "dirty", "os", "arch", "source" }
  ```
- **dirty 处理**：工作区有未纳入本次 commit 的改动时，tag 仍指向 HEAD，但 `build-info.json` 记 `dirty: true` 以供排查（tag/dirty 只落 build-info，不在版本信息卡片展示）。

常用命令：

```bash
# 本地打包（交互确认版本 + 自动打 tag）
pnpm --filter @openwork/desktop package:electron

# CI 打包（不改版本，非交互）
node scripts/release/build-stamp.mjs --version-mode=keep
# 演练（不落盘 / 不提交 / 不打 tag）
node scripts/release/build-stamp.mjs --dry-run --version-mode=keep
```

### 2. `build-info.json` 的写入与兜底

- `package:electron` 里 build-stamp **先**写出带 tag 的正式 `build-info.json`；随后 `electron-build.mjs --keep-build-info` **保留**它不覆盖。
- 直接跑 `build:electron`（dev / 仅构建渲染层，无 build-stamp）时，`electron-build.mjs` 会**每次写一份新鲜的兜底** `build-info.json`（`source: "electron-build"`、`tagName: null`），保证 electron-builder 的 `extraResources` 条目永不悬空、也不会用到过期数据。
- `electron-builder.yml` 通过 `extraResources` 把 `resources/build-info.json` 打进 `Resources/build-info.json`。

## 运行时读取（`appBuildInfo` 桥接）

`apps/desktop/electron/main.mjs` 的 `appBuildInfo` 优先读打包进来的 `build-info.json`（打包态从 `process.resourcesPath`，dev 从 `apps/desktop/resources/`），env 变量 `MOBILEWORK_GIT_SHA` / `MOBILEWORK_BUILD_EPOCH` 作 dev 回退。返回类型见 `apps/app/src/app/lib/desktop-types.ts` 的 `AppBuildInfo`（新增 `buildId` / `tagName` / `dirty`）。

## UI（设置 → 软件配置 → 版本信息）

`apps/app/src/react-app/domains/settings/mobilework/pages/software.tsx` 的 `VersionInfoCard`：

- 展示 客户端版本、构建版本（Build ID，已含 git 短 SHA）、构建时间（精确到秒）。git 标签与 dirty 只落 `build-info.json`、不在卡片展示。
- **一键复制**完整版本串：`MobileWork v0.15.4+6700c30a · 构建时间 2026-07-06 14:32:05 · darwin/arm64`。
- 非桌面 / 无 build-info 时优雅降级，提示「在桌面客户端中查看具体构建版本」。
- 样式走 `--mw-*` token，复用 `MwButton`。

## 改动清单

| 文件 | 改动 |
|---|---|
| `scripts/release/build-stamp.mjs` | **新增**：版本确认 / bump+commit / 打 tag / 写 build-info.json |
| `apps/desktop/scripts/electron-build.mjs` | 兜底写 build-info.json；`--keep-build-info` 保留 build-stamp 产物 |
| `apps/desktop/package.json` | `build:stamp` 脚本；`package:electron(:dir)` 前置 stamp |
| `apps/desktop/electron-builder.yml` | `extraResources` 增加 `build-info.json` |
| `apps/desktop/electron/main.mjs` | `appBuildInfo` 优先读 build-info.json |
| `apps/app/src/app/lib/desktop-types.ts` | `AppBuildInfo` 增加 `buildId` / `tagName` / `dirty` |
| `apps/app/src/react-app/domains/settings/mobilework/pages/software.tsx` | 新增 `VersionInfoCard` |
| `.gitignore` | 忽略 `apps/desktop/resources/build-info.json` |

## 未来可选项（本次未做）

- tag 自动 `git push origin <tag>`（当前决定为只本地创建、人工推送）。
- CI 打包 workflow 里接 `build-stamp --version-mode=keep`（脚本已支持，workflow 待建）。
- 版本信息卡片附带 opencode 引擎版本（当前引擎版本在「运行时诊断」弹窗中查看）。
