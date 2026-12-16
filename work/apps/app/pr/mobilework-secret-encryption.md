# MobileWork 模型 key / 工具 key 本地加密存储（SM4 + safeStorage 托管主密钥）

> 对应 issue **#233 [Feature] 模型key、工具key本地加密存储**（里程碑 `0710`）。
> 方案代号 **C**：**用 SM4（国密）加密敏感数据**，**主密钥（DEK）交给 Electron safeStorage（OS 钥匙串）托管**，兼顾「用了国密算法」与「主密钥不裸存磁盘」。

## 背景 / 目标

当前 MobileWork 桌面端把模型 key、工具（MCP/连接器）key **明文** 存在本地 JSON 里。任何能读到用户目录的人（备份、误传、录屏、二手机器）都能直接拿到这些凭证。

本次目标：**给「涉及 key 的落盘」加一层静态加密（encryption-at-rest）**：

1. 客户端**首次启动/首次写密钥时**生成一组 SM4 加解密主密钥，存在本地(受保护形式)。
2. 之后模型 key、工具 key 等敏感字段 **写盘时用 SM4 加密、读取时解密**。
3. 全平台一致（Windows / macOS 为一等目标，Linux 降级可用），不阻断正常配置流程。

**非目标（本期不做，见 §7）**：opencode 自己管理的标准 provider `auth.json`、以及 opencode 运行时直读的 `opencode.jsonc` 里的明文 key —— 这两处不是我们的代码在写，单列为「已知残留 + 后续缓解」。

---

## 1. 现状：敏感 key 目前明文落盘的位置

调研结论（详见 issue #233 讨论）。**由我们自己的主进程代码写、可控** 的明文落盘点如下，即本期加密的**覆盖范围**：

| # | 文件 | 敏感字段 | 写入代码 |
|---|------|---------|---------|
| 1 | `~/.mobilework/models.json` | `apiKey`（Bearer）、`auth.appKey`（磐智）、`auth.apiKey` / `auth.apiSecret`（聚智） | `apps/desktop/electron/mobilework/store.mjs` `saveModels()` |
| 2 | `~/.mobilework/mcp-proxy-registry.json` | 动态 header MCP 的签名 secret（`appKey`/`apiSecret` 等，藏在 `entry` 里） | `apps/desktop/electron/mobilework/mcp-proxy.mjs` `persistRegistry()` |
| 3 | `~/.mobilework/data/{accountId}/gitlab.json` | `workerToken`（及登录 token 类字段） | `store.mjs` `writeWorkerToken()` / `writeScoped()` |

> 已加密、无需处理：**OIDC 登录 session** 已用 safeStorage 加密（`store.mjs` `encryptOidcSession`）。**Google Workspace** 凭证已有独立的 AES-256-GCM vault（`apps/server/src/extensions/google-workspace.ts`）——本 PRD 的加密范式即**复刻它**，只把算法换成 SM4、把主密钥托管给 safeStorage。

---

## 2. 关键技术约束（决定了选型，务必先读）

1. **敏感数据都由 Electron 主进程写盘。** 因此加密模块必须能在 **Electron 主进程**跑，且 `safeStorage` 只在主进程可用 —— 加密模块落在 `apps/desktop/electron/mobilework/`。
2. **Electron 35 用 BoringSSL，`node:crypto` 不暴露 SM4。** 实测系统 node（OpenSSL）有 `sm4-cbc/ctr/...` 但**没有 `sm4-gcm`**；而 Electron 的 BoringSSL 通常**连 SM4 都没有**。
   → **不能依赖 `node:crypto` 做 SM4**，必须用**纯 JS 国密库**。
3. **没有 SM4-GCM 可用**（即使 OpenSSL 也只有 CBC/CTR）→ SM4 本身不带完整性校验，需**自己做认证加密**：采用 **SM4-CBC 加密 + HMAC-SM3 完整性（encrypt-then-MAC）**。
4. **safeStorage 的平台支持**：macOS = Keychain ✅，Windows = DPAPI ✅，Linux = libsecret ⚠️（无 keyring 时 `isEncryptionAvailable()` 返回 false）。因此主密钥托管要有**降级路径**。

