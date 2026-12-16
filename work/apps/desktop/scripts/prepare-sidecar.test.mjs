// LibreOffice 复用判定的回归测试。跑的是 prepare-sidecar.mjs 里的真实函数
// （MOBILEWORK_LO_REUSE_SELFTEST=1 的探针入口），不是复制一份判定逻辑。
//
// 覆盖两件事：
// 1. marker 字面相同、但目录文件数不符 → 判不可复用并从负载整棵重铺；
// 2. marker 与内容都符 → 直接复用，不再重铺。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = join(__dirname, "prepare-sidecar.mjs");

// 负载 fixture：关键文件齐、6 个普通文件，版本只能从负载自带 marker 读到（6.1.5.2）。
const PAYLOAD_FILES = {
  "program/soffice": "#!/bin/sh\nexec ./soffice.bin \"$@\"\n",
  "program/soffice.bin": "soffice-binary\n",
  "program/sofficerc": "[Bootstrap]\n",
  "share/registry/main.xcd": "registry\n",
  "share/registry/impress.xcd": "impress\n",
  "presets/autotbl.fmt": "preset\n",
};

function makePayload(root) {
  const payload = join(root, "libreoffice-payload");
  for (const [rel, content] of Object.entries(PAYLOAD_FILES)) {
    const full = join(payload, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, "utf8");
  }
  // 版本来源：旧 marker 的首个字段（真实负载就是这个形状）。
  writeFileSync(join(payload, ".mobilework-libreoffice-version"), "6.1.5.2-1:6.1.5.1-4+deb10u7-aarch64-trim2\n", "utf8");
  return payload;
}

function runSelftest(loDir, payloadDir) {
  const result = spawnSync(process.execPath, [scriptPath], {
    cwd: __dirname,
    encoding: "utf8",
    env: {
      ...process.env,
      MOBILEWORK_LO_REUSE_SELFTEST: "1",
      MOBILEWORK_LO_REUSE_DIR: loDir,
      MOBILEWORK_LO_REUSE_PAYLOAD: payloadDir,
      MOBILEWORK_LO_REUSE_TRIPLE: "aarch64-unknown-linux-gnu",
      MOBILEWORK_LO_REUSE_MODE: "trim2",
    },
  });
  const start = result.stdout.indexOf("{");
  assert.notEqual(start, -1, `selftest 没有输出 JSON：\n${result.stdout}\n${result.stderr}`);
  const payload = JSON.parse(result.stdout.slice(start));
  assert.equal(result.status, 0, `selftest 退出码 ${result.status}：${result.stderr}`);
  return payload;
}

test("marker 相同但文件数不符：判不可复用并整棵重铺", () => {
  const root = mkdtempSync(join(tmpdir(), "mw-lo-reuse-"));
  try {
    const payloadDir = makePayload(root);
    const loDir = join(root, "libreoffice");
    cpSync(payloadDir, loDir, { recursive: true });
    // 目录被塞进 6 个多余文件：marker 字面与负载一致，但内容已经不是同一棵树。
    for (let index = 0; index < 6; index += 1) {
      writeFileSync(join(loDir, `stale-${index}.txt`), "stale\n", "utf8");
    }
    writeFileSync(
      join(loDir, ".mobilework-libreoffice-version"),
      "lo2|6.1.5.2|aarch64-unknown-linux-gnu|trim2|libreoffice-payload|f12|b999\n",
      "utf8",
    );

    const outcome = runSelftest(loDir, payloadDir);
    assert.equal(outcome.reuse, false, JSON.stringify(outcome));
    assert.equal(outcome.reason, "file-count", JSON.stringify(outcome));
    assert.equal(outcome.staged, true);
    assert.equal(outcome.files, Object.keys(PAYLOAD_FILES).length);
    assert.equal(existsSync(join(loDir, "stale-0.txt")), false, "重铺应删掉旧树里的多余文件");
    assert.match(readFileSync(join(loDir, ".mobilework-libreoffice-version"), "utf8"), /^lo2\|6\.1\.5\.2\|/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("marker 与内容都符：直接复用，不再重铺", () => {
  const root = mkdtempSync(join(tmpdir(), "mw-lo-reuse-"));
  try {
    const payloadDir = makePayload(root);
    const loDir = join(root, "libreoffice");
    // 第一次建树并写 marker/清单，第二次必须命中 reuse=yes。
    const first = runSelftest(loDir, payloadDir);
    assert.equal(first.staged, true, JSON.stringify(first));

    const outcome = runSelftest(loDir, payloadDir);
    assert.equal(outcome.reuse, true, JSON.stringify(outcome));
    assert.equal(outcome.reason, "marker", JSON.stringify(outcome));
    assert.equal(outcome.staged, false);
    assert.equal(outcome.versionSource, "marker");
    assert.equal(outcome.files, Object.keys(PAYLOAD_FILES).length);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
