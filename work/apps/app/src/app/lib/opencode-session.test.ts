import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createOpencodeClient } from "@opencode-ai/sdk/v2/client";

import {
  compactSession,
  buildSessionCommandRequest,
  runSessionCommand,
  shellInSession,
  type SessionCommandClient,
} from "./opencode-session";

describe("buildSessionCommandRequest", () => {
  test("完整转发命令、Agent、Model 与 Variant", () => {
    expect(buildSessionCommandRequest({
      sessionID: "session-1",
      messageID: "msg_command",
      command: "tender-archive-acceptance",
      arguments: "/input /workspace",
      agent: "tender-archive-acceptance",
      model: { providerID: "tencent-token-plan", modelID: "glm-5.1" },
      variant: "high",
    })).toEqual({
      sessionID: "session-1",
      messageID: "msg_command",
      command: "tender-archive-acceptance",
      arguments: "/input /workspace",
      agent: "tender-archive-acceptance",
      model: "tencent-token-plan/glm-5.1",
      variant: "high",
    });
  });

  test("空 Agent、Model 与 Variant 不进入请求", () => {
    expect(buildSessionCommandRequest({
      sessionID: "session-2",
      command: "commit",
      arguments: "全部改动",
      agent: "  ",
      model: null,
      variant: null,
    })).toEqual({
      sessionID: "session-2",
      command: "commit",
      arguments: "全部改动",
    });

    expect(buildSessionCommandRequest({
      sessionID: "session-2",
      command: "commit",
      arguments: "全部改动",
      model: { providerID: "tencent-token-plan", modelID: "  " },
    })).toEqual({
      sessionID: "session-2",
      command: "commit",
      arguments: "全部改动",
    });
  });
});

test("shell 请求保留所选角色与模型，并返回引擎用户消息身份", async () => {
  const bodies: unknown[] = [];
  const client = createOpencodeClient({
    baseUrl: "http://127.0.0.1:1",
    fetch: async (input) => {
      const request = input instanceof Request ? input : new Request(input);
      bodies.push(await request.json());
      return Response.json({ info: { role: "assistant", id: "msg_reply", parentID: "msg_shell" }, parts: [] });
    },
  });
  expect(await shellInSession(client, "ses_shell", "pwd", { agent: "plan", model: { providerID: "p", modelID: "m" } })).toBe("msg_shell");
  expect(bodies).toEqual([{ agent: "plan", model: { providerID: "p", modelID: "m" }, command: "pwd" }]);
});

describe("runSessionCommand", () => {
  test("调用统一请求并传播 SDK 错误", async () => {
    const calls: unknown[] = [];
    const successClient: SessionCommandClient = {
      session: {
        command: async (request) => {
          calls.push(request);
          return { data: {} };
        },
      },
    };
    await runSessionCommand(successClient, {
      sessionID: "session-3",
      command: "review",
      arguments: "",
      agent: "lead",
      model: { providerID: "provider", modelID: "model" },
      variant: null,
    });
    expect(calls).toEqual([{
      sessionID: "session-3",
      command: "review",
      arguments: "",
      agent: "lead",
      model: "provider/model",
    }]);

    const failedClient: SessionCommandClient = {
      session: {
        command: async () => ({ error: "command failed" }),
      },
    };
    await expect(runSessionCommand(failedClient, {
      sessionID: "session-4",
      command: "review",
      arguments: "",
    })).rejects.toThrow("command failed");
  });

  test("首发与续发命令共享统一执行器并传入各自选择上下文", () => {
    const controllerSource = readFileSync(
      new URL(
        "../../react-app/domains/session/chat/session-send-controller.ts",
        import.meta.url,
      ),
      "utf8",
    );

    const commandCalls = controllerSource.match(
      /await runSessionCommand\([\s\S]*?\n\s+\}\);/g,
    );
    expect(commandCalls).toHaveLength(2);
    expect(controllerSource).toContain("agent: selectedSessionAgent");
    expect(controllerSource).toContain("model: selectedSessionModel");
    expect(controllerSource).toContain("agent: prepared.agentForSend");
    expect(controllerSource).toContain("model: prepared.model");
    expect(commandCalls?.every((call) => call.includes("variant: modelVariantValue"))).toBeTrue();
  });
});

describe("compactSession", () => {
  test("手动压缩调用摘要端点，携带实际目录与 auto=false，不发送普通 prompt", async () => {
    const requests: Array<{ path: string; directory: string | null; body: unknown }> = [];
    const client = createOpencodeClient({
      baseUrl: "http://127.0.0.1:1",
      fetch: async (input) => {
        const request = input instanceof Request ? input : new Request(input);
        const url = new URL(request.url);
        requests.push({ path: url.pathname, directory: url.searchParams.get("directory"), body: await request.json() });
        return new Response("true", { headers: { "Content-Type": "application/json" } });
      },
    });
    await compactSession(client, "ses_manual", { providerID: "mw-auto", modelID: "auto" }, { directory: "C:/tasks/actual" });
    expect(requests).toEqual([{
      path: "/session/ses_manual/summarize", directory: "C:/tasks/actual",
      body: { providerID: "mw-auto", modelID: "auto", auto: false },
    }]);
  });
  test("摘要接口失败必须报告失败", async () => {
    const client = createOpencodeClient({
      baseUrl: "http://127.0.0.1:1",
      fetch: async () => new Response(JSON.stringify({ name: "UnknownError", data: { message: "summary failed" } }),
        { status: 500, headers: { "Content-Type": "application/json" } }),
    });
    await expect(compactSession(client, "ses_manual", { providerID: "p", modelID: "m" })).rejects.toThrow();
  });
});
