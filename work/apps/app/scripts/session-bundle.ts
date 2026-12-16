import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pullSessionTree } from "../src/react-app/domains/session/bundle/pull-messages.ts";
import { redact, REDACTED } from "../src/react-app/domains/session/bundle/redact.ts";
import { zipBundle } from "../src/react-app/domains/session/bundle/zip-bundle.ts";

const results: Array<{ name: string; status: string; error?: string }> = [];
async function step(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    results.push({ name, status: "ok" });
  } catch (error) {
    results.push({ name, status: "error", error: error instanceof Error ? error.message : String(error) });
  }
}

// ---- redact ----------------------------------------------------------------
await step("redact: secret keys replaced, non-secret preserved, input untouched", () => {
  const input = {
    token: "abc",
    normal: 1,
    nested: { apiKey: "x", keep: "ok", arr: [{ password: "p" }, { label: "fine" }] },
    COS_SECRET_ID: "AKID...",
  };
  const out = redact(input);
  assert.equal(out.token, REDACTED);
  assert.equal(out.COS_SECRET_ID, REDACTED);
  assert.equal(out.nested.apiKey, REDACTED);
  assert.equal(out.nested.keep, "ok");
  assert.equal(out.nested.arr[0].password, REDACTED);
  assert.equal(out.nested.arr[1].label, "fine");
  assert.equal(out.normal, 1);
  assert.equal(input.token, "abc", "input must not be mutated");
});

await step("redact: cycle-safe + extraKeys", () => {
  const cyclic: Record<string, unknown> = { secret: "s", custom: "v" };
  cyclic.self = cyclic;
  const out = redact(cyclic, ["custom"]) as Record<string, unknown>;
  assert.equal(out.secret, REDACTED);
  assert.equal(out.custom, REDACTED);
  assert.equal(out.self, "[Circular]");
});

// ---- zipBundle: integrity via system unzip (incl. a deflated entry) --------
// Uses ASCII names so the assertion is independent of the host unzip's UTF-8
// handling (macOS Info-ZIP ignores the UTF-8 flag); `unzip -t` verifies every
// entry's CRC, which proves our deflate stream is interoperable with real unzip.
await step("zipBundle: valid archive — unzip integrity + content round-trip", () => {
  const bigText = "MobileWork 智能办公平台 ".repeat(400); // compressible → method 8 (deflate)
  return zipBundle([
    { path: "report.json", data: JSON.stringify({ ok: true, n: 42 }) },
    { path: "logs/app.log", data: bigText },
    { path: "bin.dat", data: new Uint8Array([0, 1, 2, 250, 255]) },
  ]).then(async (blob) => {
    const bytes = Buffer.from(await blob.arrayBuffer());
    const dir = mkdtempSync(join(tmpdir(), "mw-bundle-"));
    const zipPath = join(dir, "b.zip");
    writeFileSync(zipPath, bytes);

    execFileSync("unzip", ["-tqq", zipPath]); // throws if any CRC/structure is bad
    execFileSync("unzip", ["-o", zipPath, "-d", dir], { stdio: "ignore" });
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")), { ok: true, n: 42 });
    assert.equal(readFileSync(join(dir, "logs/app.log"), "utf8"), bigText);
    assert.deepEqual([...readFileSync(join(dir, "bin.dat"))], [0, 1, 2, 250, 255]);
  });
});

// ---- zipBundle: UTF-8 filenames at the format level ------------------------
await step("zipBundle: UTF-8 filename flag + raw name bytes (Chinese path)", async () => {
  const name = "assets/附件-决策地图.txt";
  const bytes = new Uint8Array(await (await zipBundle([{ path: name, data: "你好" }])).arrayBuffer());
  const flag = bytes[6] | (bytes[7] << 8); // local header general-purpose flag (offset 6, LE)
  assert.equal(flag & 0x0800, 0x0800, "general-purpose bit 11 (UTF-8) set");
  assert.ok(Buffer.from(bytes).includes(Buffer.from(new TextEncoder().encode(name))), "UTF-8 name bytes present");
});

// ---- pullSessionTree (fake client) -----------------------------------------
await step("pullSessionTree: BFS over children API + task-part subagents", async () => {
  const messagesBySession: Record<string, unknown[]> = {
    root: [
      { info: { id: "m1", role: "user" }, parts: [{ type: "text", text: "hi" }] },
      {
        info: { id: "m2", role: "assistant" },
        parts: [{ type: "tool", tool: "task", state: { metadata: { sessionId: "childA" } } }],
      },
    ],
    childA: [{ info: { id: "a1", role: "assistant" }, parts: [{ type: "text", text: "done A" }] }],
    childB: [{ info: { id: "b1", role: "assistant" }, parts: [{ type: "text", text: "done B" }] }],
  };
  const fakeClient = {
    session: {
      messages: async ({ sessionID }: { sessionID: string }) => ({ data: messagesBySession[sessionID] ?? [] }),
      // childB is reachable ONLY through the children API (no task part for it).
      children: async ({ sessionID }: { sessionID: string }) => ({
        data: sessionID === "root" ? [{ id: "childB" }] : [],
      }),
    },
  };

  const progress: Array<{ sessions: number; messages: number }> = [];
  const tree = await pullSessionTree(
    fakeClient as unknown as Parameters<typeof pullSessionTree>[0],
    "root",
    { onProgress: (p) => progress.push(p) },
  );

  assert.deepEqual(
    tree.map((t) => t.sessionId).sort(),
    ["childA", "childB", "root"],
    "root + both subagent sources discovered",
  );
  assert.equal(tree.reduce((sum, t) => sum + t.messages.length, 0), 4);
  assert.equal(progress.at(-1)?.sessions, 3, "progress reports session count");
});

const ok = results.every((r) => r.status === "ok");
console.log(JSON.stringify({ ok, steps: results }, null, 2));
process.exit(ok ? 0 : 1);
