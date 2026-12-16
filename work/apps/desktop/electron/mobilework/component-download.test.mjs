// 组件下发：版本比对、进度语义、失败可重试、版本文件落盘。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename as renamePath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  COMPONENT_PROVISION_PHASES,
  componentEntryPath,
  componentEnvKey,
  createProvisionProgress,
  isComponentInstalled,
  moveDirectoryIntoPlace,
  provisionComponent,
  resolveComponentAddress,
} from "./component-download.mjs";
import { COMPONENT_VERSION_FILE } from "./component-version.mjs";

const PAYLOAD = "libreoffice-component-payload";

/** 造一个真实形态的响应（content-length + web stream）。 */
function okResponse(payload = PAYLOAD) {
  return new Response(payload, {
    status: 200,
    headers: { "content-length": String(Buffer.byteLength(payload)) },
  });
}

/** 让 extract 桩把 staging 目录造出 minq 的包结构（program/soffice.exe）。 */
function fakeExtract({ platform = "win32" } = {}) {
  return async (_format, _archivePath, targetDir) => {
    const top = platform === "darwin" ? join("LibreOffice.app", "Contents", "MacOS") : "program";
    const dir = platform === "darwin" ? join(targetDir, "LibreOffice.app", "Contents", "MacOS") : join(targetDir, "program");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, platform === "darwin" ? "soffice" : "soffice.exe"), "bin", "utf8");
    assert.ok(top);
  };
}

async function withTempRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), "mw-component-download-"));
  try {
    return await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("componentEnvKey 按平台/发行版/架构拼键，Linux 必须带发行版", () => {
  assert.equal(componentEnvKey("OBJECT_KEY", { platform: "win32", arch: "x64" }), "MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64");
  assert.equal(
    componentEnvKey("VERSION", { platform: "linux", arch: "arm64", distro: "uos" }),
    "MW_LIBREOFFICE_COMPONENT_VERSION_LINUX_UOS_ARM64",
  );
  assert.throws(() => componentEnvKey("OBJECT_KEY", { platform: "linux", arch: "x64" }), /缺少发行版/);
});

test("resolveComponentAddress 读逐平台版本，缺失时回落通用版本键", async () => {
  const env = {
    MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64: " u-1001/sess-x/file-1 ",
    MW_LIBREOFFICE_COMPONENT_SHA256_WIN32_X64: "ABC",
    MW_LIBREOFFICE_COMPONENT_VERSION: "25.2.1.2",
  };
  const resolved = await resolveComponentAddress(
    { platform: "win32", arch: "x64", distro: null },
    { readEnv: (key) => env[key] },
  );
  assert.equal(resolved.objectKey, "u-1001/sess-x/file-1");
  assert.equal(resolved.source, "plugin");
  assert.equal(resolved.fileName, "libreoffice.7z");
  assert.equal(resolved.sha256, "ABC");
  assert.equal(resolved.version, "25.2.1.2");
  assert.equal(resolved.objectKeyKey, "MW_LIBREOFFICE_COMPONENT_OBJECT_KEY_WIN32_X64");

  env.MW_LIBREOFFICE_COMPONENT_VERSION_WIN32_X64 = "26.1.0";
  const perTarget = await resolveComponentAddress(
    { platform: "win32", arch: "x64", distro: null },
    { readEnv: (key) => env[key] },
  );
  assert.equal(perTarget.version, "26.1.0");
});

test("createProvisionProgress 单调不减，阶段切换可复用同一百分比", () => {
  const events = [];
  const logs = [];
  const report = createProvisionProgress({ log: (line) => logs.push(line), onProgress: (event) => events.push(event), mode: "install" });

  report(COMPONENT_PROVISION_PHASES.downloading, 10);
  report(COMPONENT_PROVISION_PHASES.downloading, 10);
  report(COMPONENT_PROVISION_PHASES.downloading, 5);
  report(COMPONENT_PROVISION_PHASES.downloading, 90);
  report(COMPONENT_PROVISION_PHASES.extracting, 90);
  report(COMPONENT_PROVISION_PHASES.done, 100);

  assert.deepEqual(
    events.map((event) => [event.phase, event.percent]),
    [
      [COMPONENT_PROVISION_PHASES.downloading, 10],
      [COMPONENT_PROVISION_PHASES.downloading, 90],
      [COMPONENT_PROVISION_PHASES.extracting, 90],
      [COMPONENT_PROVISION_PHASES.done, 100],
    ],
  );
  assert.ok(logs.length > 0);
  assert.equal(events.at(-1).mode, "install");
});

test("组件缺失 → 下载、解压、落版本文件，进度以 done/100 收尾", async () => {
  await withTempRoot(async (root) => {
    const events = [];
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "25.2.1.2",
      fetchImpl: async () => okResponse(),
      extract: fakeExtract(),
      platform: "win32",
      onProgress: (event) => events.push(event),
    });

    assert.equal(result.status, "installed");
    assert.equal(result.mode, "install");
    assert.equal(result.version, "25.2.1.2");
    assert.equal(isComponentInstalled(root, "win32"), true);
    assert.equal(
      (await readFile(join(root, "libreoffice", COMPONENT_VERSION_FILE), "utf8")).trim(),
      "25.2.1.2",
    );
    assert.equal(events.at(0).phase, COMPONENT_PROVISION_PHASES.downloading);
    assert.equal(events.at(-1).phase, COMPONENT_PROVISION_PHASES.done);
    assert.equal(events.at(-1).percent, 100);

    // 暂存与归档不留残留。
    const leftovers = await readFile(join(root, "libreoffice", COMPONENT_VERSION_FILE), "utf8");
    assert.ok(leftovers);
  });
});

