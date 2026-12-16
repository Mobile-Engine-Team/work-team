# 新引擎与沙箱交付输入

此目录的原包、宿主源码和锁文件须随分支一起提交。生成的 `apps/desktop/resources/mobile-coder*` 与 `sidecars` 不提交。

**生产与 UAT 共用新版 SDK。** 当前交付为 `mc-sdk-1109-v1`：桌面打包选 UAT 时，宿主注入 `MOBILE_WORKUAT_PUB_PROC=1`，连接 34262；生产注入 `MOBILE_WORK_PUB_PROC=1`，连接 34261。供方本批引擎已自带这两档，安装时只核对，不再改写 bootstrap。政企版标记会被清掉。不需要手动改端口或设置系统环境变量。Linux 与 Windows 公众版沙箱均为 2.5.4.0。

- `mobile-coder/`：六个 Coder SDK v2 原包，实际版本仍为 0.1.2；当前交付批次为 `mc-sdk-1109-v1`。本批只有 engine 与 sdk 字节变化，其余四包与上一批相同。锁文件 integrity 与 `SHA256SUMS.json` 同步更新。
- `mobile-coder-runtime/`：我方 Bun 启动入口、配置兼容、公众版端口核对、独立 pnpm 锁文件和回归脚本。`node_modules` 由安装生成。
- `mobile-coder-sandbox/win-mobileworkpublic-sandbox-2.5.4.0/sandbox/`、`mobile-coder-sandbox/win-mobileworkpublicuat-sandbox-2.5.4.0/sandbox/`：Windows x64 公众版生产、UAT 供方原始文件。
- `mobile-coder-sandbox/MobileWorkSandPub-2.5.4.0-*/`、`mobile-coder-sandbox/MobileWorkUatSandPub-2.5.4.0-*/`：Linux x64 / arm64 公众版生产、UAT 原包（`install.sh`、`tar.gz`、同名 `.md5`），另加我们自己的 `SHA256SUMS.json`。
- 各原包目录内的 `SHA256SUMS.json`：导入时的文件摘要，供核对原包；更新原包时同时更新摘要并执行打包测试。旧 SDK 归档及旧沙箱目录仅用于迁移对照，不再被当前构建引用；本轮自动审批拒绝删除，后续由维护者确认归档后清理。

构建只读取本仓库内的原包；不再寻找 Git 主仓库或“引擎迁移材料”。`MOBILEWORK_SANDBOX_SOURCE` 仅用于显式测试另一个供应目录，正常构建无需设置。

开发、构建、前端接手和剩余验收见 [部署手册](../docs/designs/mobile-coder-v2-deployment.md)。沙箱按 `MOBILEWORK_ENV` 选择完整原包，缺省 UAT，与桌面构建一致；原包与选中产品的 `config.json` 均不改写。文件随包不等于已验证系统保护。
