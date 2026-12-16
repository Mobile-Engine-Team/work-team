# 个人专家安装与可见性

新建、修改后的交付和安装默认指向对应 MobileWork 版本的“我的专家”，不询问目录。用户明确要求当前目录、自定义位置或仅生成时遵从。默认本地安装只交付专家包，不授权启用 Plugin/MCP、联网下载、外部连接、执行生成代码或发布 SemVer。

## 目标版本与目录

1. `MOBILEWORK_EXPERT_MANAGER_HOST=mobilework` 与 `MOBILEWORK_MY_EXPERTS_DIR` 完整有效时，使用宿主注入路径。只出现一项、宿主值非法或路径不安全时返回 `HOST_CONTRACT_INCOMPLETE`，不回退到其他版本。
2. 两项宿主变量均不存在时，优先采用上下文中已明确的版本并传 `--mobilework-channel dev|uat|prod`；没有显式版本时由 `MOBILEWORK_DEV_MODE` 和 `MOBILEWORK_ENV_NAME` 识别。开发模式优先于服务端 uat/prod 配置，`MOBILEWORK_ENV` 不作为安装版身份依据。
3. 仍不能唯一确定版本时，只询问一次要使用 dev、uat 还是 prod；缺版本返回 `MOBILEWORK_CHANNEL_REQUIRED`；获得回答后直接解析目录，不再询问位置，也不默认猜成 prod。显式版本非法返回 `MOBILEWORK_CHANNEL_INVALID`，与可证明的宿主版本冲突返回 `MOBILEWORK_CHANNEL_CONFLICT`。不得为识别版本读取 JWT 或其他凭据。

默认路径如下；表中的用户占位符只用于说明，执行时以当前系统用户 home 与共享解析器为准：

| 运行环境 | macOS | Windows | Linux |
|---|---|---|---|
| 源码 `pnpm dev` | `${USER_HOME_ROOT}/<user>/.mobilework/electron-dev/openwork-dev-data/home/.mobilework/experts/personal` | `C:\Users\<user>\.mobilework\electron-dev\openwork-dev-data\home\.mobilework\experts\personal` | `/home/<user>/.mobilework/electron-dev/openwork-dev-data/home/.mobilework/experts/personal` |
| 生产安装版 | `${USER_HOME_ROOT}/<user>/cmcc/.mobilework/experts/personal` | `C:\Users\<user>\cmcc\.mobilework\experts\personal` | `/home/<user>/cmcc/.mobilework/experts/personal` |
| UAT 安装版 | `${USER_HOME_ROOT}/<user>/cmcc/.mobilework_uat/experts/personal` | `C:\Users\<user>\cmcc\.mobilework_uat\experts\personal` | `/home/<user>/cmcc/.mobilework_uat/experts/personal` |

`MOBILEWORK_ELECTRON_USERDATA` 只改变 dev 路径中 `openwork-dev-data/home` 之前的前缀，必须是安全绝对路径；当当前 home 已是隔离的 `openwork-dev-data/home` 时直接使用该 home，不重复嵌套。旧 `<home>/.mobilework/my-experts` 只供宿主迁移，不能作为新安装目标。显式 `workspace` 使用当前目录；`custom` 使用已存在的安全绝对父目录并追加 `<slug>`，保留路径与覆盖检查。`--output-dir` 单独使用仍只是对解析结果的断言。

## 创建、修改和安装

- 明确“仅生成、不安装”时，使用用户指定的源目录；未指定时使用 `--creation-target workspace` 在当前目录生成，不因默认 personal 规则产生个人目录交付。
- 新建专家可直接生成到解析出的 `<personal>/<slug>`，完成完整校验和读回；`install_my_expert.py` 接受源包已在目标的同内容 no-op，可继续验证真实 reader，不移动或覆盖目录。
- 允许从“我的专家”目录本身或其祖先目录运行生成器。当前工作目录与个人目录的包含关系不影响生成资格；宿主输出根、包目录、覆盖和并发检查继续按各自规则执行。
- 既有源包不在个人目录时，在原源包完成修改并保留它，再默认安装到对应个人目录；用户明确仅修改源包或仅生成时不追加安装。
- 同一专家原对话中的长期修改继续使用受控提案与用户确认，不能借默认安装绕过 `controlled-modification.md`。
- 安装现有可信包使用 `install_my_expert.py`，它发布完整包根 `expert.json`、`opencode.json` 和资源；外部未知包先静态诊断并满足既有信任与安全要求，不执行包内代码。

```bash
python <skill-root>/scripts/install_my_expert.py \
  --package-dir <package-dir> [--mobilework-channel dev|uat|prod] \
  [--reader-module <trusted-product-reader> --node <node-executable>]
```

已有同 slug 的不同内容不能静默覆盖：先检查目标 revision 与差异，再按已有授权使用 `--force --expected-revision <hash>`；保留备份和并发修改检测。`--reader-module` 只能指向已核验来源的 MobileWork 产品 reader，不得使用专家包提供的代码。

成功更新后保留旧目录的完整文件，位置见 `data.installation.backupDir`，读回结果见 `backupReadback`；有 Git 时历史目录保留在新目标中，`backupGitHistory: at-target` 与 `gitHistoryDir` 明确记录这一点。`backupReadback` 只证明旧文件完整保留，不代表备份满足当前包规范。需要恢复时先校验备份；通过后可以该 `backupDir` 为 `--package-dir`，核对当前目标 revision，再使用 `--force --expected-revision <当前revision>`。若旧目录含未声明笔记等不合规文件，保留备份与当前包，报告自动恢复被校验阻止；不得删除笔记、重建备份或弱化校验来宣称恢复成功，需按已授权的受控文件恢复处理。备份目录不会作为额外专家卡片显示，不自动清理用户的恢复副本。

`install_expert.py --workspace-dir <workspace>` 继续只负责 `.opencode` 运行资源与 receipt 投影，不代表完整包已进入个人目录，也不能替代上述入口。个人目录安装与 SemVer 发布分别收尾；用户暂缓 commit/tag 不阻止已授权的本地安装。

## 三层验收证据

| 层级 | 所需证据 | 能证明的结果 |
|---|---|---|
| 完整文件安装 | 正确版本目录下完整包读回、slug 与逐文件 hash 一致 | 专家包已安装到该个人目录 |
| 宿主发现 | 真实 MobileWork 产品 reader 返回该 slug 与实际目录 | 该 reader 能发现专家；记录在线或离线及 reader 来源 |
| UI 展示 | 目标版本的实际“我的专家”卡片/列表证据 | 当前界面已显示专家 |

缺 reader、未运行目标版本或没有 UI 证据时，分别保留未验证，不能用目录存在、receipt、静态校验或 assistant 自述补作通过。离线 reader 通过不能外推当前运行应用已刷新；任一层都不代表真实业务会话或 Runtime 已运行。

个人安装结果在 `data.installation` 记录安装状态、目录、revision、文件 hash 与 readback；`data.visibility.static/discovery/ui` 分别记录静态、真实 reader 和 UI 证据。缺 reader 为 discovery `not-tested`；真实 reader 失败时文件安装可已通过，但整体返回失败，不能重试为覆盖写入。UI 默认 `not-tested`，只有独立真实 UI 证据才能另行确认；`runtime.status` 保持 `not-tested`。
