# 沙箱原包

本目录是构建输入，必须随功能分支提交。安装与验收见 [Linux 接入手册](../../docs/operation-runbooks/coder-linux-sandbox.md)和[总体部署记录](../../docs/designs/mobile-coder-v2-deployment.md)。

| 目录 | 环境与平台 | 当前版本 |
|---|---|---|
| `win-mobileworkpublic-sandbox-2.5.4.0/sandbox` | 公众版生产 Windows x64；供方用户态 x86、驱动 x64；端口 34261 | 2.5.4.0 |
| `win-mobileworkpublicuat-sandbox-2.5.4.0/sandbox` | 公众版 UAT Windows x64；供方用户态 x86、驱动 x64；端口 34262 | 2.5.4.0 |
| `MobileWorkSandPub-2.5.4.0-x86_64` | 公众版生产 Linux x64，ELF64 machine 62，端口 34261 | 2.5.4.0 |
| `MobileWorkSandPub-2.5.4.0-aarch64` | 公众版生产 Linux arm64，ELF64 machine 183，端口 34261 | 2.5.4.0 |
| `MobileWorkUatSandPub-2.5.4.0-x86_64` | 公众版 UAT Linux x64，ELF64 machine 62，端口 34262 | 2.5.4.0 |
| `MobileWorkUatSandPub-2.5.4.0-aarch64` | 公众版 UAT Linux arm64，ELF64 machine 183，端口 34262 | 2.5.4.0 |

2026-11-06 导入公众版 Windows `2.5.4.0`（`winsandbox-v2.7-2.5.4.0-联调包` 的 `win-mobileworkpublic-sandbox-2.5.4.0.zip` 与 `win-mobileworkpublicuat-sandbox-2.5.4.0.zip`）。文件清单仍为 21，用户态 x86、x64 驱动为 x64，生产 `Core.dll` / `InstallCore.dll` 带 34261，UAT 带 34262。`config.json` 字段与 2.5.3.0 相同，宿主不解析。同批政企版 `win-mobilework-sandbox-2.5.4.0.zip`、`win-mobileworkuat-sandbox-2.5.4.0.zip` 不入库。UAT 的 `install.bat` 写成了调用 `MobileWorkSandPubInstall.exe`；宿主安装入口使用 `MobileWorkUatSandPubInstall.exe`，不执行这份 bat。按既定策略删除 Windows 2.5.3.0 两目录。

2026-11-06 导入公众版 Linux `2.5.4.0`（`linuxsanbox-v2.7-2.5.4.0-联调包` 中四份 `MobileWorkSandPub` / `MobileWorkUatSandPub`，日期 20261103）。tar 仍为 13 成员，`config.json` 生产 34261 / UAT 34262，`product_version` 为 2.5.4.0，`plugin_id` 为 `mobilework-sandbox-pub` / `mobilework-sandbox-uat-pub`，preload 分别认 `MOBILE_WORK_PUB_PROC` / `MOBILE_WORKUAT_PUB_PROC`，ELF 62/183。同批政企版四包不入库。按既定策略删除 Linux 2.5.3.0 四目录。当时 Windows 联调目录还是空文件，Windows 包随后另行导入。

2026-10-30 导入公众版 Windows / Linux `2.5.3.0`。供方说明为规避荣新机器奇安信注入，并新增公众版。Windows 文件清单 21（新增 `Core.dll` 与 `InstallCore.dll`），产品名为 `MobileWorkSandPub` / `MobileWorkUatSandPub`，端口 34261 / 34262。Linux tar 仍为 13 成员，preload 分别认 `MOBILE_WORK_PUB_PROC` / `MOBILE_WORKUAT_PUB_PROC`。同批政企版与 Coder ZIP 不入库。按既定策略删除 2.5.2.0 六目录。

