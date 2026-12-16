import assert from "node:assert/strict";
import { resolve } from "node:path";

// 走桌面正在使用的服务端、鉴权与工作区代理，复用同一份真实对话断言。
const root = resolve(import.meta.dir, "../../outputs/mc-sdk-desktop");
const server = await Bun.file(resolve(root, "electron/openwork-server-state.json")).json();
const tokens = await Bun.file(resolve(root, "electron/openwork-server-tokens.json")).json();
const workspace = resolve(root, "workspace").replaceAll("\\", "/").toLowerCase();
const port = server.workspacePorts[workspace];
const token = tokens.workspaces[workspace]?.ownerToken;
assert(port && token, "Start pnpm dev:mc-sdk before checking its desktop connection");
process.env.MC_BASE_URL = `http://127.0.0.1:${port}/workspace/ws_mc_sdk_chat/opencode`;
process.env.MC_OWNER_TOKEN = token;
process.env.MC_MODEL = "MiniMax----MiniMax-M3/MiniMax-M3";
process.env.MC_REPORT_FILE = resolve(root, "desktop-chat-result.json");
await import("./probe");
