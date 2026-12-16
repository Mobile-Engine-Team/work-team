import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  bridgeMethodsFromSource,
  electronHandlersFromSources,
  missingBridgeMethods,
  registeredCaseModuleSpecifiers,
} from "./check-electron-bridge.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptsDir, "..");
const repoRoot = resolve(desktopRoot, "../..");

test("collects handlers from main and only registered IPC case modules", () => {
  const sources = new Map([
    ["./workspace-cases.mjs", 'switch (command) { case "workspaceBootstrap": return true; }'],
    ["./unused-cases.mjs", 'switch (command) { case "unusedHandler": return true; }'],
  ]);
  const handlers = electronHandlersFromSources({
    electronMainSource: 'switch (command) { case "inlineHandler": return true; }',
    electronIpcIndexSource: [
      'import { createWorkspaceCases } from "./workspace-cases.mjs";',
      'import { createUnusedCases } from "./unused-cases.mjs";',
      "const clusters = [createWorkspaceCases({})];",
    ].join("\n"),
    readCaseModule: (specifier) => sources.get(specifier),
  });
  assert.deepEqual([...handlers].sort(), ["inlineHandler", "workspaceBootstrap"]);
});

test("fails closed when the registered cluster graph cannot be resolved", () => {
  assert.throws(
    () => registeredCaseModuleSpecifiers("const clusters = [];"),
    /cluster list is empty/,
  );
  assert.throws(
    () => registeredCaseModuleSpecifiers("const clusters = [createMissingCases({})];"),
    /has no static import: createMissingCases/,
  );
  assert.throws(
    () => registeredCaseModuleSpecifiers("const unrelated = [];"),
    /Could not find registered desktop IPC clusters/,
  );
  assert.throws(
    () => bridgeMethodsFromSource("export const desktopBridge = {};", "fixture"),
    /Could not find desktopBridge export destructure in fixture/,
  );
});

test("the current renderer bridge is covered by the registered Electron dispatch", () => {
  const electronIpcIndexPath = resolve(desktopRoot, "electron/ipc/index.mjs");
  const missing = missingBridgeMethods({
    desktopBridgeSource: readFileSync(
      resolve(repoRoot, "apps/app/src/app/lib/desktop.ts"),
      "utf8",
    ),
    electronMainSource: readFileSync(resolve(desktopRoot, "electron/main.mjs"), "utf8"),
    electronIpcIndexSource: readFileSync(electronIpcIndexPath, "utf8"),
    readCaseModule: (specifier) => readFileSync(
      resolve(dirname(electronIpcIndexPath), specifier),
      "utf8",
    ),
  });
  assert.deepEqual(missing, []);
});

test("the CLI checks the current tree through the split IPC graph", async () => {
  const scriptPath = resolve(scriptsDir, "check-electron-bridge.mjs");
  const previousArgv1 = process.argv[1];
  const previousLog = console.log;
  const messages = [];
  process.argv[1] = scriptPath;
  console.log = (message) => messages.push(message);
  try {
    await import(`./check-electron-bridge.mjs?cli-test=${Date.now()}`);
  } finally {
    process.argv[1] = previousArgv1;
    console.log = previousLog;
  }
  const desktopBridgePath = resolve(repoRoot, "apps/app/src/app/lib/desktop.ts");
  const methodCount = bridgeMethodsFromSource(
    readFileSync(desktopBridgePath, "utf8"),
    desktopBridgePath,
  ).length;
  assert.deepEqual(messages, [`Electron desktop bridge covers ${methodCount} renderer methods.`]);
});

test("does not start or expose mobile remote control", () => {
  const mainSource = readFileSync(resolve(desktopRoot, "electron/main.mjs"), "utf8");
  const preloadSource = readFileSync(resolve(desktopRoot, "electron/preload.mjs"), "utf8");
  assert.doesNotMatch(
    mainSource,
    /createRemoteControlService|provisionRemoteControlCredential|registerRemoteControlIpc|remoteControlService/,
  );
  assert.doesNotMatch(
    preloadSource,
    /remoteControl|remoteSkills|mobilework:remote-control|mobilework:remote-skills/,
  );
});