2026-10-29 导入 Windows 正式版与 UAT `2.5.2.0`。供方说明为修复特定环境沙箱进程启动失败。19 文件契约、产品名、UAT 驱动 `MobileWorkUatSandboxMF` 大小写、`install.bat`、端口与 PE 架构未变。`config.json`、`zlib.dll`、`MF.dll` 与双架构驱动相对 2.5.1.0 未变。两环境字节变化为各自的主程序、Monitor、安装器、`MSBoxSm2.dll`、`selfcheck.data`、`files.json` 与 `version.json`。安装器仍接受 `--source`、`--install-dir`、`--data-dir`、`--log-dir`、`--log-level`、`--silent`。同批 `win-mobilecoder-sandbox-2.5.2.0.zip` 属于 Coder 产品线，本产品不消费，只登记摘要。上一份 Work ZIP 摘要：生产 `cae4c18f7986f038dfbd0bf7155b27ceec9ebb57907ef329e0b54a8a1773e435`，UAT `76265344a9e240107f528ef04eaddf849ed4505583b02ca9bb494ada2648e364`。按既定策略删除 2.5.1.0 两目录。Windows 构建版本权威改为 2.5.2.0，Linux 仍为 2.5.2.0。

2026-10-29 导入 Linux 正式版与 UAT `2.5.2.0` 的 x86_64、aarch64 四包。供方包未附变更说明。四份 `install.sh` 与各自 2.5.1.0 原包逐字节一致，tar 仍为 13 成员、manifest 12 文件，生产 34259 / UAT 34260 与 ELF 62/183 未变。`config.json` 只改了 `product_version`，没有新增字段。相对 2.5.1.0 的内容变化限于主程序（x86_64、aarch64 体积未变，分别为 7714688、7243768）与 `config.json`；`-updater`、daemon、preload 与规则文件未变。主程序标识符集合相对 2.5.1.0 没有新增协议字段。同批两个 `MobileCoderSandbox` ZIP 端口 34258，本产品不消费，只登记摘要。按既定策略删除 2.5.1.0 四目录。构建版本权威改为 Linux 2.5.2.0，Windows 仍为 2.5.1.0。

2026-10-28 导入 Windows 正式版与 UAT `2.5.1.0`。供方说明为支持服务端验签，并为 `zlib.dll` 增加签名；安装器启动沙箱服务时增加三次尝试。19 文件契约、产品名、UAT 驱动 `MobileWorkUatSandboxMF` 大小写、`install.bat`、端口与 PE 架构未变。`MF.dll` 与双架构驱动相对 2.5.0.10 未变。两环境 `config.json` 新增 `policySync.ingest_hmac_key` 与 `ingest_hmac_key_hex`，其余策略字段未变；宿主不解析该配置。同批 `win-mobilecoder-sandbox-2.5.1.0.zip` 属于 Coder 产品线，本产品不消费，只登记摘要。上一份 Work ZIP 摘要：生产 `1fa9f10581e73295d6ae7df6716d47826a7315c8b1f73b0c8af3fbc51cb44f81`，UAT `c934fcf68e3dde0e0172d063db2f608cbf5b8b4362ba7aa1030a5ac2383535b5`。按既定策略删除 2.5.0.10 两目录。Windows 构建版本权威改为 2.5.1.0，Linux 仍为 2.5.1.0。

2026-10-28 导入 Linux 正式版与 UAT `2.5.1.0` 的 x86_64、aarch64 四包。供方说明为服务端通信增加请求签名。四份 `install.sh` 与各自 2.5.0.28 原包逐字节一致，tar 仍为 13 成员、manifest 12 文件，生产 34259 / UAT 34260 与 ELF 62/183 未变。`config.json` 只改了 `product_version`，没有新增供宿主填写的签名字段。相对 2.5.0.28 的内容变化限于主程序（x86_64 9532488→7714688、aarch64 9015384→7243768）、`-updater` 与 `config.json`。同批两个 `MobileCoderSandbox` ZIP 端口 34258，本产品不消费，只登记摘要。按既定策略删除 2.5.0.28 四目录。构建版本权威改为 Linux 2.5.1.0，Windows 仍为 2.5.0.10。

