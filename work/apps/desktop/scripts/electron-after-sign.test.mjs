import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const { notarizeMacAppBundle, parseNotaryStatus, parseSubmissionId } = require("./electron-after-sign.cjs");

const SUBMISSION_ID = "bc29bc76-984f-4efc-8af2-fe4cfb7fd615";

const SUBMIT_OUTPUT = [
  "Conducting pre-submission checks for MobileWork-UAT-notary.zip and initiating connection to the Apple notary service...",
  "Submission ID received",
  `  id: ${SUBMISSION_ID}`,
  "Successfully uploaded file",
  `  path: /tmp/openwork-electron-notary-abc/MobileWork-UAT-notary.zip`,
  "Waiting for processing to complete.",
  "Current status: In Progress.................Processing complete",
  `  id: ${SUBMISSION_ID}`,
  "  status: Accepted",
].join("\n");

function makeFakeSpawn({ infoStatus = "Accepted", infoExit = 0, stapleStatuses = [0], validateStatuses = [0] } = {}) {
  const calls = [];
  let stapleAttempt = 0;
  let validateAttempt = 0;
  const spawnImpl = (command, args, options) => {
    const tool = args[0];
    calls.push({ command, args, options, tool });
    if (tool === "notarytool") {
      if (args.includes("wait")) return { status: 0, stdout: "status: Accepted", stderr: "" };
      if (args.includes("submit")) return { status: 0, stdout: SUBMIT_OUTPUT, stderr: "" };
      if (args.includes("info")) {
        return { status: infoExit, stdout: `  id: ${SUBMISSION_ID}\n  status: ${infoStatus}`, stderr: "" };
      }
      if (args.includes("log")) return { status: 0, stdout: '{"issues":[…]}', stderr: "" };
    }
    if (tool === "stapler") {
      if (args.includes("staple")) {
        const status = stapleStatuses[Math.min(stapleAttempt, stapleStatuses.length - 1)];
        stapleAttempt += 1;
        return { status, stdout: "", stderr: status === 0 ? "" : 'CloudKit query failed due to "Record not found"' };
      }
      if (args.includes("validate")) {
        const status = validateStatuses[Math.min(validateAttempt, validateStatuses.length - 1)];
        validateAttempt += 1;
        return {
          status,
          stdout: status === 0 ? "The validate action worked!" : "",
          stderr: status === 0 ? "" : "The network connection was lost.",
        };
      }
    }
    throw new Error(`unexpected spawn: ${command} ${args.join(" ")}`);
  };
  return { spawnImpl, calls };
}

const BASE = {
  appPath: "/dist/MobileWork-UAT.app",
  notaryZipPath: "/tmp/MobileWork-UAT-notary.zip",
  keyPath: "/tmp/AuthKey.p8",
  keyId: "KEYID123",
  issuer: "ISSUER-456",
};

test("parseSubmissionId extracts the uuid from --wait output", () => {
  assert.equal(parseSubmissionId(SUBMIT_OUTPUT), SUBMISSION_ID);
  assert.equal(parseSubmissionId("no id here\n  status: Accepted"), null);
  assert.equal(parseSubmissionId(""), null);
});

test("parseNotaryStatus extracts the status line", () => {
  assert.equal(parseNotaryStatus(`  id: ${SUBMISSION_ID}\n  status: Accepted`), "Accepted");
  assert.equal(parseNotaryStatus("  status: Invalid"), "Invalid");
  assert.equal(parseNotaryStatus("  status: In Progress"), "In Progress");
  assert.equal(parseNotaryStatus("nothing to see"), null);
});

test("notarizeMacAppBundle runs submit → wait → info(status assert) → staple → validate", async () => {
  const { spawnImpl, calls } = makeFakeSpawn();
  const logs = [];
  await notarizeMacAppBundle({ ...BASE, spawnImpl, sleepImpl: () => {}, log: (line) => logs.push(line) });

  assert.deepEqual(
    calls.map((call) => `${call.args[0]}:${call.args[1]}`),
    ["notarytool:submit", "notarytool:wait", "notarytool:info", "stapler:staple", "stapler:validate"],
  );
  assert.ok(calls[0].args.includes("--no-wait"));
  assert.ok(calls[1].args.includes(SUBMISSION_ID));
  assert.match(logs[0], new RegExp(`Accepted \\(submission ${SUBMISSION_ID}\\)`));
});

