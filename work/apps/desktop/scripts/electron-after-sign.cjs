// macOS notarization hook for electron-builder (afterSign).
//
// Submit → wait → assert the notary status is Accepted → staple → validate.
// `notarytool wait` can exit 0 even when Apple rejects the submission
// (status Invalid), which used to surface much later as an opaque
// `stapler: Error 65 / CloudKit "Record not found"` (Action run 32802784678).
// The explicit `notarytool info` check fails fast instead and dumps the
// notary log so CI shows the exact rejecting file / rule.
const { spawn, spawnSync } = require("node:child_process");
const { setTimeout: sleep } = require("node:timers/promises");
const { existsSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const computerUseHelperAppName = "OpenWork Computer Use.app";

// `stapler staple` and `stapler validate` both look the notarization ticket up
// in Apple's CloudKit service. That lookup can lag minutes behind an Accepted
// submission, and GitHub macOS runners intermittently lose the connection
// (exit 68, NSURLErrorDomain "The network connection was lost" — observed
// 2026-10-27/28/29 on the mac-x64 release job). Retry the staple+validate unit
// with bounded backoff (~5 minutes total) before failing the build; a genuinely
// missing or invalid ticket still fails every attempt.
const STAPLE_RETRY_DELAYS_MS = [30_000, 60_000, 90_000, 120_000];
const STAPLE_ATTEMPTS = STAPLE_RETRY_DELAYS_MS.length + 1;

// Apple 等待期间不阻塞其他包；中断后等待子进程退出，再由调用方清理钥匙串。
function runNotaryCommand(command, args, { onOutput, ...options } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let stdout = '', stderr = '', error;
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { stdout += chunk; onOutput?.(stdout); });
    child.stderr?.on('data', chunk => { stderr += chunk; onOutput?.(stderr); });
    child.once('error', value => { error = value; });
    child.once('close', status => resolve({ status, stdout, stderr, error }));
  });
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with status ${result.status}`);
  }
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required to notarize the Electron macOS app`);
  }
  return value;
}

function computerUseHelperPath(appPath) {
  return path.join(appPath, "Contents", "Resources", "helpers", computerUseHelperAppName);
}

function verifyComputerUseHelper(appPath, requireDistributionSignature) {
  const helperPath = computerUseHelperPath(appPath);
  if (!existsSync(helperPath)) {
    throw new Error(`Computer Use helper app is missing from packaged app: ${helperPath}`);
  }

  run("codesign", ["--verify", "--deep", "--strict", "--verbose=2", helperPath]);

  if (!requireDistributionSignature) return;
  const result = spawnSync("codesign", ["--display", "--verbose=4", helperPath], { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`codesign --display failed for Computer Use helper with status ${result.status}`);
  }
  if (result.stderr.includes("Signature=adhoc")) {
    throw new Error("Computer Use helper app is ad-hoc signed; notarized builds require a Developer ID signature.");
  }
}

function parseSubmissionId(output) {
  const match = String(output).match(/^\s*id:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*$/m);
  return match ? match[1] : null;
}

// notarytool 使用回车原地刷新；只取最后一条完整进度，容忍分块和重复输出。
function parseUploadProgress(output) {
  const matches = [...String(output).matchAll(/Upload progress:\s*(\d+(?:\.\d+)?)%\s*\([^\r\n]*?\)/g)];
  if (!matches.length) return null;
  const percent = Number(matches.at(-1)[1]);
  return percent >= 0 && percent <= 100 ? { percent } : null;
}

function parseNotaryStatus(output) {
  const match = String(output).match(/^\s*status:\s*(.+)$/m);
  return match ? match[1].trim() : null;
}

function staplerFailureDetail(result) {
  return String((result.stderr ?? result.stdout) ?? "").trim().replace(/\s+/g, " ").slice(0, 200);
}

// One staple+validate attempt. Returns null on success, or the failing step and
// its spawn result when stapler exits non-zero. Spawn errors are thrown as-is
// (they are not Apple ticket-delivery hiccups).
async function stapleAndValidateOnce(appPath, spawnImpl, signal) {
  const staple = await spawnImpl("xcrun", ["stapler", "staple", appPath], { encoding: "utf8", signal });
  if (staple.error) throw staple.error;
  if (staple.status !== 0) {
    return { step: "staple", result: staple };
  }

  const validate = await spawnImpl("xcrun", ["stapler", "validate", appPath], { encoding: "utf8", signal });
  if (validate.error) throw validate.error;
  if (validate.status !== 0) {
    return { step: "validate", result: validate };
  }
  return null;
}