2026-10-26 晚导入 Windows 正式版与 UAT `2.5.0.10`。19 文件契约、产品名、UAT 驱动 `MobileWorkUatSandboxMF` 大小写、`install.bat` 与两份 `config.json` 均未变；用户态仍为 x86，x64 驱动仍为 x64。相对 2.5.0.9 的字节变化为两环境各自的主程序、Monitor、安装器、`MF.dll`、`MSBoxSm2.dll`、双架构驱动、`selfcheck.data`、`files.json` 与 `version.json`。同批 `win-mobilecoder-sandbox-2.5.0.10.zip` 属于 Coder 产品线（`plugin_id` 为 `mobilecoder-sandbox`），本产品不消费，只登记摘要。上一份 Work ZIP 摘要：生产 `aedb063cc20c0ec63c630bf64997221b18d2c6c54b0f6bac5247b0758dc60da4`，UAT `7c8f856d1d76c0d3eb5641494ddc288cb23cae6ac85b7b02b6ca9de0c05352d0`。按既定策略删除 2.5.0.9 两目录。构建版本权威改为 Windows 2.5.0.10，Linux 仍为 2.5.0.28。

2026-10-26 重新导入 Windows 正式版与 UAT `2.5.0.9`。外层 ZIP 摘要已换；相对仓库内上一份同版本，两环境都只有 `files.json` 与 `selfcheck.data` 变化，主程序、Monitor、安装器、驱动、DLL、`config.json` 与 `version.json` 未变，文件清单仍为 19。同批 `win-mobilecoder-sandbox-2.5.0.9.zip` 属于 Coder 产品线，本产品不消费，只登记摘要。上一份 Work ZIP 摘要：生产 `c39bc60f6298462faf1d2d9d689cb1c5d4fc7605ebbedad1a076d11280ede96d`，UAT `4513773a835212cc38369527eeaaf2c646f6a18fae087a04fd4565eddfd51d0e`。

2026-10-24 核对供方 v2.6 联调批六个 Linux ZIP（`*-20261024`）：Work 生产/UAT 四包入 vendor，另两包为 Coder 产品线 `MobileCoderSandbox`（端口 34258，本产品不消费，仅登记摘要）；四份 `install.sh` 与 2.5.0.27 逐字节一致，tar 13 成员、manifest 12 文件、内部版本 2.5.0.28、生产 34259 / UAT 34260 与 ELF 62/183 逐包核对通过；相对 2.5.0.27 的内容变化限于主程序、`-updater`、`config.json`（仅 `product_version`）与 `manifest.json`，daemon/preload/规则/策略等其余成员未变。按既定策略删除 2.5.0.27 四目录。

2026-10-23 核对供方四个 Linux ZIP 与两个 Windows ZIP；四份 `install.sh` 与各自 2.5.0.26 原包逐字节一致，tar 13 成员、manifest 12 文件、内部版本 2.5.0.27、生产 34259 / UAT 34260 与 ELF 架构逐包核对通过。Windows 两包仍为 19 文件契约、`version.json` 2.5.0.9，相对 2.5.0.8 的字节变化限于主程序、Monitor、安装器与 `version.json`（两环境一致，`MF.dll`、双架构驱动、`selfcheck.data`、`files.json`、`config.json` 均未变）。

2026-10-21 核对供方四个 Linux ZIP；内层 tar.gz 的文件清单、版本、生产/UAT 端口与原接入契约一致，`install.sh` 与 2.5.0.25 相同。各目录的 `SHA256SUMS.json` 记录解包文件摘要（Windows 相对于 `sandbox/`，Linux 相对于原包目录）。供方 ZIP 摘要如下：