### 库选型

**`sm-crypto`（纯 JS，无原生编译，提供 sm2/sm3/sm4）**，加进 `apps/desktop` 依赖。
- 纯 JS → 不触发 `allowBuilds` 原生编译白名单，Electron/BoringSSL 无关。
- 注意 `pnpm-workspace.yaml` 的 `minimumReleaseAge: 4320`（3 天）——选用已稳定发布的版本即可，别用刚发布的新版。
- HMAC-SM3：若所选版本未直接提供 HMAC 模式，用其 `sm3` 原语按 HMAC 构造（block size 64B）自行实现，SM3 是纯 JS 恒可用。

---

## 3. 设计：两层密钥模型

```
              ┌─────────────────────────────────────────────┐
   OS 钥匙串   │  safeStorage (macOS Keychain / Win DPAPI)     │
  (主密钥保护) └───────────────┬─────────────────────────────┘
                              │ 加密/解密
                    ┌─────────▼──────────┐
   DEK (16B SM4)    │  ~/.mobilework/     │   文件内容:
   数据加密密钥     │  vault-key-sm4      │   "mw1:<base64 safeStorage 密文>"
                    └─────────┬──────────┘   (Linux 降级: base64 明文, 0600)
                              │ SM4-CBC + HMAC-SM3
                    ┌─────────▼──────────┐
   敏感字段密文     │ models.json 等的     │   字段值: "mw-sm4:<envelope>"
                    │ apiKey/token 字段    │
                    └────────────────────┘
```

- **DEK（数据加密密钥）**：16 字节随机（SM4 = 128 位），**首次需要时生成**，存 `~/.mobilework/vault-key-sm4`（`mode 0600`）。
- **DEK 的保护**：
  - safeStorage 可用（Win/Mac）→ 文件存 `safeStorage.encryptString(base64(DEK))`，即已有的 `mw1:` 前缀密文。**磁盘上没有明文主密钥**。
  - safeStorage 不可用（Linux/无 keyring）→ 降级为 base64 明文写入（`0600`），标记 `key-file-plaintext` 模式。数据仍是 SM4 密文，只是主密钥在盘上（等同 issue 描述的「自管密钥」基线）。
> **不做 env-key（企业下发主密钥）**：曾考虑用 `MOBILEWORK_ENCRYPTION_KEY` 环境变量派生 DEK，但桌面 app 是 GUI 启动、读不到用户 shell env，需要一整套 MDM/系统变量注入 + 切换时的 rewrap 迁移才算真功能，本期不做（详见 issue #233 讨论）。如未来有企业需求，单独立项。

### 密文信封（每个敏感字段值）

字段值从 `"sk-xxxx"` 变成带前缀的信封字符串：

```
mw-sm4:<base64( JSON: { v:1, alg:"sm4-cbc", iv, ct, mac } )>
```

| 字段 | 含义 |
|------|------|
| `v` | schema 版本（迁移用） |
| `alg` | `"sm4-cbc"` |
| `iv` | 16B 随机 IV（base64） |
| `ct` | SM4-CBC(PKCS7) 密文（base64） |
| `mac` | `HMAC-SM3(DEK_mac, iv‖ct)`（base64），读取时先验 MAC 再解密 |

- **空值不加密**：空字符串/未填的 key 原样保留 `""`（避免把「没填」变成一段密文）。
- **前缀区分**：以 `mw-sm4:` 开头 = 密文；否则视为**历史明文**，读时原样返回（见 §5 迁移）。

---

## 4. 落地改造点

### 4.1 新增：`apps/desktop/electron/mobilework/secret-vault.mjs`

参照现有 `safe-storage.mjs` 的形态（惰性解析、可注入测试适配器）。对外 API：