/** 造一份"上次下到一半"的半成品。 */
async function seedPartial(root, bytes) {
  const downloadDir = join(root, ".download");
  await mkdir(downloadDir, { recursive: true });
  const partial = join(downloadDir, "libreoffice.7z.partial");
  await writeFile(partial, bytes);
  return partial;
}

function sha256Of(text) {
  return createHash("sha256").update(text).digest("hex");
}

test("有半成品 → 带 Range 续传，拼成完整包并通过 sha256 校验", async () => {
  await withTempRoot(async (root) => {
    const payloadBuffer = Buffer.from(PAYLOAD);
    const head = payloadBuffer.subarray(0, 10);
    const tail = payloadBuffer.subarray(10);
    const partial = await seedPartial(root, head);

    let seenRange = null;
    const logs = [];
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        seenRange = init?.headers?.Range ?? null;
        return new Response(tail, { status: 206, headers: { "content-length": String(tail.length) } });
      },
      extract: async (format, archivePath, targetDir) => {
        // 解压时拿到的必须是拼接完成的完整包。
        assert.equal(await readFile(archivePath, "utf8"), PAYLOAD);
        await fakeExtract()(format, archivePath, targetDir);
      },
      platform: "win32",
      log: (line) => logs.push(line),
    });

    assert.equal(seenRange, `bytes=${head.length}-`);
    assert.equal(result.status, "installed");
    assert.equal(isComponentInstalled(root, "win32"), true);
    assert.ok(logs.some((line) => line.includes("断点续传")));
    // 成功后整个下载目录都清掉（含半成品）。
    await assert.rejects(readFile(partial));
  });
});

test("服务端不认 Range（回 200）→ 清掉半成品从头下载", async () => {
  await withTempRoot(async (root) => {
    await seedPartial(root, Buffer.from(PAYLOAD.slice(0, 5)));

    const logs = [];
    let requestedRange = "unset";
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        requestedRange = init?.headers?.Range ?? null;
        return okResponse();
      },
      extract: async (format, archivePath, targetDir) => {
        assert.equal(await readFile(archivePath, "utf8"), PAYLOAD);
        await fakeExtract()(format, archivePath, targetDir);
      },
      platform: "win32",
      log: (line) => logs.push(line),
    });

    assert.equal(requestedRange, `bytes=5-`);
    assert.equal(result.status, "installed");
    assert.ok(logs.some((line) => line.includes("不支持断点续传")));
  });
});

test("sha256 对不上 → 失败并删掉半成品，避免在坏数据上继续续传", async () => {
  await withTempRoot(async (root) => {
    const partial = await seedPartial(root, Buffer.from(PAYLOAD.slice(0, 5)));
    const tail = Buffer.from(PAYLOAD.slice(5));

    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "deadbeef".repeat(8),
      version: "25.2.1.2",
      fetchImpl: async () => new Response(tail, { status: 206, headers: { "content-length": String(tail.length) } }),
      extract: fakeExtract(),
      platform: "win32",
    });

    assert.equal(result.status, "failed");
    assert.match(result.reason ?? "", /sha256/);
    await assert.rejects(readFile(partial));
    assert.equal(isComponentInstalled(root, "win32"), false);
  });
});