// Notarize + staple one packaged .app. `spawnImpl`/`sleepImpl`/`log` are
// injectable for tests; production defaults shell out to xcrun.
async function notarizeMacAppBundle({
  appPath,
  notaryZipPath,
  keyPath,
  keyId,
  issuer,
  keychainProfile,
  credentialsKeychain,
  stapleTargets = [appPath],
  onSubmitted = () => {},
  onPhase = () => {},
  onUploadProgress,
  onCommandOutput = () => {},
  timeout,
  signal,
  spawnImpl = runNotaryCommand,
  sleepImpl = ms => sleep(ms, undefined, { signal }),
  log = console.log,
}) {
  const keyArgs = keychainProfile
    ? ["--keychain-profile", keychainProfile, ...(credentialsKeychain ? ["--keychain", credentialsKeychain] : [])]
    : ["--key", keyPath, "--key-id", keyId, "--issuer", issuer];

  signal?.throwIfAborted();
  let submissionId, lastPercent;
  const observeId = output => {
    const id = parseSubmissionId(output);
    if (id && !submissionId) { submissionId = id; onSubmitted(id); }
    const progress = onUploadProgress && parseUploadProgress(output);
    if (progress && progress.percent !== lastPercent) { lastPercent = progress.percent; onUploadProgress(progress); }
  };
  onPhase('uploading');
  const submitArgs = ["notarytool", "submit", notaryZipPath, "--no-wait", onUploadProgress ? "--progress" : "--no-progress", ...keyArgs];
  // notarytool 即使指定 --progress，在重定向 stdout 时也会隐藏进度。
  // macOS script 给工具提供 PTY；输出仍由调用方捕获，且保留子命令退出码。
  const submit = await spawnImpl(onUploadProgress ? "/usr/bin/script" : "xcrun", onUploadProgress ? ["-q", "/dev/null", "xcrun", ...submitArgs] : submitArgs, {
    encoding: "utf8", signal, onOutput: observeId,
  });
  onCommandOutput("submit", submit);
  observeId(`${submit.stdout ?? ""}\n${submit.stderr ?? ""}`);
  if (submit.error) throw submit.error;
  if (submit.status !== 0) {
    throw new Error(
      `notarytool submit failed with status ${submit.status}: ${((submit.stderr ?? submit.stdout) ?? "").trim()}`,
    );
  }
  if (!submissionId) {
    throw new Error(`could not parse notary submission id from notarytool output:\n${submit.stdout ?? ""}`);
  }

  // submit 成功返回才代表上传完成；收到 ID 时仍可能正在传输，不能提前显示 Apple 处理中。
  onPhase('processing');
  const wait = await spawnImpl("xcrun", ["notarytool", "wait", submissionId, "--no-progress", ...(timeout ? ["--timeout", timeout] : []), ...keyArgs], { encoding: "utf8", signal });
  onCommandOutput("wait", wait);
  if (wait.error) throw wait.error;
  if (wait.status !== 0) throw new Error(`notarytool wait failed with status ${wait.status} (submission ${submissionId}): ${wait.stderr || wait.stdout}`);

  const info = await spawnImpl("xcrun", ["notarytool", "info", submissionId, ...keyArgs], { encoding: "utf8", signal });
  onCommandOutput("info", info);
  if (info.error) throw info.error;
  const status = info.status === 0 ? parseNotaryStatus(info.stdout ?? "") : null;
  if (status !== "Accepted") {
    // Dump the detailed notary log into the CI log — it names the exact
    // file and rule Apple rejected (e.g. unsigned nested Mach-O).
    if (info.status !== 0) {
      log(`[electron-after-sign] notarytool info failed (${info.status}): ${(info.stderr ?? "").trim()}`);
    }
    const logResult = await spawnImpl("xcrun", ["notarytool", "log", submissionId, ...keyArgs], { stdio: "inherit", signal });
    if (logResult.error) throw logResult.error;
    throw new Error(
      `macOS notarization ended with status "${status ?? "unknown"}" (submission ${submissionId}) — `
        + `notary log above; refetch with: xcrun notarytool log ${submissionId} ${keychainProfile ? '--keychain-profile <profile>' : '--key <AuthKey.p8> --key-id <key-id> --issuer <issuer>'}`,
    );
  }
  log(`[electron-after-sign] notarization Accepted (submission ${submissionId})`);

  if (stapleTargets.length) onPhase('stapling');
  for (const target of stapleTargets) {
    for (let attempt = 1; attempt <= STAPLE_ATTEMPTS; attempt += 1) {
      const failure = await stapleAndValidateOnce(target, spawnImpl, signal);
      if (failure === null) break;

      const delayMs = STAPLE_RETRY_DELAYS_MS[attempt - 1];
      const detail = staplerFailureDetail(failure.result);
      if (delayMs === undefined) {
        throw new Error(
          `stapler ${failure.step} failed with status ${failure.result.status}: ${detail}`,
        );
      }
      log(
        `[electron-after-sign] stapler ${failure.step} failed (attempt ${attempt}/${STAPLE_ATTEMPTS}) — `
          + `probably CloudKit ticket propagation lag or ticket-delivery network drop, `
          + `retrying in ${delayMs / 1000}s${detail ? `: ${detail}` : ""}`,
      );
      await sleepImpl(delayMs);
    }
  }
  onPhase('complete');
  return { submissionId, status };
}

async function afterSign(context) {
  if (context.electronPlatformName !== "darwin") return;

  if (process.env.MACOS_NOTARIZE !== "true") {
    console.warn("[electron-after-sign] MACOS_NOTARIZE is not true; skipping notarization.");
    return;
  }

  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  verifyComputerUseHelper(appPath, process.env.MACOS_NOTARIZE === "true");

  const notaryTempDir = mkdtempSync(path.join(tmpdir(), "openwork-electron-notary-"));
  const notaryZipPath = path.join(notaryTempDir, `${context.packager.appInfo.productFilename}-notary.zip`);
  const keyPath = requireEnv("APPLE_API_KEY_PATH");
  const keyId = requireEnv("APPLE_API_KEY");
  const issuer = requireEnv("APPLE_API_ISSUER");

  try {
    run("ditto", ["-c", "-k", "--keepParent", appPath, notaryZipPath]);
    await notarizeMacAppBundle({ appPath, notaryZipPath, keyPath, keyId, issuer });
  } finally {
    rmSync(notaryTempDir, { recursive: true, force: true });
  }
}

module.exports = afterSign;
module.exports.default = afterSign;
module.exports.notarizeMacAppBundle = notarizeMacAppBundle;
module.exports.parseSubmissionId = parseSubmissionId;
module.exports.parseNotaryStatus = parseNotaryStatus;
module.exports.verifyComputerUseHelper = verifyComputerUseHelper;
module.exports.runNotaryCommand = runNotaryCommand;

module.exports.parseUploadProgress = parseUploadProgress;