```js
export function isVaultReady()                 // DEK 能否取得
export function vaultMode()                     // "encrypted" | "key-file-plaintext" | "unavailable"
export function encryptSecret(plain): string    // "" -> ""; 否则 -> "mw-sm4:..."
export function decryptSecret(stored): string   // 非 mw-sm4: 前缀 -> 原样返回(历史明文)
export function setVaultKeyAdapter(adapter)      // 测试注入(仿 setSafeStorageAdapter)
export function _resetVaultKeyAdapter()
```

内部：
- `getDek()`：读 `vault-key-sm4`（`mw1:` 走 safeStorage 解密 / 否则 base64）→ 没有则 `randomBytes(16)` 生成并按 §3 规则写盘。缓存在内存。
- SM4-CBC + HMAC-SM3 用 `sm-crypto`。
- DEK 派生两把子密钥（enc / mac）：`DEK_enc = SM3("enc"‖DEK)[:16]`、`DEK_mac = SM3("mac"‖DEK)` —— 避免同一把 key 既加密又 MAC。

### 4.2 `store.mjs` —— models.json（改动点 #1）

- 定义敏感字段路径：`m.apiKey`、`m.auth.appKey`、`m.auth.apiKey`、`m.auth.apiSecret`。
- `saveModels()`：在现有 demo-key 剥离逻辑**之后**，对每个 model 的敏感字段做 `encryptSecret()` 再 `writeJson`。非敏感字段（`baseUrl`/`modelId`/`enabled`/`auth.appId`/`auth.modelId`/`auth.modelSource`）保持明文，`models.json` 仍可读。
- `listModels()`：读出后对敏感字段做 `decryptSecret()`，再喂给下游（`applyModelKey` 的 demo-env 注入逻辑不变）。

### 4.3 `mcp-proxy.mjs` —— mcp-proxy-registry.json（改动点 #2）

- `persistRegistry()`：写盘前对 `entry` 内的签名 secret 字段做 `encryptSecret()`。
- `loadRegistry()`：读入后 `decryptSecret()` 还原，再交给 signer。签名逻辑（逐请求算 header）不变。

### 4.4 `store.mjs` —— gitlab.json（改动点 #3）

- `writeWorkerToken()`：`workerToken` 字段 `encryptSecret()` 后再 `writeScoped`。
- `readWorkerToken()`：读出 `decryptSecret()`。（若登录 token 也持久化在此，同样处理。）

> **收敛原则**：加解密只在这 3 个写/读函数里包一层，**不散落到 UI**。UI/IPC 契约完全不变（前端拿到的仍是明文 key）。

---

## 5. 存量明文数据的兼容与迁移（lazy）

- **读**：`decryptSecret()` 对非 `mw-sm4:` 前缀的值**原样返回** → 老的明文 `models.json`/`gitlab.json` 继续能用，**升级即可无感读取**。
- **写**：任一自然的保存动作（用户改模型、刷新 token、连接器改配置）触发 `encryptSecret()` → 该文件的敏感字段**在下次保存时自动升级为密文**。
- **可选的即时迁移**（若要「升级后立刻全加密」）：首启后跑一次 `listModels()→saveModels()` 空转，把存量一次性加密回写。默认走 lazy，即时迁移作为开关。
- **回滚**：因读路径兼容明文，从加密版退回旧版不会崩（旧版把 `mw-sm4:...` 当成一个「怪 key」——为安全起见回滚前应提示用户，密文 key 在旧版不可用需重填）。

---

## 6. 失败策略（与 OIDC 的 fail-closed 不同）

