import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createManagedOpencodeServer } from "../../apps/server/src/managed-opencode";

process.env.MOBILEWORK_MC_SDK_ENTRY = resolve(import.meta.dir, "serve.ts");
const directory = resolve(import.meta.dir, "../../outputs/mc-sdk-chat-workspace");
const isolatedHome = resolve(import.meta.dir, "../../outputs/mc-sdk-chat-home");
await mkdir(directory, { recursive: true });
await mkdir(isolatedHome, { recursive: true });
const engine = await createManagedOpencodeServer({
  cwd: directory, timeoutMs: 60_000,
  env: {
    HOME: isolatedHome, USERPROFILE: isolatedHome,
    XDG_DATA_HOME: resolve(isolatedHome, "data"),
    XDG_CONFIG_HOME: resolve(isolatedHome, "config"),
    XDG_CACHE_HOME: resolve(isolatedHome, "cache"),
    XDG_STATE_HOME: resolve(isolatedHome, "state"),
    MOBILE_CODER_CONFIG: process.env.MC_CHAT_CONFIG ?? resolve(import.meta.dir, "../../outputs/mc-sdk-chat-model.json"),
  },
});
try {
  process.env.MC_BASE_URL = engine.url;
  process.env.MC_USERNAME = engine.username;
  process.env.MC_PASSWORD = engine.password;
  process.env.MC_DIRECTORY = directory;
  await import("./probe");
} finally {
  await engine.close();
}
