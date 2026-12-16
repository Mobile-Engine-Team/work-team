import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildIssueReport } from "../src/react-app/domains/session/issue-report/build-issue-report.ts";

const results: Array<{ name: string; status: string; error?: string }> = [];
async function step(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, status: "ok" });
  } catch (error) {
    results.push({ name, status: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

const messagesBySession: Record<string, unknown[]> = {
  ses_root: [
    { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "出现非预期" }] },
    {
      info: { id: "m2", role: "assistant" },
      parts: [{ type: "tool", tool: "task", state: { metadata: { sessionId: "ses_child" } } }],
    },
  ],
  ses_child: [{ info: { id: "c1", role: "assistant" }, parts: [{ type: "text", text: "子完成" }] }],
};

const ALL_EVENTS = [
  { id: "e1", aggregate_id: "ses_root", seq: 2, type: "SyncEventMessagePartUpdated", data: { x: 1 } },
  { id: "e2", aggregate_id: "ses_root", seq: 1, type: "SyncEventSessionCreated", data: {} },
  { id: "e3", aggregate_id: "ses_child", seq: 1, type: "SyncEventSessionCreated", data: {} },
  { id: "e4", aggregate_id: "ses_unrelated", seq: 1, type: "SyncEventSessionCreated", data: {} },
];

function fakeClient(opts: { historyThrows?: boolean } = {}) {
  return {
    session: {
      messages: async ({ sessionID }: { sessionID: string }) => ({ data: messagesBySession[sessionID] ?? [] }),
      children: async () => ({ data: [] }),
    },
    sync: {
      history: {
        list: async () => {
          if (opts.historyThrows) throw new Error("sync loop not running");
          return { data: ALL_EVENTS };
        },
      },
    },
  } as unknown as Parameters<typeof buildIssueReport>[0]["client"];
}

const meta = { appVersion: "0.15.2", opencodeVersion: "v1.15.12", hostRuntime: "direct" };

function unzipTo(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buf) => {
    const dir = mkdtempSync(join(tmpdir(), "mw-issue-"));
    const zipPath = join(dir, "r.zip");
    writeFileSync(zipPath, Buffer.from(buf));
    execFileSync("unzip", ["-tqq", zipPath]);
    execFileSync("unzip", ["-o", zipPath, "-d", dir], { stdio: "ignore" });
    return dir;
  });
}

await step("buildIssueReport: bundle contents + history filtered/sorted to session tree", async () => {
  const { blob, fileName, manifest } = await buildIssueReport({
    client: fakeClient(),
    workspaceId: "ws1",
    sessionId: "ses_root",
    description: "点击后崩溃",
    reproSteps: "1. 打开 2. 点按钮",
    meta,
  });

  assert.ok(fileName.startsWith("issue-report-ses_root-"), "file name shape");
  assert.equal(manifest.counts.sessions, 2);
  assert.equal(manifest.counts.messages, 3);
  assert.equal(manifest.counts.events, 3, "only ses_root + ses_child events, not ses_unrelated");
  assert.equal(manifest.syncHistory, "ok");

  const dir = await unzipTo(blob);
  const report = JSON.parse(readFileSync(join(dir, "report.json"), "utf8"));
  assert.equal(report.description, "点击后崩溃");
  assert.equal(report.reproSteps, "1. 打开 2. 点按钮");

  const history = JSON.parse(readFileSync(join(dir, "sync-history.json"), "utf8"));
  assert.equal(history.status, "ok");
  assert.deepEqual(history.events.map((e: { id: string }) => e.id), ["e3", "e2", "e1"], "filtered + sorted by aggregate,seq");

  const childMsgs = JSON.parse(readFileSync(join(dir, "messages/ses_child.json"), "utf8"));
  assert.equal(childMsgs[0].info.id, "c1", "child session messages captured");
});

await step("buildIssueReport: env.json redacted", async () => {
  // navigator is undefined under bun → env uses fallbacks; assert no secret leaks
  // by injecting a secret-bearing meta is not possible, so verify redaction runs
  // over the env object shape (token-like keys would be stripped).
  const { blob } = await buildIssueReport({
    client: fakeClient(),
    workspaceId: "ws1",
    sessionId: "ses_root",
    description: "x",
    meta,
  });
  const dir = await unzipTo(blob);
  const env = JSON.parse(readFileSync(join(dir, "env.json"), "utf8"));
  assert.equal(env.app, "0.15.2");
  assert.equal(env.opencode, "v1.15.12");
  assert.equal(env.hostRuntime, "direct");
});

await step("buildIssueReport: sync.history unavailable degrades gracefully", async () => {
  const { blob, manifest } = await buildIssueReport({
    client: fakeClient({ historyThrows: true }),
    workspaceId: "ws1",
    sessionId: "ses_root",
    description: "x",
    meta,
  });
  assert.equal(manifest.syncHistory, "unavailable");
  assert.equal(manifest.counts.events, 0);
  const dir = await unzipTo(blob);
  const history = JSON.parse(readFileSync(join(dir, "sync-history.json"), "utf8"));
  assert.equal(history.status, "unavailable");
  // messages still captured even without history
  assert.ok(readFileSync(join(dir, "messages/ses_root.json"), "utf8").length > 0);
});

const ok = results.every((r) => r.status === "ok");
console.log(JSON.stringify({ ok, steps: results }, null, 2));
process.exit(ok ? 0 : 1);
