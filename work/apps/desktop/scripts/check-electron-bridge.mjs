import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(__dirname, "..");
const repoRoot = resolve(desktopRoot, "../..");

const desktopBridgePath = resolve(repoRoot, "apps/app/src/app/lib/desktop.ts");
const electronMainPath = resolve(desktopRoot, "electron/main.mjs");
const electronIpcIndexPath = resolve(desktopRoot, "electron/ipc/index.mjs");

const clientOnlyBridgeMethods = new Set([
  // Pure helper implemented in apps/app/src/app/lib/desktop.ts and
  // intentionally satisfied inside the renderer proxy, not over Electron IPC.
  "resolveWorkspaceListSelectedId",
]);

export function bridgeMethodsFromSource(source, sourceLabel = "desktop bridge source") {
  const destructure = source.match(/const\s*\{([\s\S]*?)\}\s*=\s*desktopBridge;/);
  if (!destructure?.[1]) {
    throw new Error(`Could not find desktopBridge export destructure in ${sourceLabel}`);
  }
  return destructure[1]
    .split(/\r?\n/)
    .map((line) => line.replace(/\/\/.*$/, "").trim().replace(/,$/, ""))
    .filter(Boolean)
    .filter((name) => !clientOnlyBridgeMethods.has(name));
}

export function caseLabelsFromSource(source) {
  return Array.from(source.matchAll(/case\s+"([^"]+)"\s*:/g)).map((match) => match[1]);
}

export function registeredCaseModuleSpecifiers(indexSource) {
  const clusters = indexSource.match(/const\s+clusters\s*=\s*\[([\s\S]*?)\]\s*;/);
  if (!clusters) {
    throw new Error("Could not find registered desktop IPC clusters");
  }
  const importedFactories = new Map(
    Array.from(
      indexSource.matchAll(
        /import\s+\{\s*(create[A-Za-z0-9_$]+Cases)\s*\}\s+from\s+"(\.\/[^"\n]+\.mjs)"\s*;/g,
      ),
    ).map((match) => [match[1], match[2]]),
  );
  const registeredFactories = Array.from(
    clusters[1].matchAll(/\b(create[A-Za-z0-9_$]+Cases)\s*\(/g),
  ).map((match) => match[1]);
  if (registeredFactories.length === 0) {
    throw new Error("Desktop IPC cluster list is empty");
  }
  return registeredFactories.map((factory) => {
    const specifier = importedFactories.get(factory);
    if (!specifier) {
      throw new Error(`Registered desktop IPC cluster has no static import: ${factory}`);
    }
    return specifier;
  });
}

export function electronHandlersFromSources({
  electronMainSource,
  electronIpcIndexSource,
  readCaseModule,
}) {
  const handlers = new Set(caseLabelsFromSource(electronMainSource));
  for (const specifier of registeredCaseModuleSpecifiers(electronIpcIndexSource)) {
    for (const handler of caseLabelsFromSource(readCaseModule(specifier))) {
      handlers.add(handler);
    }
  }
  return handlers;
}

export function missingBridgeMethods({
  desktopBridgeSource,
  electronMainSource,
  electronIpcIndexSource,
  readCaseModule,
  sourceLabel = "desktop bridge source",
}) {
  const bridgeMethods = bridgeMethodsFromSource(desktopBridgeSource, sourceLabel);
  const handlers = electronHandlersFromSources({
    electronMainSource,
    electronIpcIndexSource,
    readCaseModule,
  });
  return bridgeMethods.filter((name) => !handlers.has(name));
}

function main() {
  const desktopBridgeSource = readFileSync(desktopBridgePath, "utf8");
  const electronMainSource = readFileSync(electronMainPath, "utf8");
  const electronIpcIndexSource = readFileSync(electronIpcIndexPath, "utf8");
  const missing = missingBridgeMethods({
    desktopBridgeSource,
    electronMainSource,
    electronIpcIndexSource,
    readCaseModule: (specifier) => readFileSync(
      resolve(dirname(electronIpcIndexPath), specifier),
      "utf8",
    ),
    sourceLabel: desktopBridgePath,
  });
  if (missing.length > 0) {
    console.error("Electron desktop bridge is missing IPC handlers:");
    for (const name of missing) console.error(`- ${name}`);
    process.exitCode = 1;
    return;
  }
  const bridgeMethods = bridgeMethodsFromSource(desktopBridgeSource, desktopBridgePath);
  console.log(`Electron desktop bridge covers ${bridgeMethods.length} renderer methods.`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
