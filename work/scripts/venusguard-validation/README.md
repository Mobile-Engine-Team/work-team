# VenusGuard Coder 插件源码适配与验证

## 权威输入与交付

当前交付版本为 `1.0.7-Mo-20261029-001`，与原引擎分支共用运行包。相对 `mw.c4` 仅统一版本字符串及对应源映射，源码补丁与审批行为不变。

厂商第三次交付的源码包、输入 SHA256、原版本与补丁版本统一登记在 `vendor-release.mjs`。
`coder-approval.patch` 保存 Coder 与根目录适配，`attachment-nonblock.patch` 保存厂商附件补丁；补丁顺序和附件原包哈希也登记在 `vendor-release.mjs`。`compile-coder-patch.mjs` 应用补丁、严格检查类型并编译受影响模块。
运行包仅保留白名单六项；`--source-review` 额外导出完整 `src` 和 `tsconfig.json`。
不要把旧版本评审包当作当前源码；源码评审包与本次运行包从同一个编译目录导出。

```powershell
node scripts/venusguard-validation/build.mjs --replace-resource --source-review
```

构建会校验厂商原包哈希，并独立回读运行 tgz，逐文件确认内容与编译结果一致。
运行资源及清单位于 `apps/desktop/resources/plugins`；评审包位于 `out/xuqiu/security`。
未改动模块和运行依赖保持厂商原样。出厂部署地址继续由宿主按当前环境校正。
本次不加入强制开启审批的变量，审批开关和规则动作仍由云端策略决定。

## 修改内容

- Coder 会话 Worker 经现有审计 relay 的认证端点发起等待式审批，主进程持有待审批状态和界面订阅。
- 取消、Worker 断线、主进程停止、身份变化都结束对应等待；决定不自动重发。
- 插件优先读取 `MOBILEWORK_HOST_ROOT`，握手、日志与清单派生路径和宿主一致。
- 显式渠道根下查找身份与设备 ID，不串读其他渠道；显式文件覆盖保持优先。
- 插件实例 ID 使用渠道根作为稳定基准，切换登录账号不改变；旧宿主保持原路径回退和哈希算法。
- 合入厂商 `attachment-nonblock.zip`：已读入消息的附件命中审批规则时告警放行、不弹窗；直接拦截规则及敏感词、注入正文扫描不放宽。模型发起的工具审批流程不变。

路径契约见 `docs/designs/venusguard-host-root-contract.md`。

## 验证入口

```powershell
node --test scripts/venusguard-validation/attachment.test.mjs scripts/venusguard-validation/host-root.test.mjs scripts/venusguard-validation/worker.test.mjs scripts/venusguard-validation/integration.test.mjs
node scripts/venusguard-validation/engine.mjs
node --test apps/desktop/scripts/venusguard-packaging.test.mjs apps/desktop/electron/mobilework/venusguard-install.test.mjs
```

引擎验证使用桌面的 `resolveEngineRuntime`，要求实际 Coder Worker，且断言继承显式渠道根。
五种场景覆盖允许、拒绝、60 秒超时、普通操作和直接拦截；使用隔离目录及无害测试工具。
结果保存到 `outputs/venusguard-validation/coder-engine-result.json`。
命令行验证不替代桌面实测：需要重启当前分支后验证开关、弹窗和真实策略下发。

## 已知未解决问题

`vendor-fault.test.mjs` 保留拒绝后审计异常放行的失败断言。按用户此前决定延期，
本次路径和跨进程适配不修改该逻辑，不能据此宣称全部安全验收通过。
Windows 保留端口可能使固定 Dashboard 端口启动失败；本次核对当前新渠道根对应端口可绑定，
不把它推广为所有设备均无冲突，也不增加自动回退端口机制。
