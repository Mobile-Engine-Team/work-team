# 专家源目录 Git 与 SemVer

## 目录

1. [信任与仓库边界](#信任与仓库边界)
2. [`.gitignore` 与分发](#gitignore-与分发)
3. [真实修改后的统一收尾](#真实修改后的统一收尾)
4. [SemVer 建议与发布](#semver-建议与发布)
5. [失败与保守恢复](#失败与保守恢复)
6. [仅恢复发布标签](#仅恢复发布标签)

## 信任与仓库边界

Git 是本地版本历史、提交、标签和基于历史的版本建议所需的可选依赖，普通创建、修改、导入、
校验、安装和打包不要求 Git。可信源的新建、重生成、Skill 导入和 Reference 导入在真实修改并
最终校验成功后统一收尾：有 Git 时完成精确根 Git 初始化与版本待发布记录，缺失时返回
`status: git-unavailable`，不初始化仓库、不返回 `versionPending`、`initialized` 或 `repositoryRoot`。
已有仓库直接复用；repo root 必须精确等于专家目录。Git 暂不可用时不修改已有 `.git` 内容。
只读检查、revision 未变、失败事务、外部 ZIP/附件/未知目录、安装投影和临时测试不得初始化。

所有顶层可信修改入口在仍持有专家包锁时调用统一收尾，不由内部纯渲染步骤自行提交或初始化。
这样从任何受支持入口修改，都会得到一致的版本状态。仅确认 Git 缺失时跳过版本管理；Git 存在
但运行失败、仓库边界异常或初始化失败仍报告 `SOURCE_UPDATED_VCS_PENDING`，明确源文件已修改、
版本管理未完成，不向父仓库或其他目录回退，不把已发生的文件修改说成未修改。

本合同只允许本地 commit/tag。不得配置 remote，不得 fetch、pull、push、stash、reset、checkout、
clean 或切换分支。Git 子进程以专家目录为 `-C`，禁用 hooks、fsmonitor、pager、自动 commit/tag
signing 与外部 attributes；不读取或执行 alias、filter、hook 或 remote 操作。

## `.gitignore` 与分发

根 `.gitignore` 是包拥有文件，required block 如下；用户可在 block 外添加规则：

```gitignore
.DS_Store
__MACOSX/
._*
__pycache__/
*.py[cod]
.pytest_cache/
.mypy_cache/
node_modules/
.env
.env.*
!.env.example
dist/
*.zip
```

validator 拒绝忽略 `expert.json`、派生必需文件或 manifest 声明资源的用户规则。
发布只显式暂存包拥有文件，不使用 `git add .`。

可信源可含根 `.git/`，validator 不遍历其内容；嵌套 `.git/` 和 ZIP 内任何 `.git/` 均非法。
Git 数据不进入 ZIP、bundle、安装投影、revision 或 package hash，不泄露历史、remote、身份和对象。

## 真实修改后的统一收尾

1. 完成派生物重建与完整校验，确认 revision 实际变化且仍属可信源操作。
2. 在原包锁内通过统一 VCS 收尾检查 Git。缺失时返回 `git-unavailable`，正常交付源文件，
   不输出 `VERSION_PENDING`、不提出 SemVer 建议、不发起发布询问；有 Git 时检查精确根并按需
   初始化，返回 `VERSION_PENDING`。
3. 有 Git 且版本待发布时，读取最后 release tag 到当前状态的累计 diff：

```bash
python <skill-root>/scripts/version_expert.py --package-dir <package>
```

4. 展示累计 diff、建议版本、分类原因与验证证据。已有覆盖当前范围的明确发布授权时按其处理；
   否则询问是否发布该版本。技术预览、设计确认或默认安装不代替 commit/tag 授权。
5. 只有明确发布授权后才执行确认发布命令。

默认个人目录安装不等待 SemVer 发布。用户拒绝或暂缓时不改 manifest version、不 commit/tag，
报告 `versionPending`；下次真实修改后再说明累计差异。只读操作、失败修改、安装、无变化和测试不
新开发布询问，release 本身也不递归触发询问。

Git 缺失期间仍使用现有 SHA-256 revision、包锁、覆盖授权和并发冲突检查，不以 Git 代替文件保护。
以后安装 Git，下一次真实修改可按上述流程初始化仓库；无变化操作不建仓、不伪造历史。

## SemVer 建议与发布

| 变化 | 建议 |
|---|---|
| 删除/重命名角色、workflow、command，改变 slug/type 或输出合同等不兼容变化 | major |
| 新增兼容角色、workflow、Skill、command、custom tool、权限或可选能力 | minor |
| 兼容修复、文档/派生同步、依赖精确化 | patch |
| 无法可靠分类 | 说明不确定性，建议 minor 并由用户判断 |
| 首次完整 release | v1.0.0 |

版本预览、显式 `--feature git` 检查和版本发布均仍要求 Git；缺失时明确报告依赖不足，
不修改源文件。Git 可用而可信完整源包尚无 `.git` 时，只读预览可给出首次 `v1.0.0` 建议，
但不初始化仓库。已有异常 `.git` 不当作尚未启用版本管理的新源包处理。

tag 使用 `vX.Y.Z`，`expert.json.version` 保存 `X.Y.Z`；建议基线是当前分支最后一个可达的有效
release tag，无 tag 时按首次处理。用户可修订建议版本：

```bash
python <skill-root>/scripts/version_expert.py \
  --package-dir <package> --version <X.Y.Z> --confirm
```

首次明确确认发布可以为没有 `.git` 的可信完整源包启用 Git：先只读校验完整源包，在包锁内
初始化精确根仓库，再执行原发布检查；首次提交只记录当前内容，不虚构 Git 缺失期间的历史。
确认发布检查精确 repo root、Git 身份、命名分支、tag 唯一性、空 index、包所有权和完整 validator。
身份优先仓库本地配置，其次用户全局配置；缺失时暂停，不写全局配置、不伪造邮箱。
非忽略且没有包所有权的文件阻断发布；既有 staged 内容不清理、不混入。
发布与恢复均拒绝任何 `assume-unchanged` / `skip-worktree` 隐藏标志，即使 status 干净也保留现场；
发布前还拒绝 `intent-to-add`，不把它当成空 index。

工具更新 version、重验、只暂存拥有文件，创建 `chore(release): vX.Y.Z` commit 和 annotated tag，
读回 tag 指向、manifest version、commit 内容与工作树。tag 注释仅含 slug、version、
`expert.json` hash、合同版本和验证等级。

## 失败与保守恢复

更新 version、重生成或校验在 commit 前失败时，先核对当前文件、index 和原快照。只在能证明仍是
本次流程改动时恢复；不覆盖用户原有字节、并发改动或结果不明的文件，也不清理原有 staged 内容。
无法安全恢复时返回 `release-recovery-required` 并保留可诊断状态；不得把恢复失败写成已经还原。
主操作与恢复同时失败时保留 `originalError` 和 `recoveryError`；无法读回实际提交时
`observedCommit` 可为 `null`，不推断提交已经成功或没有发生。

commit 成功而 tag 失败时保留 commit，返回 `release-incomplete`、实际 commit SHA、retryable 状态，
并提供 `recovery.action: resume-tag`、`expectedCommit` 和 `version`。不删除提交、不 amend、不重跑
普通发布流程来伪造原子成功；先核对结果，再使用下面的标签恢复入口。

## 仅恢复发布标签

使用失败结果中读回的完整 commit SHA 和 version，不根据时间或日志猜测：

```bash
python <skill-root>/scripts/version_expert.py \
  --package-dir <package> --resume \
  --expected-commit <full-commit-sha> --version <X.Y.Z> --confirm
```

`--resume`、`--expected-commit`、`--version`、`--confirm` 必须同时提供。恢复沿用已有明确发布授权，
只补缺失标签，不调用 propose、不暂存、不创建新 commit、不改 manifest version。

恢复在包锁内验证：repo root 精确匹配、当前是命名分支、HEAD 等于 expected commit、index 与工作树
干净；指定 commit 内 manifest 的 slug 与专家目录名一致，version 与参数一致。任一条件不满足即
保守停止，不切换分支、不 reset、不帮用户清理工作树。
resume/创建 tag 前及 tag 读回后，还须比较工作树 `expert.json` 原始字节与指定 commit blob 的
SHA-256，并绑定该 commit 的 slug/version；字节不一致即拒绝并保留现场。

创建 annotated tag 时显式指向已验证 SHA。已有 tag 只有目标 commit、slug、version 和 manifest hash
全部匹配才视为幂等 `released`；冲突标签不删除或覆盖。完成后读回标签与提交证据，无法验证时保持
未完成状态，不把“命令退出”当作恢复成功。