| 场景 | 策略 |
|------|------|
| safeStorage 不可用（Linux 无 keyring） | **降级不阻断**：DEK 存 `0600` 明文文件，数据仍 SM4 加密，`vaultMode = "key-file-plaintext"`，记 warning。 |
| DEK 生成/读取失败（磁盘异常等） | 保存失败并明确报错，**绝不静默明文落盘**（避免「以为加密了其实没加」）。 |
| 解密/MAC 校验失败（文件被篡改/换机器换了 keychain） | 该字段返回空 + 记 error，提示用户重新填写该 key（不 crash 整个配置）。 |
| 已有 `mw1:` DEK 解不开（`vaultMode = "unavailable"`） | 失败原因细分到 `vaultUnavailableReason()`：`keychain-locked`（**Linux**：真钥匙串后端在、但其 key 当前取不到 → 解锁钥匙串后重试，登录页给 `authVaultKeychainLocked` / `MW101050059`）、`keychain-mismatch`（钥匙串可用但条目已被重置/来自其它机器，fail-closed）、`no-keychain`（Linux 的 `basic_text`）、`persist-failed`、`unknown`（Windows DPAPI / macOS Keychain 无后端事实，保持原文案）。用户发起的登录会 `retryVaultUnwrap()` 重解一次，因此解锁/删掉卡住的密钥文件后**不必重启客户端**（三平台同理）。 |

> **威胁模型（诚实声明）**：本方案防的是「**静态文件被拿走**」——备份泄露、误传、录屏配置、二手设备残留。它**不**防「攻击者已在同一 OS 用户下拿到代码执行权」——那种情况下对方同样能调 safeStorage / 读 DEK。这是 at-rest 加密，不是硬件级密钥隔离。

---

## 7. 明确的范围外（已知残留 + 后续缓解）

| 残留明文 | 为何本期不做 | 后续缓解方向 |
|---------|-------------|-------------|
| opencode `auth.json`（标准 provider 如 OpenAI/Anthropic 的 key） | 由**外部 opencode 二进制**经 `c.auth.set` 写、直读，非我方代码 | 上游打补丁，或我方在 opencode 之外做拦截层 |
| `opencode.jsonc` 里 bearer 的 `apiKey`（`engine.registerModelProvider` 写入，供 opencode 运行时直读） | opencode 需要**明文**才能用它发请求，本地加密它就没法用 | 把 bearer 也走本地签名代理（像磐智/聚智那样），`opencode.jsonc` 只留占位符——改动较大，单独立项 |

> 这两处必须在 PRD/发版说明里**明说**，否则会给「已全量加密」的错觉。

---

## 8. 可观测性（启动日志，不做设置页）

**不做设置页展示 / bridge 上报**（bridge 的唯一目的就是喂设置页）。改为 **主进程启动日志**：boot 时调一次 `logVaultStatus()`，记录当前 `vaultMode`：
- `encrypted`（safeStorage 托管主密钥）→ `console.log`；
- `key-file-plaintext`（降级：明文 0600 密钥文件）/ `unavailable`（取不到 DEK）→ `console.warn`。

落点：`main.mjs` 启动序列 `startMcpProxy()` 之后。测试/运维看日志即可核实加密是否生效、是否降级，无需 UI。`vaultMode()` / `isVaultReady()` 仍导出，留作后续诊断入口。

---

## 9. 测试点

新增/扩展 `apps/desktop/electron/mobilework/*.test.mjs`（node:test，仓库已有 `store.test.mjs` 惯例）：

**secret-vault 单测**
- round-trip：`decryptSecret(encryptSecret(x)) === x`（含中文/长 token/特殊字符）。
- 空值：`encryptSecret("") === ""`。
- 篡改：改 `ct`/`mac` 任一字节 → 解密抛错/返回空（MAC 生效）。
- 历史明文透传：`decryptSecret("sk-plain") === "sk-plain"`。
- 主密钥：首次生成 `vault-key-sm4` 为 `0600`；注入 safeStorage 适配器验证 `mw1:` 密文分支；适配器不可用时验证 `key-file-plaintext` 降级。

