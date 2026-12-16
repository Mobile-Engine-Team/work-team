import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const desktopRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const windowsOnly = { skip: process.platform !== "win32" || !["x64", "arm64"].includes(process.arch) };
const quote = value => `'${value.replaceAll("'", "''")}'`;

function withFixture(run) {
  const outputRoot = join(desktopRoot, "..", "..", "outputs");
  mkdirSync(outputRoot, { recursive: true });
  const fixture = mkdtempSync(join(outputRoot, "powershell-utf8-"));
  try {
    run(fixture);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

function wrapperPath(name) {
  return join(desktopRoot, "resources", "shell-wrappers", "win32", process.arch, name);
}

function runCommand(wrapper, command, fixture, env = process.env) {
  const result = spawnSync(wrapper, ["-NoProfile", "-NonInteractive", "-Command", command], {
    cwd: fixture, env, windowsHide: true, timeout: 20_000, stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.error, undefined);
  assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(result.stdout));
  assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(result.stderr));
  return result;
}

test("Windows 包装器读取无 BOM UTF-8，已有控制台设置或同名字面量不跳过文件编码", windowsOnly, () => {
  withFixture(fixture => {
    writeFileSync(join(fixture, "nobom.txt"), "中文内容\r\n", "utf8");
    writeFileSync(join(fixture, "utf16.txt"), "中文显式编码\r\n", "utf16le");
    for (const name of ["powershell.exe", "pwsh.exe"]) {
      const wrapper = wrapperPath(name);
      for (const prefix of ["", "[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); ", "[void]'[Console]::OutputEncoding'; "]) {
        const read = runCommand(wrapper, `${prefix}Get-Content -LiteralPath nobom.txt`, fixture);
        assert.equal(read.status, 0, read.stderr.toString("utf8"));
        assert.equal(read.stdout.toString("utf8").trim(), "中文内容");
      }
      const explicit = runCommand(wrapper, "Get-Content -LiteralPath utf16.txt -Encoding Unicode; exit 7", fixture);
      assert.equal(explicit.status, 7, explicit.stderr.toString("utf8"));
      assert.equal(explicit.stdout.toString("utf8").trim(), "中文显式编码");
      const write = runCommand(wrapper, "Set-Content -LiteralPath written.txt -Value '中文写入'", fixture);
      assert.equal(write.status, 0, write.stderr.toString("utf8"));
      assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(join(fixture, "written.txt"))).trim(), "中文写入");
    }
  });
});

test("Windows 包装器统一 Python 标准流，并保留调用方显式编码", windowsOnly, () => {
  withFixture(fixture => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/^python(ioencoding|utf8)$/i.test(key)) delete env[key];
    const candidates = process.env.MOBILEWORK_TEST_PYTHON
      ? [process.env.MOBILEWORK_TEST_PYTHON]
      : [join(desktopRoot, "resources", "sidecars", "python", "python.exe"), "python", "python3"];
    const python = candidates.find(candidate => {
      const probe = spawnSync(candidate, ["-c", "print(1)"], { env, windowsHide: true, timeout: 5_000 });
      return probe.status === 0 && probe.stdout?.toString().trim() === "1";
    });
    assert.ok(python, "需要可执行的 Python；请用 MOBILEWORK_TEST_PYTHON 指定，不能静默略过编码回归");
    for (const name of ["powershell.exe", "pwsh.exe"]) {
      const wrapper = wrapperPath(name);
      const output = runCommand(wrapper, `& ${quote(python)} -c "import sys; print('中文输出'); sys.stderr.write('中文错误')"`, fixture, env);
      assert.equal(output.status, 0, output.stderr.toString("utf8"));
      assert.equal(output.stdout.toString("utf8").trim(), "中文输出");
      assert.ok(output.stderr.toString("utf8").includes("中文错误"));
      const input = runCommand(wrapper, `'中文输入' | & ${quote(python)} -c "import sys; print(sys.stdin.read().strip())"`, fixture, env);
      assert.equal(input.status, 0, input.stderr.toString("utf8"));
      assert.equal(input.stdout.toString("utf8").trim(), "中文输入");
      const explicit = runCommand(wrapper, `& ${quote(python)} -c "import sys; print(sys.stdout.encoding)"`, fixture, { ...env, PYTHONIOENCODING: "gbk" });
      assert.equal(explicit.status, 0, explicit.stderr.toString("utf8"));
      assert.equal(explicit.stdout.toString("utf8").trim().toLowerCase(), "gbk");
    }
  });
});

test("Windows 包装器在前缀执行前统一控制台编码，覆盖其他入口和语法错误", windowsOnly, () => {
  withFixture(fixture => {
    const script = join(fixture, "entry.ps1");
    writeFileSync(script, "\uFEFFWrite-Output '中文-file'\r\n");
    const encoded = Buffer.from("Write-Output '中文-encoded'", "utf16le").toString("base64");
    const cases = [
      { args: ["-Command", "Write-Output '中文-command'"], text: "中文-command", status: 0 },
      { args: ["-com", "Write-Output '中文-com'"], text: "中文-com", status: 0 },
      { args: ["Write-Output '中文-positional'"], text: "中文-positional", status: 0 },
      { args: ["-EncodedCommand", encoded], text: "中文-encoded", status: 0 },
      { args: ["-ExecutionPolicy", "Bypass", "-File", script], text: "中文-file", status: 0 },
      { args: ["-Command", "Write-Output '中文未闭合"], text: "中文未闭合", status: 1 },
    ];
    const cmdQuote = value => (/[\s"&'<>|^]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value);
    for (const { args, text, status } of cases) {
      const command = [wrapperPath("powershell.exe"), "-NoLogo", "-NoProfile", "-NonInteractive", ...args].map(cmdQuote).join(" ");
      // cmd 只转发字节；每次先重置 CP936，避免上个用例留下的 UTF-8 控制台掩盖失败。
      const result = spawnSync("cmd.exe", ["/d", "/s", "/c", `"chcp 936 >nul & ${command}"`], {
        windowsVerbatimArguments: true, windowsHide: true, timeout: 20_000, stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(result.error, undefined);
      assert.equal(result.status, status, result.stderr.toString("utf8"));
      const output = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat([result.stdout, result.stderr]));
      assert.ok(output.includes(text), `缺少原始中文：${output}`);
    }
  });
});
