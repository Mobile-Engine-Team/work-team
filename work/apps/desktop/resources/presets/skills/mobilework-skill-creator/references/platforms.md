# 平台与运行前提

首次运行或更换目录时，先在本创建器目录执行只读预检。预检不安装依赖、不创建试验文件，也不能替代实际读写、权限和并发测试。

```powershell
python -m scripts.preflight --root C:\absolute\authorized-directory
python -m scripts.init_skill material-checker --path C:\absolute\build --description "核对材料中的金额、日期和引用并生成可追溯结果，适用于交付前检查与差异整理。" --display-name "材料核验助手"
python -m scripts.quick_validate C:\absolute\build\material-checker
```

```bash
python3 -m scripts.preflight --root /absolute/authorized-directory
python3 -m scripts.quick_validate /absolute/build/material-checker
```

示例路径必须替换为明确授权且存在的目录。使用已核实的 Python 解释器，避免将应用商店占位程序误认为运行时。业务脚本需要 PyYAML；预检和文件后端仅用 Python 标准库。由宿主提供依赖，不把 Python、PyYAML 或第三方 Windows 库复制到技能分发包。Node 只用于 JavaScript 行为测试；缺失时记录相关测试未执行。

`SKILL.md` 中标记为 Bash 的多行示例使用反斜杠续行；PowerShell 中应合并成一行，或改用反引号续行，并替换路径。不要直接复制 Bash 的反斜杠到 PowerShell。

| 环境 | 必需条件与范围 |
| --- | --- |
| Windows 原生 | Windows 10/11 x64/ARM64、64 位 Python、本地固定磁盘 NTFS、可用的 Windows 文件句柄 API 与锁、私有创建权限。Windows 10 最低 build 10240；Windows 7/8、Windows Server、非 x64/ARM64 运行环境、32 位 Python 或其他文件系统明确拒绝。拒绝 UNC/网络目录、设备路径、ADS、reparse point（含 junction）、硬链接和歧义名称。 |
| macOS | x64/ARM64；可用的 `dir_fd`、`O_NOFOLLOW`、`fcntl` 文件锁与 `renameatx_np(RENAME_EXCL)` 原子无覆盖重命名。该接口从 macOS 10.12 起提供，Python 及其他运行依赖仍须支持当前系统。 |
| Linux | x64/ARM64；可用的 `dir_fd`、`O_NOFOLLOW`、`fcntl` 文件锁与 libc `renameat2(RENAME_NOREPLACE)`。内核及目标文件系统须支持该操作；不能只依据发行版名称判定。 |
| SQLite 用量读取 | 另需 `sqlite3.Connection.deserialize`、固定 schema、稳定的源文件锁及无 sidecar 的静止 rollback 数据库；通用文件预检通过不能替代此项。 |

缺少能力、权限不足或文件系统不在保障范围时返回 `blocked`，不退回普通路径 `open`、非原子复制或忽略链接。目录提交所需的原子无覆盖重命名不受支持时也必须停止。预检中的能力信息描述检测结果，不表示原生 Windows、真实 MobileWork 任务或真实用量已经验收；以本次测试记录为准。

POSIX 的无覆盖重命名预检只检查系统库是否提供对应符号，不创建测试文件，不能证明内核及目标文件系统支持该标志；实际提交仍会检查返回结果，并在不支持时停止。

Windows 10/11 的 x64/ARM64 共用同一文件后端，不因放宽版本或架构门禁而跳过句柄、NTFS、ACL、链接或锁检查。macOS 与 Linux 共用 POSIX 文件安全规则，仅原子无覆盖重命名按系统选择接口；预检与执行使用同一选择逻辑。版本、架构与接口模拟回归不能替代各平台实机验收；具体执行范围以修复记录为准。

文件后端预检也不检测或证明模型工具隔离。描述生成、路由代理评测及候选审核另有可信宿主隔离门禁；本版没有相应适配器，返回 `trusted-tool-isolation-unavailable`。文件预检通过、环境变量、自填能力声明或其他委派工具均不能解除该阻断；离线准备、初始化与手写技能安装仍按各自文件合同运行。

资源锁保护遵循相同协议的本机写入者。**同一资源或评测运行目录不得由 Windows 与 WSL 混合并发写入**；两侧锁机制不能默认互通。切换宿主前结束原侧写入和持锁进程，使用独立运行目录更容易核对归属。锁文件保持稳定，不通过删除锁文件“解锁”。

写入前的原始内容核对是冲突检查，不是文件系统 compare-and-swap；它不能消除非协作写入者在最后检查后的窗口。两个 JSON 的分别原子替换不是多文件事务，文件刷新也不是断电恢复承诺。需要这些额外保证时保留限制并由宿主提供适用机制。

WSL 若通过 Windows Node 入口运行 JavaScript 测试，报告应注明混合运行方式；这不能代替 Windows Python 文件后端测试。符号链接测试可能需要 Windows 开发者模式或相应权限；无法创建时将该用例标为 `blocked`/跳过，不把缺失输入当成拒绝测试通过。