**集成**
- `saveModels()` 后 `listModels()` 拿回原始 key（往返一致）。
- **落盘断言**：保存后 `models.json` 原始字节里**搜不到明文 key**（`grep` 断言），但能搜到 `mw-sm4:`。
- 迁移：种一份**旧明文** `models.json` → `listModels()` 正常 → `saveModels()` 后文件变密文。
- mcp-proxy-registry / gitlab.json 各自一条往返 + 落盘断言。

**手动/E2E**
- Win + Mac 各跑一遍：填 key → 重启 → key 仍可用（验证 safeStorage 跨会话）。
- Linux 无 keyring：验证降级不崩、能用。

---

## 10. 里程碑（scope `feat(mobilework):`）

1. **P1 — 加密内核** ✅：引 `sm-crypto`，落 `secret-vault.mjs`（SM4-CBC + HMAC-SM3 + 两层密钥 + safeStorage 托管 + 降级），配齐单测。**不接任何业务**，纯内核 + 测试。
2. **P2 — 接入 3 处落盘** ✅：`store.mjs`（models.json + gitlab.json）、`mcp-proxy.mjs`（registry）接 encrypt/decrypt，lazy 迁移，集成测试 + 落盘断言。
3. **P3 — 可观测 & 收尾** ✅：启动日志 `logVaultStatus()`（不做设置页）；发版须知写清「范围外残留」（§7 + §11）。
   - **未做**：Win/Mac/Linux 三平台真机验证（需打包实机跑，见 §9「手动/E2E」），留待打包后手测。

---

## 11. 发版须知（Release Notes 片段）

本次为**本地敏感凭证增加静态加密（SM4 国密）**：模型 key、连接器/工具签名 secret、GitLab token 在写入本地文件时用 SM4-CBC + HMAC-SM3 加密，主密钥由操作系统钥匙串（macOS Keychain / Windows DPAPI）保护。旧的明文数据会在下次保存时自动升级为密文。

**测试须知（务必知悉）——以下两处 key 本期仍为明文，不在加密范围内：**
1. **标准模型 provider（OpenAI / Anthropic 等）的 API key** —— 存在 opencode 自己的 `auth.json`，由外部 opencode 引擎管理，非本 app 代码写入。
2. **`opencode.jsonc` 里 bearer 模型的 `apiKey`** —— opencode 运行时需直读明文才能发请求。

即：本次加密覆盖的是 **MobileWork 自管的 `models.json` / `mcp-proxy-registry.json` / `gitlab.json`**；opencode 引擎侧的凭证不在其中。**切勿对外宣称「已全量加密」。**

**验证加密是否生效**：查看主进程启动日志 `[secret-vault] at-rest encryption: SM4 …`。若出现 `key-file-plaintext`（无系统钥匙串，主密钥落 0600 明文文件）或 `UNAVAILABLE` 警告，说明处于降级/异常状态。

**UNAVAILABLE 恢复**：`pnpm vault:reset -- --yes`（即 `apps/desktop/scripts/reset-secret-vault.mjs`，跨平台 Windows/macOS）删除 `vault-key-sm4` 与 macOS 钥匙串 safeStorage 条目（Windows 为 DPAPI，仅删密钥文件），下次启动重新生成。代价是所有 `mw-sm4:` 密文作废，需在设置中重填 key。

---

## 附:关键文件锚点

- 蓝本：`apps/server/src/extensions/google-workspace.ts:178-238`（AES-256-GCM vault + `vault-key` 生成，本 PRD 的直接参照）。
- 现有 safeStorage 封装：`apps/desktop/electron/mobilework/safe-storage.mjs`（`mw1:` 前缀、惰性解析、可注入适配器——`secret-vault.mjs` 照此写）。
- 改造点：`store.mjs`（`saveModels`/`listModels`/`writeWorkerToken`/`readWorkerToken`）、`mcp-proxy.mjs`（`persistRegistry`/`loadRegistry`）。
- 路径定义:`packages/mobilework-paths/index.mjs`（`~/.mobilework` 根,`vault-key-sm4` 与之同级）。
