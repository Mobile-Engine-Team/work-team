import { expect, test } from "bun:test";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";
import { t } from "@/i18n";
import { ensurePromptAgentRegistered } from "./session-route-session-utils";

test("计划能力缺失时报告模式不可用，不替换为默认执行", async () => {
  let reloads = 0;
  const client = createOpencodeClient({ baseUrl: "http://127.0.0.1:1", fetch: async () => Response.json([{ name: "build" }]) });
  await expect(ensurePromptAgentRegistered({ client, agentId: "plan", reloadEngine: async () => { reloads += 1; } })).rejects.toThrow(t("session.error_mode_not_registered"));
  expect(reloads).toBe(1);
});

test("已注册的执行角色无需重载", async () => {
  const client = createOpencodeClient({ baseUrl: "http://127.0.0.1:1", fetch: async () => Response.json([{ name: "build" }]) });
  await ensurePromptAgentRegistered({ client, agentId: "build", reloadEngine: async () => { throw new Error("不应重载"); } });
});
