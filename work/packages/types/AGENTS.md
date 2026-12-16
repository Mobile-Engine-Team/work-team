# packages/types — `@openwork/types`

共享 TypeScript/Zod 类型，覆盖桌面策略、桌面应用限制和推理。遵循根目录 `AGENTS.md`。

- 导出直接指向**源码**（`./src/...`）；`tsup` 构建为可选步骤，唯一依赖为 Zod v4。
- 子路径导出：完整清单见 `package.json` 的 `exports`（全部指向源码），如 `./search-contract`、`./session-permission`（渲染层会话权限规则集 SSOT）。
- `./product-version` 是产品版本号命名与排序的 SSOT（构建脚本与桌面更新链路共用）：产品版本 `MW-Vx.y.z`（首次 `MW-V1.0.1`；解析兼容 `MW-V1.0.1` / `V1.0.1` / `1.0.1`），按 major/minor/patch 数值比较；旧 `JZA-MW-*` 版本线与 `-MMDDfix` 修复后缀已删除。OTA 因云端不返回 versionCode，只按该规则判断目标版本是否严格新于当前版本。修改命名或排序规则时同步 `scripts/lib/mobilework-version.mjs` 与更新链路测试。
- `./telemetry-privacy` 仅限 Node：主进程与引擎共用的遥测隐私策略、账号快照读取和处理器装配契约。它只清洗上报副本，手机号使用前三后四的非唯一检索值；不得用于改写业务请求或作为登录身份权威。
- **注意：** `desktop-app-restrictions` 通过子路径导出，但刻意不从根 `src/index.ts` 再导出；在假设某类型可直接从 `@openwork/types` 根入口导入前，先检查 index。

```bash
pnpm build    # tsup 输出 ESM 和类型声明，`zod` 保持外部依赖
```
