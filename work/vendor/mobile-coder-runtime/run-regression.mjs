import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { repo, evidence } from "./system-context.mjs";

const suites = [
  { id: "server-unit", cwd: "apps/server", command: "bun", args: ["test", "src/"], timeoutMs: 900_000 },
  { id: "app-unit", cwd: "apps/app", command: "bun", args: ["test"], timeoutMs: 900_000 },
  { id: "desktop-unit", cwd: "apps/desktop", command: process.execPath, args: ["--test", "--test-concurrency=1"], timeoutMs: 900_000 },
  { id: "app-types", cwd: "vendor/mobile-coder-runtime", command: process.execPath, args: ["check-types.mjs"], timeoutMs: 300_000 },
  { id: "mc-sdk-host", cwd: "vendor/mobile-coder-runtime", command: process.execPath, args: ["--test", "sandbox-host.test.mjs", "sandbox-paths.test.mjs", "sandbox-approval-log.test.mjs"], timeoutMs: 900_000 },
];
await mkdir(evidence, { recursive: true });
const selected = process.argv[2];
const results = [];
for (const suite of suites.filter(s => !selected || selected === s.id)) {
  const scope = resolve(evidence, suite.id);
  const home = resolve(scope, "home");
  const tmp = resolve(scope, "tmp");
  await mkdir(home, { recursive: true });
  await mkdir(tmp, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, TEMP: tmp, TMP: tmp, XDG_DATA_HOME: resolve(scope, "data"), XDG_CONFIG_HOME: resolve(scope, "config"), XDG_CACHE_HOME: resolve(scope, "cache"), XDG_STATE_HOME: resolve(scope, "state") };
  for (const name of ["MOBILEWORK_MC_SDK_ENTRY", "MOBILEWORK_SERVER_CONFIG", "MOBILE_CODER_CONFIG", "MOBILE_CODER_CONFIG_CONTENT"]) delete env[name];
  let output = "";
  const started = Date.now();
  console.log(`START ${suite.id}`);
  const child = spawn(suite.command, suite.args, { cwd: resolve(repo, suite.cwd), env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", chunk => { output += chunk.toString(); });
  child.stderr.on("data", chunk => { output += chunk.toString(); });
  const timer = setTimeout(() => child.kill(), suite.timeoutMs);
  let exit;
  try { exit = await new Promise((ok, fail) => { child.once("error", fail); child.once("exit", (code, signal) => ok({ code, signal })); }); }
  catch (error) { exit = { code: null, error: error.message }; }
  clearTimeout(timer);
  output = output.replace(/(Bearer|Basic)\s+[A-Za-z0-9._~+\/-]+=*/g, "$1 <REDACTED>");
  await writeFile(resolve(scope, "output.log"), output);
  const summary = output.split(/\r?\n/).filter(line => /^(?:ℹ (?:tests|suites|pass|fail|cancelled|skipped|duration)|# (?:tests|suites|pass|fail|cancelled|skipped)|\s*\d+ (?:pass|fail|skip)|Ran \d+|\(fail\)|✖)/.test(line));
  const result = { id: suite.id, command: [suite.command, ...suite.args], cwd: suite.cwd, exit, durationMs: Date.now() - started, summary, evidence: resolve(scope, "output.log"), interpretation: "代码/夹具回归；不代表当前新引擎桌面功能已通过" };
  results.push(result);
  await writeFile(resolve(evidence, selected ? `${selected}-suite.json` : "code-regression.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(result));
}