test("notarizeMacAppBundle fails fast on Invalid status, dumps the notary log and names the submission", async () => {
  const { spawnImpl, calls } = makeFakeSpawn({ infoStatus: "Invalid" });
  const logs = [];
  await assert.rejects(
    () => notarizeMacAppBundle({ ...BASE, spawnImpl, sleepImpl: () => {}, log: (line) => logs.push(line) }),
    (error) => {
      assert.match(error.message, /status "Invalid"/);
      assert.match(error.message, new RegExp(SUBMISSION_ID));
      assert.match(error.message, /xcrun notarytool log/);
      return true;
    },
  );
  const logCall = calls.find((call) => call.args.includes("log"));
  assert.ok(logCall, "notarytool log must be dumped on failure");
  assert.equal(logCall.options.stdio, "inherit");
  assert.equal(calls.filter((call) => call.args.includes("stapler")).length, 0, "no stapling after Invalid");
});

test("notarizeMacAppBundle retries stapler on CloudKit ticket propagation lag", async () => {
  const { spawnImpl, calls } = makeFakeSpawn({ stapleStatuses: [65, 0] });
  const sleeps = [];
  const logs = [];
  await notarizeMacAppBundle({ ...BASE, spawnImpl, sleepImpl: (ms) => sleeps.push(ms), log: (line) => logs.push(line) });

  assert.deepEqual(sleeps, [30_000]);
  assert.equal(calls.filter((call) => call.args.includes("staple")).length, 2);
  assert.ok(calls.at(-1).args.includes("validate"));
  assert.match(logs.find((line) => line.includes("propagation")), /attempt 1\/5/);
});

test("notarizeMacAppBundle retries stapler validate when the ticket lookup loses its connection", async () => {
  const { spawnImpl, calls } = makeFakeSpawn({ validateStatuses: [68, 0] });
  const sleeps = [];
  const logs = [];
  await notarizeMacAppBundle({ ...BASE, spawnImpl, sleepImpl: (ms) => sleeps.push(ms), log: (line) => logs.push(line) });

  assert.deepEqual(sleeps, [30_000]);
  assert.equal(calls.filter((call) => call.args.includes("staple")).length, 2, "staple+validate unit is retried");
  assert.equal(calls.filter((call) => call.args.includes("validate")).length, 2);
  const retryLog = logs.find((line) => line.includes("stapler validate failed"));
  assert.match(retryLog, /attempt 1\/5/);
  assert.match(retryLog, /network connection was lost/);
});

test("notarizeMacAppBundle gives up after the bounded staple retries", async () => {
  const { spawnImpl } = makeFakeSpawn({ stapleStatuses: [65, 65, 65] });
  const sleeps = [];
  await assert.rejects(
    () => notarizeMacAppBundle({ ...BASE, spawnImpl, sleepImpl: (ms) => sleeps.push(ms), log: () => {} }),
    (error) => {
      assert.match(error.message, /stapler staple failed with status 65/);
      assert.match(error.message, /Record not found/);
      return true;
    },
  );
  assert.deepEqual(sleeps, [30_000, 60_000, 90_000, 120_000], "waits between the 5 attempts only");
});

test("notarizeMacAppBundle gives up after the bounded validate retries", async () => {
  const { spawnImpl, calls } = makeFakeSpawn({ validateStatuses: [68] });
  const sleeps = [];
  await assert.rejects(
    () => notarizeMacAppBundle({ ...BASE, spawnImpl, sleepImpl: (ms) => sleeps.push(ms), log: () => {} }),
    (error) => {
      assert.match(error.message, /stapler validate failed with status 68/);
      assert.match(error.message, /network connection was lost/);
      return true;
    },
  );
  assert.deepEqual(sleeps, [30_000, 60_000, 90_000, 120_000]);
  assert.equal(calls.filter((call) => call.args.includes("validate")).length, 5);
});

test("notarizeMacAppBundle surfaces submit failures and unparseable submission ids", async () => {
  const failingSubmit = () => ({ status: 69, stdout: "", stderr: "Error connecting to Apple services" });
  await assert.rejects(
    () => notarizeMacAppBundle({ ...BASE, spawnImpl: failingSubmit, sleepImpl: () => {}, log: () => {} }),
    /notarytool submit failed with status 69: Error connecting to Apple services/,
  );

  const noIdSubmit = () => ({ status: 0, stdout: "current status: Accepted", stderr: "" });
  await assert.rejects(
    () => notarizeMacAppBundle({ ...BASE, spawnImpl: noIdSubmit, sleepImpl: () => {}, log: () => {} }),
    /could not parse notary submission id/,
  );
});
