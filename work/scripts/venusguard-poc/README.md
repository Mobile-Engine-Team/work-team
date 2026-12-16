# 插件注册链路 PoC(VenusGuard 集成前置验证)

**分支**:`feat/JZA-MW-2026.01.05-plugin-register-poc`(基于 `origin/develop` @ `7736ee8b8`)
**日期**:2026-08-21
**目的**:实证「VenusGuard 安全插件以 opencode 原生 `plugin[]` 形式(配置文件声明本地目录绝对路径)集成进 MobileWork」这条注册链路在 pinned 引擎(v1.16.2 sidecar)上真实可用。

## 插件形态

`plugin/` 刻意模拟 VenusGuard 交付物:`package.json`(`main → dist/index.js`)+ 预构建 `dist/`,无构建步骤、无原生依赖。导出为 v1.16.2 要求的 **V1 格式**(`{ id, server() }`,file 源强制 `id`,缺了直接被 loader 拒绝)。

证据不依赖日志:加载时写 `loaded.jsonl`,hook 触发写 `hooks.jsonl`,位置在引擎进程 `os.homedir()` 下的 `~/.mobilework/plugin-register-poc-markers/`。

## 隔离冒烟(已完成,结论 ✅)

方法:临时 `MOBILE_CODER_CONFIG_DIR`(拷贝 dev 的插件 seed 免联网)+ `opencode.json` 注册 `venusguard-test` + `MOBILE_CODER_CONFIG_CONTENT`(MobileWork 内置插件的同一注入通道)注册对照插件,跑仓库内 `apps/desktop/resources/sidecars/opencode.exe serve`。

结果:

1. `GET /config` 的 `plugin` 数组**同时含两个来源**:`file:///C:/Users/.../venusguard-test`(配置文件源,已被引擎规范化为 file:// URL)与 CONTENT 源的对照插件——**跨来源累积不覆盖**(`mergePluginOrigins` 语义实证);
2. 两个插件的 `server()` 均真实执行(marker 落盘),加载链路端到端通;
3. Windows 盘符绝对路径(`C:/...`,正斜杠)被正确识别为 file 插件,未被当成 npm 包名;
4. 配置加载顺序日志确认 `config.json → opencode.json → opencode.jsonc` 逐个被读。

## dev 真机验证(待执行)

venusguard-test 已部署到 `~/.mobilework/venusguard-test/` 并注册进 dev 配置目录
`~/.mobilework/electron-dev/mobilework-dev-data/skills-activated/opencode.json`。

步骤:完全退出后重启 `pnpm dev` → 随便发起一次对话。

验证信号:

| 信号 | 位置 |
|---|---|
| 插件加载 marker | `~/.mobilework/electron-dev/mobilework-dev-data/home/.mobilework/plugin-register-poc-markers/loaded.jsonl`(dev 模式 HOME 被重定向,每个 workspace 实例一条) |
| hook 触发 marker | 同目录 `hooks.jsonl`(chat.message / tool.execute.before / after) |
| 与内置插件共存 | 引擎日志出现 `loading plugin { path: ... }` 且 MobileWork 功能(maf-shield 等)不受影响 |

## 清理

```bash
rm -rf ~/.mobilework/venusguard-test
rm ~/.mobilework/electron-dev/mobilework-dev-data/skills-activated/opencode.json   # 或删掉其中 plugin 条目
rm -rf ~/.mobilework/electron-dev/mobilework-dev-data/home/.mobilework/plugin-register-poc-markers
```

## 已知边界(集成 VenusGuard 时仍需确认)

- 文件源插件先于 inline CONTENT 插件执行(hook 顺序),与「MAF 合规先行」契约的取舍要明确;
- 插件 `server()` 每个 workspace 实例各调用一次,需幂等;
- `~` 开头的路径会被当 npm 包名联网安装,注册必须写展开的绝对路径。