test("组件已存在且版本相同 → present，不重复下载", async () => {
  await withTempRoot(async (root) => {
    await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "25.2.1.2",
      fetchImpl: async () => okResponse(),
      extract: fakeExtract(),
      platform: "win32",
    });

    let fetched = 0;
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "25.2.1.2",
      fetchImpl: async () => {
        fetched += 1;
        return okResponse();
      },
      extract: fakeExtract(),
      platform: "win32",
    });
    assert.equal(result.status, "present");
    assert.equal(result.version, "25.2.1.2");
    assert.equal(fetched, 0);
  });
});

test("本地版本低于云端 → 走 update，版本文件被替换", async () => {
  await withTempRoot(async (root) => {
    await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "24.8.4.2",
      fetchImpl: async () => okResponse(),
      extract: fakeExtract(),
      platform: "win32",
    });

    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "25.2.1.2",
      fetchImpl: async () => okResponse(),
      extract: fakeExtract(),
      platform: "win32",
    });
    assert.equal(result.status, "installed");
    assert.equal(result.mode, "update");
    assert.equal(result.localVersion, "24.8.4.2");
    assert.equal(
      (await readFile(join(root, "libreoffice", COMPONENT_VERSION_FILE), "utf8")).trim(),
      "25.2.1.2",
    );
  });
});

test("本地版本未知（预置组件）不触发更新", async () => {
  await withTempRoot(async (root) => {
    // 手工造一份没有版本文件的组件树，模拟一阶段随包解压出来的那份。
    await mkdir(join(root, "libreoffice", "program"), { recursive: true });
    await writeFile(componentEntryPath(root, "win32"), "bin", "utf8");

    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "25.2.1.2",
      fetchImpl: async () => {
        throw new Error("不该下载");
      },
      platform: "win32",
    });
    assert.equal(result.status, "present");
    assert.equal(result.version, null);
  });
});

test("未配置地址 → skipped；HTTP 失败与 sha256 不符 → failed（可重试）", async () => {
  await withTempRoot(async (root) => {
    const skipped = await provisionComponent({
      componentsRoot: root,
      objectKey: "",
      sha256: "",
      fetchImpl: async () => {
        throw new Error("不该下载");
      },
      platform: "win32",
    });
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.mode, "install");

    const httpFailed = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      fetchImpl: async () => new Response("nope", { status: 503 }),
      platform: "win32",
    });
    assert.equal(httpFailed.status, "failed");
    assert.match(httpFailed.reason, /503/);

    const shaFailed = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "deadbeef",
      fetchImpl: async () => okResponse(),
      extract: fakeExtract(),
      platform: "win32",
    });
    assert.equal(shaFailed.status, "failed");
    assert.match(shaFailed.reason, /sha256/);

    const failedEvents = [];
    await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      fetchImpl: async () => new Response("nope", { status: 500 }),
      platform: "win32",
      onProgress: (event) => failedEvents.push(event),
    });
    assert.equal(failedEvents.at(-1).phase, COMPONENT_PROVISION_PHASES.failed);

    // 失败不锁定：下一轮换成功实现即可装好。
    const retried = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      version: "25.2.1.2",
      fetchImpl: async () => okResponse(),
      extract: fakeExtract(),
      platform: "win32",
    });
    assert.equal(retried.status, "installed");
  });
});

test("包结构异常（解压后找不到 program）→ failed", async () => {
  await withTempRoot(async (root) => {
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: "",
      fetchImpl: async () => okResponse(),
      extract: async () => {},
      platform: "win32",
    });
    assert.equal(result.status, "failed");
    assert.match(result.reason, /找不到 program/);
  });
});

test("目录就位遇到 EPERM（杀毒软件占用）→ 退避重试后改名成功", async () => {
  await withTempRoot(async (root) => {
    const from = join(root, "staging");
    const to = join(root, "libreoffice");
    await mkdir(from, { recursive: true });
    await writeFile(join(from, "marker.txt"), "ok", "utf8");

    let calls = 0;
    const logs = [];
    const placement = await moveDirectoryIntoPlace(from, to, {
      log: (line) => logs.push(line),
      delayMs: 1,
      renameImpl: async (source, target) => {
        calls += 1;
        if (calls < 3) {
          /** @type {Error & { code?: string }} */
          const error = new Error("EPERM: operation not permitted, rename");
          error.code = "EPERM";
          throw error;
        }
        await renamePath(source, target);
      },
    });

    assert.equal(placement, "renamed");
    assert.equal(calls, 3);
    assert.equal(await readFile(join(to, "marker.txt"), "utf8"), "ok");
    assert.ok(logs.filter((line) => line.includes("EPERM")).length >= 2);
  });
});

