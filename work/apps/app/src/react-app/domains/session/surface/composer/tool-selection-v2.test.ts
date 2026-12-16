import { createServer } from "node:http";
import { beforeAll, afterAll, expect, test } from "bun:test";
import { createClient } from "@/app/lib/opencode";
import { syncSessionToolSelectionPermissions } from "./tool-selection-permissions";
let contract = "mc";
const requests: Array<{ path: string; body: unknown }> = [];
const server = createServer(async (req, res) => {
  const path = req.url?.split("?")[0] ?? "/";
  const send = (value: unknown, status = 200) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(value)); };
  if (path === "/sandbox/status") {
    if (contract === "legacy") return send(null, 404);
    if (contract === "broken") return send(null, 503);
    return send({ instanceId: "i", supported: true, enabled: false, effective: false, connection: { state: "unavailable", epoch: 0 }, exceptions: [] });
  }
  if (req.method === "GET") return send({ id: "ses_one", permission: [] });
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push({ path, body: JSON.parse(body) });
  send({ id: "ses_one" });
});
let serverUrl = "";
beforeAll(async () => {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试HTTP服务未监听");
  serverUrl = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
});
function rig() {
  requests.length = 0;
  const client = createClient(serverUrl);
  const input = { client, sessionId: "ses_one", connectedIds: ["mail", "calendar"], selectedIds: ["calendar"] };
  return { client, input };
}
test("v2工具选择随prompt提交，不再PATCH session权限", async () => {
  contract = "mc";
  const { client, input } = rig();
  await syncSessionToolSelectionPermissions(input);
  expect(requests).toHaveLength(0);
  await client.session.promptAsync({ sessionID: "ses_one", parts: [{ type: "text", text: "fixture" }] });
  expect(requests[0]?.path).toBe("/session/ses_one/prompt_async");
  expect(requests[0]?.body).toMatchObject({ tools: { "mail_*": false, "calendar_*": true, websearch: false } });
});
test("prompt已有deny不能被选择allow覆盖", async () => {
  contract = "mc";
  const { client, input } = rig();
  await syncSessionToolSelectionPermissions(input);
  await client.session.promptAsync({ sessionID: "ses_one", tools: { "calendar_*": false }, parts: [] });
  expect(requests[0]?.body).toMatchObject({ tools: { "calendar_*": false } });
});
test("命令不支持工具变更时阻断，不静默放行", async () => {
  contract = "mc";
  const { input } = rig();
  await expect(syncSessionToolSelectionPermissions({ ...input, command: true })).rejects.toThrow("命令");
  expect(requests).toHaveLength(0);
});
test("旧引擎继续原权限更新", async () => {
  contract = "legacy";
  const { input } = rig();
  await syncSessionToolSelectionPermissions(input);
  expect(requests[0]?.path).toBe("/session/ses_one");
  expect(requests[0]?.body).toHaveProperty("permission");
});
test("合同检测异常不降级为旧合同", async () => {
  contract = "broken";
  const { input } = rig();
  await expect(syncSessionToolSelectionPermissions(input)).rejects.toThrow("503");
  expect(requests).toHaveLength(0);
});
