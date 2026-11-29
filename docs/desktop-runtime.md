# 本机应用包与执行端复验

## 构建和启动

在仓库根目录执行 `./scripts/deploy setup`，再运行 `./scripts/deploy desktop`。后者生成并打开 `.local/standalone/desktop/Team Workbench.app`。之后也可以从 Finder 双击打开。应用使用本仓编译的 Go 服务和渲染插件、本机 Node 与 PostgreSQL，以及通过校验的 Electron；不需要其他源码仓。这个 `.app` 是本机启动器，不是可单独拷走的安装包。移动仓库后需重新打包。详细前置条件见[本机部署](local-deployment.md)。

默认启动客户端 A，`./scripts/deploy desktop b` 启动同一协作服务上的第二个客户端。账号、数据库、上传、模型凭据与桌面偏好只保存在本机 `.local/standalone/` 中。双击正在运行的同一客户端会显示其当前窗口。关闭按钮隐藏窗口，选择退出结束客户端；如需停止本机服务，运行 `./scripts/deploy stop`。

原生菜单翻译、SSH 首次信任、模型登录与本地关联处理沿用冻结客户端 `dbf36f4d2a9b69779c18cb5fec22ce3ee6302a69`。对应产品代码已经随本仓交付；许可见[上游说明](../packages/ui-workspace-shell/assets/LICENSE.upstream)。

## 模型与外部条件

工作台对话、重新回答和固定视图重新分析共用服务端模型。产品从运行资料目录的 `model.private.json` 读取 `baseUrl`、`model` 和 `apiKey`，文件权限为 0600。修改后重启本产品 API。普通启动缺少配置时，工作台显示「工作台模型尚未配置」。

任务起草、结论草稿、蓝图建议、模型探针和任务执行使用所选智能体绑定的执行端。结论和蓝图使用支持项目规划的 Pi 端。各本机业务账号的 CLI 配置位于客户端资料的 `daemons/<用户 ID>/` 下，由该账号的执行端读取。Codex 可从「成员与智能体」的模型设置登录或导入授权。模型探针和执行结果可分别核对。

自动复验须显式使用 `--fixture`，由回环 19019 模型服务和受控 CLI 响应。`--fixture` 检查产品配置与已运行 API 的模型模式。原生补充复验使用 `isolated-replay/` 下独立的数据库和上传资料。

### 2026-11-26 本机亲验配置

模型接入时的构建为 `34c92b4b`。工作台读取从 V2 恢复副本复用的官方 DeepSeek Flash 配置。在运行中的 A、B Host 分别用独立合成会话登录，填入输入框后核对模型可选和发送启用，随后清空输入。缺少模型配置的正常启动和显式回放两种状态另在独立资料核对。真实生成由用户触发。

亲验账号 `bear`、`dog` 在 A、B 各自拥有执行端资料。Pi 使用 DeepSeek Flash，覆盖任务起草、结论、蓝图及后续执行。Claude Code 使用 DeepSeek 的 Anthropic 兼容接口。OpenCode 使用其当前目录项 `deepseek/deepseek-v4-flash`。Codex 仍需在执行端的模型设置完成独立登录。正常执行端沿用 V2 的超时设置，45 秒上限只用于受控回放。外部 SSH 继续暂缓。

体验调整构建 `684f79d7` 将 Codex 认证状态和目录绑定到当前执行端。发现模型时读取该 CLI 的目录，重新发现可绕过 daemon 的内存缓存。见[本批回放](migration-evidence/regression/experience.json)。

## 历史：冻结包原生补充复验

以下命令只复验迁移时期的 `.local/v2-runtime` 历史构建，不是新仓的安装步骤。安装 Python Playwright 后，在本产品目录运行。前三条命令均通过 LaunchServices 打开上面同一个包，在 19115、19116、54459 的隔离现场操作，原生控件检查需要系统辅助功能权限。证据写入所给目录。脚本用合成账号，记录构建标识、观察值与截图。私钥选择器的复验点取消。SSH 协议用回环的临时主机密钥，远端状态回执由本地程序构造。

```sh
python3 tests/native/shell.py --output .local/v2-runtime/native-evidence
python3 tests/native/agents.py --output .local/v2-runtime/native-evidence
python3 tests/native/remote.py --output .local/v2-runtime/native-evidence
WORKBENCH_RUNTIME="$PWD/.local/v2-runtime/isolated-replay" WORKBENCH_TEST_LAB=1 \
  /usr/bin/python3 '.local/v2-runtime/desktop/Team Workbench.app/Contents/Resources/product/scripts/local' stop
```

`shell.json` 含五个菜单共 34 项、AppKit 菜单响应、红钮与进程、重新加载和缩放、退出与重开。`agents.json` 记录个人区执行端、运行时 ID、同名智能体、本机受控探针、跨客户端排队取消、离线修改角色说明、原生文件选择和取消、重启后的绑定及归档。`remote.json` 记录首次确认、相同或变更指纹、断开与凭据归属。运行日志、数据库与口令保存在私有资料目录。检查 Finder 无参数冷启动时，先从 A 实例菜单退出，再运行 `python3 tests/native/finder.py --output .local/v2-runtime/native-evidence`。