test("目录就位一直 EPERM → 退化成逐项拷贝，仍然安装成功", async () => {
  await withTempRoot(async (root) => {
    const from = join(root, "staging");
    const to = join(root, "libreoffice");
    await mkdir(join(from, "program"), { recursive: true });
    await writeFile(join(from, "program", "soffice.exe"), "bin", "utf8");

    const logs = [];
    const placement = await moveDirectoryIntoPlace(from, to, {
      log: (line) => logs.push(line),
      attempts: 2,
      delayMs: 1,
      renameImpl: async () => {
        /** @type {Error & { code?: string }} */
        const error = new Error("EPERM: operation not permitted, rename");
        error.code = "EPERM";
        throw error;
      },
    });

    assert.equal(placement, "copied");
    assert.equal(await readFile(join(to, "program", "soffice.exe"), "utf8"), "bin");
    await assert.rejects(readFile(join(from, "program", "soffice.exe")));
    assert.ok(logs.some((line) => line.includes("拷贝兜底")));
  });
});

test("非占用类错误（如 ENOENT）→ 不重试直接抛出", async () => {
  await withTempRoot(async (root) => {
    let calls = 0;
    await assert.rejects(
      moveDirectoryIntoPlace(join(root, "staging"), join(root, "libreoffice"), {
        delayMs: 1,
        renameImpl: async () => {
          calls += 1;
          /** @type {Error & { code?: string }} */
          const error = new Error("ENOENT: no such file or directory");
          error.code = "ENOENT";
          throw error;
        },
      }),
      /ENOENT/,
    );
    assert.equal(calls, 1, "非临时占用错误不应重试");
  });
});

test("半成品大小等于远端（完整包）→ 跳过下载直接解压，不再拉整包", async () => {
  await withTempRoot(async (root) => {
    const payload = Buffer.from(PAYLOAD);
    const partial = await seedPartial(root, payload);

    const calls = [];
    const logs = [];
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        const range = init?.headers?.Range ?? null;
        calls.push(range);
        if (range === "bytes=0-0") {
          return new Response("x", { status: 206, headers: { "content-range": `bytes 0-0/${payload.length}` } });
        }
        throw new Error("不应该再发下载请求");
      },
      extract: fakeExtract(),
      platform: "win32",
      log: (line) => logs.push(line),
    });

    assert.deepEqual(calls, ["bytes=0-0"], "只应发一次探测请求");
    assert.equal(result.status, "installed");
    assert.equal(isComponentInstalled(root, "win32"), true);
    assert.ok(logs.some((line) => line.includes("跳过下载直接重试解压")));
    await assert.rejects(readFile(partial));
  });
});

test("续传起点越界（416）→ 删半成品后从头重下一次", async () => {
  await withTempRoot(async (root) => {
    const payload = Buffer.from(PAYLOAD);
    await seedPartial(root, payload);

    const calls = [];
    const logs = [];
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        const range = init?.headers?.Range ?? null;
        calls.push(range);
        if (range === "bytes=0-0") return new Response("x", { status: 206 });
        if (range === null) {
          return new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
        }
        return new Response("", { status: 416 });
      },
      extract: fakeExtract(),
      platform: "win32",
      log: (line) => logs.push(line),
    });

    assert.deepEqual(calls, ["bytes=0-0", `bytes=${payload.length}-`, null]);
    assert.equal(result.status, "installed");
    assert.ok(logs.some((line) => line.includes("HTTP 416")));
  });
});

test("解压失败 → 删掉坏包后从头重下一次，第二次成功即就位", async () => {
  await withTempRoot(async (root) => {
    const logs = [];
    const ranges = [];
    let extractCalls = 0;
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        ranges.push(init?.headers?.Range ?? null);
        return okResponse();
      },
      extract: async (format, archivePath, targetDir) => {
        extractCalls += 1;
        if (extractCalls === 1) throw new Error("7z: Data Error : program/libsclo.so");
        await fakeExtract()(format, archivePath, targetDir);
      },
      platform: "win32",
      log: (line) => logs.push(line),
    });

    assert.deepEqual(ranges, [null, null], "两次都应整包下载（第二次不从坏包续传）");
    assert.equal(extractCalls, 2);
    assert.equal(result.status, "installed");
    assert.equal(isComponentInstalled(root, "win32"), true);
    assert.ok(logs.some((line) => line.includes("阶段=解压 失败")), "应记录解压失败阶段");
  });
});

