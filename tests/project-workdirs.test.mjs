import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { projectWorkdirs } from "../packages/multica-host/project-workdirs.js";

async function profile(t) {
  const dir = await mkdtemp(join(tmpdir(), "mw-project-workdir-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return projectWorkdirs(dir);
}

test("本机工作目录按账号与项目隔离，可改可清", async (t) => {
  const store = await profile(t);
  assert.equal((await store.get("user-a", "project-1")).path, "");
  assert.equal((await store.set("user-a", "project-1", "C:\\code\\a")).path, "C:\\code\\a");
  assert.equal((await store.set("user-a", "project-2", "/tmp/b")).path, "/tmp/b");
  assert.equal((await store.set("user-b", "project-1", "/home/b/a")).path, "/home/b/a");
  assert.equal((await store.get("user-a", "project-1")).path, "C:\\code\\a");
  assert.equal((await store.get("user-a", "project-2")).path, "/tmp/b");
  assert.equal((await store.get("user-b", "project-1")).path, "/home/b/a");
  assert.equal((await store.set("user-a", "project-1", "D:\\other")).path, "D:\\other");
  assert.equal((await store.get("user-a", "project-1")).path, "D:\\other");
  assert.equal((await store.set("user-a", "project-1", "")).path, "");
  assert.equal((await store.get("user-a", "project-1")).path, "");
  assert.equal((await store.get("user-a", "project-2")).path, "/tmp/b");
});
