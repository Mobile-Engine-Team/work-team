import assert from "node:assert/strict";
import test from "node:test";

import {
  normalizeShellStorageEntries,
  normalizeShellStorageEntry,
} from "./shell-storage-migration.mjs";

test("parses legacy file:// localStorage entries and drops non-string pairs", () => {
  assert.deepEqual(
    normalizeShellStorageEntries(JSON.stringify([
      ["openwork.server.token", "secret"],
      ["openwork.preferences", "{}"],
      ["bad", 1],
      ["one-item"],
      null,
    ])),
    [
      ["openwork.server.token", "secret"],
      ["openwork.preferences", "{}"],
    ],
  );
});

test("rejects malformed snapshots instead of seeding partial data", () => {
  assert.equal(normalizeShellStorageEntries(""), null);
  assert.equal(normalizeShellStorageEntries("not json"), null);
  assert.equal(normalizeShellStorageEntries('{"a":"b"}'), null);
  assert.deepEqual(normalizeShellStorageEntries("[]"), []);
});

test("normalizeShellStorageEntry keeps the preload filter identical", () => {
  assert.deepEqual(normalizeShellStorageEntry(["k", "v"]), ["k", "v"]);
  assert.equal(normalizeShellStorageEntry(["k", 1]), null);
  assert.equal(normalizeShellStorageEntry("k"), null);
});