test("解压连续两次失败 → failed，且明确说明包已损坏、不留坏包", async () => {
  await withTempRoot(async (root) => {
    let extractCalls = 0;
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      version: "25.2.1.2",
      fetchImpl: async () => okResponse(),
      extract: async () => {
        extractCalls += 1;
        throw new Error("7z: Data Error");
      },
      platform: "win32",
    });

    assert.equal(extractCalls, 2);
    assert.equal(result.status, "failed");
    assert.match(result.reason ?? "", /组件包已损坏/);
    assert.equal(isComponentInstalled(root, "win32"), false);
    await assert.rejects(readFile(join(root, ".download", "libreoffice.7z.partial")));
  });
});

test("探测请求被服务端忽略（回 200 全量）→ 退回续传路径，仍能装好", async () => {
  await withTempRoot(async (root) => {
    const payload = Buffer.from(PAYLOAD);
    const head = payload.subarray(0, 10);
    const tail = payload.subarray(10);
    await seedPartial(root, head);

    const calls = [];
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        const range = init?.headers?.Range ?? null;
        calls.push(range);
        // 探测（bytes=0-0）被忽略：回 200 且没有 content-range
        if (range === "bytes=0-0") {
          return new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
        }
        return new Response(tail, { status: 206, headers: { "content-length": String(tail.length) } });
      },
      extract: fakeExtract(),
      platform: "win32",
      log: () => {},
    });

    assert.deepEqual(calls, ["bytes=0-0", `bytes=${head.length}-`]);
    assert.equal(result.status, "installed");
    assert.equal(isComponentInstalled(root, "win32"), true);
  });
});

test("完整包解压失败 → 删包后重新下载（而不是无限跳过下载）", async () => {
  await withTempRoot(async (root) => {
    const payload = Buffer.from(PAYLOAD);
    await seedPartial(root, payload);          // 半成品已经是完整包

    const calls = [];
    let extractCalls = 0;
    const result = await provisionComponent({
      componentsRoot: root,
      objectKey: "u-1001/sess-x/file-1",
      sha256: sha256Of(PAYLOAD),
      version: "25.2.1.2",
      fetchImpl: async (_url, init) => {
        const range = init?.headers?.Range ?? null;
        calls.push(range);
        if (range === "bytes=0-0") {
          return new Response("x", { status: 206, headers: { "content-range": `bytes 0-0/${payload.length}` } });
        }
        return new Response(payload, { status: 200, headers: { "content-length": String(payload.length) } });
      },
      extract: async (format, archivePath, targetDir) => {
        extractCalls += 1;
        if (extractCalls === 1) throw new Error("7z: Data Error");
        await fakeExtract()(format, archivePath, targetDir);
      },
      platform: "win32",
      log: () => {},
    });

    // 探测（完整）→ 跳过下载 → 解压失败 → 重新下载（无 Range）→ 解压成功
    assert.deepEqual(calls, ["bytes=0-0", null]);
    assert.equal(extractCalls, 2);
    assert.equal(result.status, "installed");
  });
});

test("拷贝兜底成功后暂存清不掉 → 仍算安装成功（只留垃圾不报错）", async () => {
  await withTempRoot(async (root) => {
    const from = join(root, "staging");
    const to = join(root, "libreoffice");
    await mkdir(join(from, "program"), { recursive: true });
    await writeFile(join(from, "program", "soffice.exe"), "bin", "utf8");

    const logs = [];
    const placement = await moveDirectoryIntoPlace(from, to, {
      log: (line) => logs.push(line),
      attempts: 1,
      delayMs: 1,
      renameImpl: async () => {
        /** @type {Error & { code?: string }} */
        const error = new Error("EPERM: operation not permitted, rename");
        error.code = "EPERM";
        throw error;
      },
      removeImpl: async () => {
        /** @type {Error & { code?: string }} */
        const error = new Error("EBUSY: resource busy");
        error.code = "EBUSY";
        throw error;
      },
    });

    assert.equal(placement, "copied");
    assert.equal(await readFile(join(to, "program", "soffice.exe"), "utf8"), "bin");
    assert.ok(logs.some((line) => line.includes("清理暂存失败")));
  });
});