| 供方 ZIP | SHA-256 |
|---|---|
| `win-mobilework-sandbox-2.5.2.0.zip` | `cd68afb5b925e71a0069f8cee793fc155f08e81198fb5d4fa661f1ac3655ab15` |
| `win-mobileworkuat-sandbox-2.5.2.0.zip` | `084fdb7cfad88eb0b237070fa539a2950d3fb9e2528739b666b18c4168840e5e` |
| `win-mobilecoder-sandbox-2.5.2.0.zip` | `65fe6b5abb9d8def6b7b73220da82bc5d5443849ae6bbe3798a621fe4236270c` |
| `MobileWorkSandbox-2.5.2.0-20261029-aarch64.zip` | `f030e4332a572639ea8bba6fc4bc81c46201bacfb11e30bc0ef34d054d47a333` |
| `MobileWorkSandbox-2.5.2.0-20261029-x86_64.zip` | `9e18a534efdbe1c997c8af780edaed1ccd076b6674fb08d98042071381a8c439` |
| `MobileWorkUatSandbox-2.5.2.0-20261029-aarch64.zip` | `d5c41097dd54090f3c115abc5343ab37c6ac597a8e64333889cffc074e642419` |
| `MobileWorkUatSandbox-2.5.2.0-20261029-x86_64.zip` | `219a564f5e2f41a31983243aa129a7352426b2ef20ac0c40051ffd39c72316eb` |
| `MobileCoderSandbox-2.5.2.0-20261029-aarch64.zip` | `bbf1eb7224bce917be2bfd2e22c7a7978cdf3ea017554ba60826d026803ddb27` |
| `MobileCoderSandbox-2.5.2.0-20261029-x86_64.zip` | `676e4d50ca373e8592142a9f9be5d1779ce38ff331dac4c39f72176b1e87fa48` |
| `win-mobilework-sandbox-2.5.1.0.zip` | `cae4c18f7986f038dfbd0bf7155b27ceec9ebb57907ef329e0b54a8a1773e435` |
| `win-mobileworkuat-sandbox-2.5.1.0.zip` | `76265344a9e240107f528ef04eaddf849ed4505583b02ca9bb494ada2648e364` |
| `win-mobilecoder-sandbox-2.5.1.0.zip` | `4960135b41ac65933e4eec3a0e11b38209ffa14d54dd8cc4a1d8414c719235ac` |
| `MobileWorkSandbox-2.5.1.0-20261028-aarch64.zip` | `be10137cf1101a0532336bd3005a65cc1904903b457df972e7715084da91bc10` |
| `MobileWorkSandbox-2.5.1.0-20261028-x86_64.zip` | `49d37d3768d32cf3449991d1383621316e7c3ea84721baafb8588271f1684e8f` |
| `MobileWorkUatSandbox-2.5.1.0-20261028-aarch64.zip` | `375b3d6182eebc83f80f588ea2417c37ce4846d468e53e710849bded07c6edd8` |
| `MobileWorkUatSandbox-2.5.1.0-20261028-x86_64.zip` | `cc2c9718ce44808121bdc29b4a5e541c20742b833c63ec7390d94607cbea7898` |
| `MobileCoderSandbox-2.5.1.0-20261028-aarch64.zip` | `efa14825af50e97ee2d1cd643690dfb8eb478d0f3a41c685da2051ae545fa724` |
| `MobileCoderSandbox-2.5.1.0-20261028-x86_64.zip` | `f26b6edc7ecad77e765fd46649537d01a0f1ee0594260616c65cf3de124ceb4f` |
| `MobileCoderSandbox-2.5.0.28-20261024-aarch64.zip` | `1839457d7e1e8cda2d9cc66b7e1ebd75cb8dbe6925fc4dba047c25fd3549f02c` |
| `MobileCoderSandbox-2.5.0.28-20261024-x86_64.zip` | `cc1146e07ce6205b60f7c4afc1a65f31e0f6d8332d766fa6b690889dfb5a3516` |
| `MobileWorkSandbox-2.5.0.28-20261024-aarch64.zip` | `9961d7a6a9373340fa6aa9cc4832ef3d76ac770f2f20c909573cc96df751d1ea` |
| `MobileWorkSandbox-2.5.0.28-20261024-x86_64.zip` | `412e72805bc87ef4d470ed0f9230a69e3eef22e145d4401c48ff96855a8816a5` |
| `MobileWorkUatSandbox-2.5.0.28-20261024-aarch64.zip` | `b8bd863e1798f25f41a1c10310388d01b6d018580806aba1c693275df059ed83` |
| `MobileWorkUatSandbox-2.5.0.28-20261024-x86_64.zip` | `c7255a99d4cafda26b9132e7b9c543498c26e86afa31501afeb93f895ca4e650` |
| `MobileWorkSandbox-2.5.0.27-20261023-aarch64.zip` | `0e722d3b68d7f05c026d5134cfe723a654af924977919011d1d595fc7d1d9761` |
| `MobileWorkSandbox-2.5.0.27-20261023-x86_64.zip` | `ce663303e33a29b5407ec8f29fd0ee7dbb41579aa94650b6113eb38a43a93d35` |
| `MobileWorkUatSandbox-2.5.0.27-20261023-aarch64.zip` | `f2e3c2d81e1d845e485926f608c08168fa195d3b67651f6bcde5c36658f0c7d7` |
| `MobileWorkUatSandbox-2.5.0.27-20261023-x86_64.zip` | `648726b165aa7624cf25f7b52d4fece3fbe8cca85a20ae8b7f79e68b8a36eefb` |
| `win-mobilework-sandbox-2.5.0.10.zip` | `1fa9f10581e73295d6ae7df6716d47826a7315c8b1f73b0c8af3fbc51cb44f81` |
| `win-mobileworkuat-sandbox-2.5.0.10.zip` | `c934fcf68e3dde0e0172d063db2f608cbf5b8b4362ba7aa1030a5ac2383535b5` |
| `win-mobilecoder-sandbox-2.5.0.10.zip` | `caee5782fb4528c44b13bb77da786d4b639a993edeee1ec7167a002525d3fef5` |
| `win-mobilework-sandbox-2.5.0.9.zip` | `aedb063cc20c0ec63c630bf64997221b18d2c6c54b0f6bac5247b0758dc60da4` |
| `win-mobileworkuat-sandbox-2.5.0.9.zip` | `7c8f856d1d76c0d3eb5641494ddc288cb23cae6ac85b7b02b6ca9de0c05352d0` |
| `win-mobilecoder-sandbox-2.5.0.9.zip` | `9cac658e090c21f0268d5b69f68dfb54bef8d9e6ad846e015b63594a770898b6` |
| `MobileWorkSandbox-2.5.0.26-20261021-aarch64.zip` | `6bad7a4efc9e60750e693564f7d07ef66702ff0dfb4b032b7f78d0db09c5a86a` |
| `MobileWorkSandbox-2.5.0.26-20261021-x86_64.zip` | `ea4b895832b5b2e36b38494d04f088118c8ff55c9d72e5b2bdeb2883a25bd9d2` |
| `MobileWorkUatSandbox-2.5.0.26-20261021-aarch64.zip` | `3ba0c3ae315cdf4d9b884595c1a96e2d1c3f74184dbf201e91282aa47d8195e1` |
| `MobileWorkUatSandbox-2.5.0.26-20261021-x86_64.zip` | `8d7f40109c611367436bfba0bb18c37393b4b68f02bedc2da504de663b62ed69` |
| `win-mobilework-sandbox-2.5.0.8.zip` | `96f03c030ba6717b291773abb9b59d1fa237df63dad1e7324ea415d77d30939a` |
| `win-mobileworkuat-sandbox-2.5.0.8.zip` | `dd668c05d8666adfe38f67cf1da3ad31bde02ea4d1477d14b80276c085239ab8` |
| `MobileWorkSandbox-2.5.0.25-20261020-aarch64.zip` | `c7430419580404151e4fa88025908a280c7040a6d9d4b4a17578a21ac9355495` |
| `MobileWorkSandbox-2.5.0.25-20261020-x86_64.zip` | `bdc3f6cf2a5dc80ed53876d5e6eed0f9e6e46f8789883a537c707404efdd1d99` |
| `MobileWorkUatSandbox-2.5.0.25-20261020-aarch64.zip` | `a2be02009b9bde5c60d1a35a0d5ae77cbc4b1e67eb1a6397dd38ad9d47305f8c` |
| `MobileWorkUatSandbox-2.5.0.25-20261020-x86_64.zip` | `795e398e6dab165f8092af3961779b13148b298d07c5f4572bd92cc99e0de4f1` |
| `win-mobilework-sandbox-2.5.0.7.zip` | `e9c498bb6641fb275b23d708bfdbbfcb1ec314c0ef457ee48702e4c9dd127a09` |
| `win-mobilecworkuat-sandbox-2.5.0.7.zip` | `36be52eba35cdc8ee609fb1b9bd030cf133c5bfcfd8f4c944c05c51282d894e2` |
| `MobileWorkSandbox-2.5.0.24-20261019-aarch64.zip` | `cfc7f540b802d11a5025889d47aff26618a207d2f6377cc2e066bdd00b674a9d` |
| `MobileWorkSandbox-2.5.0.24-20261019-x86_64.zip` | `1b1ba2ce7684104a8954e322f0238d53e89b976eb01fd64837ab98d24caeae43` |
| `MobileWorkUatSandbox-2.5.0.24-20261019-aarch64.zip` | `4bbb4e1c3ae7c8f68725d7df3988a1a9ea479107af6733dac178bb608eac532c` |
| `MobileWorkUatSandbox-2.5.0.24-20261019-x86_64.zip` | `7210b1cf606780fd91fcd63e86ab4c57a0a2e4ab477f28402913938b18a01f71` |
| `win-mobilework-sandbox-2.5.0.6.zip` | `e8966e62f63d32ff53e30c01dc469187313408b0472fa3a49614d1c7bb4ab60b` |
| `win-mobileworkuat-sandbox-2.5.0.6.zip` | `02ebc6bc447b7e7c26f7050bd45520724a8de6eecc1ceb34dc733306765e47ad` |
| `MobileWorkSandbox-2.5.0.23-20261018-aarch64.zip` | `4c6c25e87c8a6985d07ce3b3251c5443cc1a843d95c46dde4d675ab9381742f0` |
| `MobileWorkSandbox-2.5.0.23-20261018-x86_64.zip` | `58ea77a495db31ed0e47bc9d54f2deabe1f18cccec2b4b7d2e9aaed14f141294` |
| `MobileWorkUatSandbox-2.5.0.23-20261018-aarch64.zip` | `3218c05a45e1b85c13c471cb0da4ebe52aa8b9ce9c3ce4e5ec4e2c46f92ec0ca` |
| `MobileWorkUatSandbox-2.5.0.23-20261018-x86_64.zip` | `1174c9788c54e01c0e813e69ffab78fde96d9c952cda56833cd2b00af09b8d52` |
| `MobileWorkSandbox-2.5.0.22-20261016-aarch64.zip` | `3913bb21d4db221802ce4c417eb0838c93c2be5ba8d520666b3b8db92af66e67` |
| `MobileWorkSandbox-2.5.0.22-20261016-x86_64.zip` | `f6b9e632f6ffe65d7dd1cf3619b147edca390ac17820e35bba003edb82e2186c` |
| `MobileWorkUatSandbox-2.5.0.22-20261016-aarch64.zip` | `7dc9a03f0ce95effa5306375dc99792168168844558d7df17c3296b5a8636d2c` |
| `MobileWorkUatSandbox-2.5.0.22-20261016-x86_64.zip` | `c526d5370b78ee67d7f5de0fe4e470d575e8fce54869c1a0962e0c1a091ec7d3` |
| `win-mobilework-sandbox-2.5.0.5.zip` | `5e759a58ae28133adf670e844d20a845782f1ecb47061dbce13cf4fa881d55af` |
| `win-mobileworkuat-sandbox-2.5.0.5.zip` | `104277a01ecd794ae7f7f2b9d7a70141f537a015c1f27c58203db03ceeb5720c` |

