import { NOT_HANDLED } from "./not-handled.mjs";

// opencode 配置 / 命令文件簇 case,从 main.mjs 的 handleDesktopInvoke 整块拆出
// (零行为变化的纯代码搬运)。文件操作全部来自 workspace-store.mjs。
export function createConfigCommandCases({
  listCommandNames,
  writeCommandFile,
  deleteCommandFile,
  readOpencodeConfig,
  writeOpencodeConfig,
}) {
  return async function handleConfigCommandCases(_event, command, args) {
    switch (command) {
      case "opencodeCommandList":
        return listCommandNames(String(args[0]?.scope ?? "").trim(), String(args[0]?.projectDir ?? "").trim());
      case "opencodeCommandWrite":
        return writeCommandFile(
          String(args[0]?.scope ?? "").trim(),
          String(args[0]?.projectDir ?? "").trim(),
          args[0]?.command ?? {},
        );
      case "opencodeCommandDelete":
        return deleteCommandFile(
          String(args[0]?.scope ?? "").trim(),
          String(args[0]?.projectDir ?? "").trim(),
          String(args[0]?.name ?? "").trim(),
        );
      case "readOpencodeConfig":
        return readOpencodeConfig(String(args[0] ?? "").trim(), String(args[1] ?? "").trim());
      case "writeOpencodeConfig":
        return writeOpencodeConfig(
          String(args[0] ?? "").trim(),
          String(args[1] ?? "").trim(),
          String(args[2] ?? ""),
        );
      default:
        return NOT_HANDLED;
    }
  };
}
