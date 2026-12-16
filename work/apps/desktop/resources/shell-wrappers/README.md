# Windows PowerShell UTF-8 包装器

OpenCode 的 bash/shell 工具以 `-NoProfile` 启动 PowerShell 并把 stdout 当
UTF-8 解码。中文 Windows（CP936/GBK）下 CJK 字符会在 MobileWork 的
「执行命令 / 输出」面板看到之前就变成 `U+FFFD`。

本目录提供一个极小的 Go 垫片，命名为 `powershell.exe` / `pwsh.exe`，给每条
`-Command` 前面拼上：

```powershell
chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$OutputEncoding = [Text.UTF8Encoding]::new()
$PSDefaultParameterValues['*:Encoding'] = 'utf8'
```

然后转发给真实的系统 PowerShell。

启动解释器前还调用 `SetConsoleOutputCP` / `SetConsoleCP` 切换到 65001，
覆盖前缀尚未执行时的语法错误，以及 `-File`、`-EncodedCommand`、缩写和位置命令
的控制台输出。代码页属于共享控制台，会在包装器退出后保留；没有控制台时，
该调用不生效，`-Command` 仍通过前缀设置管道编码。

文件读写编码与控制台编码分别设置。仅完整的包装器前缀允许跳过重复注入，
不能因为命令里出现 `[Console]::OutputEncoding` 就跳过文件编码初始化。
子进程环境未显式指定 `PYTHONIOENCODING` 或 `PYTHONUTF8` 时，补上
`PYTHONIOENCODING=utf-8`（空值按未指定处理），统一 Python 标准流而不改变
`open()` 的缺省编码；父进程环境保持不变。

启动子进程前，包装器把 `<真实 PowerShell>/Modules` 放到子进程
`PSModulePath` 的最前面，并保留其余扩展目录。这防止继承来的 PowerShell 7
Utility 模块在选中的解释器是 Windows PowerShell 5.1 时遮蔽
`Get-FileHash` 这类内置命令。该处理同样作用于 `-File` 与已自行设置 UTF-8
的命令；父进程环境与系统/用户设置不会被修改。

子进程的 stdio 永不复用包装器自己继承来的句柄：stdin/stdout/stderr 一律
经包装器自建的新管道中转。引擎的 shell 工具要等「子进程退出且管道 EOF」
才认为命令结束；若直接透传继承句柄，`Start-Process -RedirectStandardOutput`
拉起的孙进程会把引擎侧写端永远攥在手里，任何比脚本活得久的服务都会把
工具挂死（2026-10 修复）。现在包装器在脚本结束后立即退出；仍在运行的
孙进程的迟到输出在 500ms 排空窗口后丢弃——后台服务必须把日志写进自己的
文件。

每次工具调用都会启动新的包装器进程。包装器二进制重建或部署后，下一次
调用即使用新行为，无需重启 MobileWork。已在运行的 shell 进程保持其原有
环境。

## 重建

```bash
node apps/desktop/scripts/build-powershell-utf8-wrapper.mjs
```

要求 PATH 上有 Go。产物输出到 `win32/x64/` 与 `win32/arm64/`（直接提交进
仓库，Windows CI 打包不需要 Go）。

## 验证与边界

纯函数验证：在本目录执行 `go test ./...`。Windows 实机验证：
`pnpm --filter @mobilework/desktop test:powershell-utf8-wrapper`；Python 用例优先使用
`MOBILEWORK_TEST_PYTHON`，否则寻找随包 Python、`python` 或 `python3`。
找不到真实解释器时测试失败，不能把未执行的 Python 断言算作通过。
包装器源码变化后必须重建两个架构的四个 `.exe`，保留管道隔离与后台进程回归用例。

- `-Encoding` 显式参数仍优先。旧 GBK 文件在中文 Windows PowerShell 5.1 上
  需显式 `-Encoding Default`；5.1 的 UTF-8 写入带 BOM，PowerShell 7 默认无 BOM。
- `-File`、`-EncodedCommand` 等入口只覆盖控制台初始化，不注入 cmdlet 文件默认值；
  脚本需自行指定文件编码。5.1 加载含中文的 `.ps1` 时仍需正确的 BOM。
- 保留调用方明确的 Python 编码，包括 `PYTHONUTF8=0`。第三方原生程序自行写出的
  GBK 等字节、显式其他 shell，以及已经存入历史记录的乱码，不由本包装器修复。

## 运行时接线

- 经 `electron-builder.yml` 打包 → `shell-wrappers/win32`
- 桌面端 `runtime.mjs` 把架构目录前置到 PATH，并设置
  `MOBILEWORK_POWERSHELL_UTF8_WRAPPER`
- 服务端 `buildOpenworkRuntimeConfigObject` 存在包装器时把 OpenCode 配置的
  `shell` 钉到它