2026-10-21 晚导入 Windows 2.5.0.8 正式版和 UAT 两包，保留原始字节并按 19 文件契约重新生成摘要；相对 2.5.0.7 的变化限于主程序、`MF.dll`、双架构驱动 `MF.sys`、`selfcheck.data`、`files.json` 与 `version.json`（两环境一致，UAT `config.json` 本次未变），文件清单不变。

2026-10-21 导入 Linux 2.5.0.26 正式版/UAT 的 x64、arm64 四包；四份 `install.sh` 与各自 2.5.0.25 原包逐字节一致，tar 13 成员、manifest 12 文件、内部版本 2.5.0.26、生产 34259 / UAT 34260 与 ELF 架构逐包核对通过，内部 tar、MD5 和我方 SHA-256 随原包同步更新。构建版本只引用 2.5.0.26，不回退旧目录。

2026-10-20 导入 Windows 2.5.0.7 正式版和 UAT 两包，保留原始字节并按 19 文件契约重新生成摘要；相对 2.5.0.6 的变化限于主程序、驱动（生产）、`selfcheck.data`、`files.json`、`version.json` 与 UAT `config.json`，文件清单不变。

同日补入 Linux 2.5.0.25 正式版/UAT 的 x64、arm64 四包；四份 `install.sh` 与各自 2.5.0.24 原包逐字节一致，内部 tar、MD5 和我方 SHA-256 随原包同步更新。构建版本只引用 2.5.0.25，不回退旧目录。

