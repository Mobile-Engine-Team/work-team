import assert from "node:assert/strict";
import test from "node:test";

test("published preset verifier accepts the checked-in release set", async () => {
  const messages = [];
  const previousLog = console.log;
  console.log = (...args) => {
    messages.push(args.join(" "));
  };
  try {
    await import(`./verify-p0-presets.mjs?test=${Date.now()}`);
  } finally {
    console.log = previousLog;
  }

  assert.equal(messages.length, 1);
  const result = JSON.parse(messages[0]);
  assert.equal(result.ok, true);
  assert.equal(result.counts.totalSkills > 0, true);
  assert.equal(result.counts.icons > 0, true);
});
