# packages/handsfree — `@openwork/handsfree`

提供 macOS 语义化辅助功能（AX）和后台电脑操作运行时。CLI 入口为 `openwork-handsfree-computer-use`；桌面包将其放入随包的 `Computer Use.app` 辅助应用，使辅助功能/屏幕录制权限归属于辅助应用，而非临时进程。完整设计见 `README.md`，遵循根目录 `AGENTS.md`。

## 技术栈与目录

- 普通 Node `.mjs`，没有 TypeScript 构建，使用 `node --check` 检查；`native/HandsFree` 为仅支持 macOS 的 Swift 包。
- `bin/openwork-handsfree-computer-use.mjs`：MCP 标准输入输出适配；`src/cua-runner.mjs`：GPT 电脑操作循环；`src/realtime-tools.mjs`：实时工具结构和说明；`native/HandsFree/`：Swift 标准输入输出服务。

```bash
pnpm check          # node --check 与 Swift 调试构建
pnpm check:native   # 仅 Swift 调试构建
pnpm build:native   # swift build -c release
```

## 开发约定

- 严格采用后台模式，不回退到前台鼠标或 HID：优先 AX，其次向目标进程/窗口调用 `CGEvent.postToPid`。第二光标覆盖层仅作视觉展示。
- 核心 `ComputerUseRuntime` 的 `snapshot`、`click`、`typeText`、`pressKey`、`scroll`、`wait`、`setValue`、`performAction` 刻意独立于 MCP；`MCPServer` 仅是标准输入输出薄封装，不得在 MCP 层实现运行时逻辑。
- 原生代码变更执行 `pnpm --filter @openwork/handsfree check:native`，需要 macOS 和 Xcode 工具链。