2026-10-19 导入 Windows 2.5.0.6 正式版和 UAT 两包，分别保留原始字节及 19 文件的摘要。新版生产 ZIP 不再携带旧 `config-uat.json`，文件清单校验同步收紧为对应产品的完整 19 文件。

同日补入 Linux 2.5.0.24 正式版/UAT 的 x64、arm64 四包；四份 `install.sh` 与各自 2.5.0.23 原包逐字节一致，内部 tar、MD5 和我方 SHA-256 随原包同步更新。构建版本只引用 2.5.0.24，不回退旧目录。

构建按桌面的 `MOBILEWORK_ENV=prod|uat` 选择完整原包（默认 UAT），不复制 UAT 配置覆盖生产 `config.json`，不改写供方 tar 或二进制；发布的 `config.json` 与对应产品原包逐字节一致。2.5.0.5 生产包中的旧 `config-uat.json` 只保留为历史材料。

公众版生产连接 `127.0.0.1:34261`，公众版 UAT 连接 `127.0.0.1:34262`。政企版 34259 / 34260 与 Coder 的 `34258` 不用于本分支。Linux 服务、主程序、daemon、preload 和系统目录分别使用 `MobileWorkSandPub` / `MobileWorkUatSandPub`。Windows 程序与驱动同名，UAT 为 `MobileWorkUatSandPub` / `MobileWorkUatSandPubMF`。

供方 Linux 安装器负责安装、升级及 `install.sh uninstall`，我方 `setup.sh` 按发布清单查询对应服务，不自行重命名供方文件。升级保留该产品已有的本地配置与策略，不能假设升级会重置审计地址或端口。旧版 `MobileCoderSandbox` 曾承载 Work 的部署需管理员核查端口和消费者后迁移，不能直接卸载可能仍被 Coder 使用的服务。

Linux 安装会修改系统级 preload 配置，Windows 安装涉及服务和驱动；携带文件不等于保护已生效，必须分别验证管理员授权、服务连接和实际拦截。Windows 与 Linux deb/rpm 正常卸载调用对应产品的供方卸载器；升级或发现同产品其他消费者时保留，另一环境不阻止本环境卸载。Linux 发现身份未知的旧安装仍保守保留。AppImage 与源码部署需手工卸载，见[联动卸载边界](../../docs/fix-records/2026-10-12-sandbox-linked-uninstall.md)。

旧 `MobileWork*Sandbox-2.5.0.22-*` 至 `2.5.0.28-*`、`win-mobilework*-sandbox-2.5.0.5` 至 `2.5.0.10`、`win-sandbox-2.5.0.3`、`win-sandbox-2.5.0.4` 和 `MobileCoderSandbox-2.5.0.7/18/20` 目录已按「仅保留当前构建引用原包」的既定策略删除（2026-10-21 经维护者确认后开始执行，2026-10-23 同策略删除 2.5.0.26 与 2.5.0.8 目录，2026-10-24 删除 2.5.0.27 目录，2026-10-26 删除 2.5.0.9 目录，2026-10-28 删除 2.5.0.28 目录与 Windows 2.5.0.10 目录，2026-10-29 删除 Linux 2.5.1.0 四目录与 Windows 2.5.1.0 两目录）；本目录只保留当前构建引用的原包，上表 ZIP 摘要作为历批收货台账留存。历史原包可从 git 历史取回，不作为运行时回退。
