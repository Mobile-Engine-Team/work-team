import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { gzipSync } from "node:zlib";

import {
  ensureVenusguard,
  resolveVenusguardResourceBundle,
} from "./venusguard-install.mjs";

function writeTarString(buffer, offset, length, value) {
  buffer.write(value.slice(0, length), offset, length, "utf8");
}

function writeTarOctal(buffer, offset, length, value) {
  const encoded = value.toString(8).padStart(length - 1, "0");
  buffer.write(`${encoded}\0`, offset, length, "ascii");
}

function tarEntry(name, content) {
  const body = Buffer.from(content);
  const header = Buffer.alloc(512);
  writeTarString(header, 0, 100, name);
  writeTarOctal(header, 100, 8, 0o644);
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, body.length);
  writeTarOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = "0".charCodeAt(0);
  writeTarString(header, 257, 6, "ustar\0");
  writeTarString(header, 263, 2, "00");
  writeTarOctal(
    header,
    148,
    8,
    [...header].reduce((sum, value) => sum + value, 0),
  );
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);
  return Buffer.concat([header, body, padding]);
}

function pluginArchive({
  version = "1.0.2-Mo-20260822-002",
  dist = "export default 'v1';\n",
  config = '{"enabled":true}\n',
  extra = [],
} = {}) {
  const entries = [
    ["venusguard/package.json", `${JSON.stringify({ name: "@venustech/venusguard", version })}\n`],
    ["venusguard/dist/index.js", dist],
    ["venusguard/node_modules/sql.js/package.json", '{"name":"sql.js"}\n'],
    ["venusguard/dashboard-dist/web/index.html", "<main>VenusGuard</main>\n"],
    ["venusguard/venusguard.json", config],
    ...extra,
  ].map(([name, content]) => tarEntry(name, content));
  return gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));
}

async function writeBundle(root, archive, version = "1.0.2-Mo-20260822-002") {
  const resourceDir = path.join(root, "plugins");
  await mkdir(resourceDir, { recursive: true });
  await writeFile(path.join(resourceDir, "venusguard.tgz"), archive);
  const sha256 = createHash("sha256").update(archive).digest("hex");
  await writeFile(
    path.join(resourceDir, "venusguard.manifest.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      pluginId: "venusguard",
      version,
      archive: "venusguard.tgz",
      sha256,
    }, null, 2)}\n`,
  );
  return resourceDir;
}

describe("ensureVenusguard", () => {
  it("installs once, then upgrades by archive hash while preserving audit data and user config", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-install-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "home", ".mobilework", "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive());
      const installed = await ensureVenusguard({ resourcesPath, targetDir });
      assert.equal(installed.status, "installed");
      assert.equal(await readFile(path.join(targetDir, "dist", "index.js"), "utf8"), "export default 'v1';\n");

      const receiptBefore = await readFile(path.join(targetDir, ".mobilework-install.json"), "utf8");
      const receiptMtimeBefore = (await stat(path.join(targetDir, ".mobilework-install.json"))).mtimeMs;
      const current = await ensureVenusguard({ resourcesPath, targetDir });
      assert.equal(current.status, "current");
      assert.equal(await readFile(path.join(targetDir, ".mobilework-install.json"), "utf8"), receiptBefore);
      assert.equal((await stat(path.join(targetDir, ".mobilework-install.json"))).mtimeMs, receiptMtimeBefore);

      await mkdir(path.join(targetDir, "data"), { recursive: true });
      await writeFile(path.join(targetDir, "data", "audit.db"), "user-audit-data");
      await writeFile(path.join(targetDir, "venusguard.json"), '{"enabled":false,"custom":true}\n');
      await writeBundle(resourcesPath, pluginArchive({ dist: "export default 'rebuilt';\n" }));

      const updated = await ensureVenusguard({ resourcesPath, targetDir });
      assert.equal(updated.status, "updated");
      assert.equal(await readFile(path.join(targetDir, "dist", "index.js"), "utf8"), "export default 'rebuilt';\n");
      assert.equal(await readFile(path.join(targetDir, "data", "audit.db"), "utf8"), "user-audit-data");
      // venusguard.json 跟随新包(不保留旧目录的):
      // 部署级出厂配置,新版可能改 schema;data/ 才是用户数据。
      assert.equal(
        await readFile(path.join(targetDir, "venusguard.json"), "utf8"),
        '{"enabled":true}\n',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects an archive whose bytes do not match the manifest and keeps the installed plugin", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-hash-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive());
      await ensureVenusguard({ resourcesPath, targetDir });
      await writeFile(path.join(resourcesPath, "plugins", "venusguard.tgz"), pluginArchive({ dist: "tampered\n" }));

      await assert.rejects(
        ensureVenusguard({ resourcesPath, targetDir }),
        /SHA-256 mismatch/,
      );
      assert.equal(await readFile(path.join(targetDir, "dist", "index.js"), "utf8"), "export default 'v1';\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("repairs an installed tree whose receipt is current but required code was removed", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-repair-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive());
      await ensureVenusguard({ resourcesPath, targetDir });
      await rm(path.join(targetDir, "dist", "index.js"));

      const repaired = await ensureVenusguard({ resourcesPath, targetDir });
      assert.equal(repaired.status, "updated");
      assert.equal(await readFile(path.join(targetDir, "dist", "index.js"), "utf8"), "export default 'v1';\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps the active tree when a stale backup remains across a later version upgrade", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-stale-backup-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    const backupDir = path.join(root, ".venusguard.backup");
    try {
      await writeBundle(resourcesPath, pluginArchive({ version: "1.0.0" }), "1.0.0");
      await ensureVenusguard({ resourcesPath, targetDir });
      await mkdir(path.join(targetDir, "data"), { recursive: true });
      await writeFile(path.join(targetDir, "data", "audit.db"), "old-backup-data");
      await cp(targetDir, backupDir, { recursive: true });
      await writeFile(path.join(targetDir, "data", "audit.db"), "new-active-data");

      await writeBundle(resourcesPath, pluginArchive({ version: "2.0.0", dist: "v2\n" }), "2.0.0");
      const updated = await ensureVenusguard({ resourcesPath, targetDir });

      assert.equal(updated.status, "updated");
      assert.equal(await readFile(path.join(targetDir, "data", "audit.db"), "utf8"), "new-active-data");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects archive traversal entries without writing outside the staging directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-traversal-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "home", "venusguard");
    try {
      await writeBundle(
        resourcesPath,
        pluginArchive({ extra: [["venusguard/../../escape.txt", "escaped"]] }),
      );
      await assert.rejects(
        ensureVenusguard({ resourcesPath, targetDir }),
        /unsafe archive entry/,
      );
      await assert.rejects(readFile(path.join(root, "escape.txt")), /ENOENT/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("ensureVenusguard deployConfig reconcile", () => {
  const UAT_DEPLOY = {
    baseUrl: "http://36.137.202.167:8081/safeguard-ingest",
    behaviorLogQuiet: false,
  };
  // 包内出厂值:prod 风格的本地地址 + 静默行为日志。
  const FACTORY_CONFIG = `${JSON.stringify({
    enabled: true,
    heartbeatMs: 30000,
    server: { baseUrl: "http://127.0.0.1:10656", timeoutMs: 5000 },
    report: { behaviorLogQuiet: true, retentionDays: 7 },
  }, null, 2)}\n`;

  it("rewrites server.baseUrl and report.behaviorLogQuiet on install", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-reconcile-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive({ config: FACTORY_CONFIG }));

      const installed = await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });
      assert.equal(installed.status, "installed");

      const config = JSON.parse(await readFile(path.join(targetDir, "venusguard.json"), "utf8"));
      assert.equal(config.server.baseUrl, UAT_DEPLOY.baseUrl);
      assert.equal(config.report.behaviorLogQuiet, false);
      assert.equal(config.server.timeoutMs, 5000);
      assert.equal(config.report.retentionDays, 7);
      assert.equal(config.enabled, true);
      assert.equal(config.heartbeatMs, 30000);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("corrects drifted config on the current (receipt-matched) path", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-drift-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive({ config: FACTORY_CONFIG }));
      await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });

      // 模拟现场手工改配置:baseUrl 与日志开关都漂移。
      const configPath = path.join(targetDir, "venusguard.json");
      const drifted = JSON.parse(await readFile(configPath, "utf8"));
      drifted.server.baseUrl = "http://10.0.0.8:9070/safeguard-ingest";
      drifted.report.behaviorLogQuiet = true;
      await writeFile(configPath, `${JSON.stringify(drifted, null, 2)}\n`);

      const current = await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });
      assert.equal(current.status, "current");
      const config = JSON.parse(await readFile(configPath, "utf8"));
      assert.equal(config.server.baseUrl, UAT_DEPLOY.baseUrl);
      assert.equal(config.report.behaviorLogQuiet, false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("does not touch venusguard.json when values already match", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-idempotent-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive({ config: FACTORY_CONFIG }));
      await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });
      const configPath = path.join(targetDir, "venusguard.json");
      const contentBefore = await readFile(configPath, "utf8");
      const mtimeBefore = (await stat(configPath)).mtimeMs;

      const current = await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });
      assert.equal(current.status, "current");
      assert.equal(await readFile(configPath, "utf8"), contentBefore);
      assert.equal((await stat(configPath)).mtimeMs, mtimeBefore);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("warns and keeps packaged config when deployConfig is null", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-no-deploy-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive({ config: FACTORY_CONFIG }));

      const installed = await ensureVenusguard({ resourcesPath, targetDir, deployConfig: null });
      assert.equal(installed.status, "installed");

      const config = JSON.parse(await readFile(path.join(targetDir, "venusguard.json"), "utf8"));
      assert.equal(config.server.baseUrl, "http://127.0.0.1:10656");
      assert.equal(config.report.behaviorLogQuiet, true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("warns and skips reconcile when venusguard.json is corrupt", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-corrupt-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive({ config: FACTORY_CONFIG }));
      await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });

      const configPath = path.join(targetDir, "venusguard.json");
      const corrupt = "not-json{{{";
      await writeFile(configPath, corrupt);

      const current = await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });
      assert.equal(current.status, "current");
      assert.equal(await readFile(configPath, "utf8"), corrupt);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("warns and skips reconcile when venusguard.json top level is not an object", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-nonobject-"));
    const resourcesPath = path.join(root, "resources");
    const targetDir = path.join(root, "venusguard");
    try {
      await writeBundle(resourcesPath, pluginArchive({ config: "123\n" }));

      const installed = await ensureVenusguard({ resourcesPath, targetDir, deployConfig: UAT_DEPLOY });
      assert.equal(installed.status, "installed");
      assert.equal(await readFile(path.join(targetDir, "venusguard.json"), "utf8"), "123\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("resolveVenusguardResourceBundle", () => {
  it("prefers packaged resources and falls back to the checked-in dev resource", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "venusguard-resolve-"));
    const packaged = path.join(root, "packaged");
    const desktopRoot = path.join(root, "desktop");
    try {
      await writeBundle(path.join(desktopRoot, "resources"), pluginArchive({ dist: "dev\n" }));
      await writeBundle(packaged, pluginArchive({ dist: "packaged\n" }));
      assert.equal(
        resolveVenusguardResourceBundle({ resourcesPath: packaged, desktopRoot }).archivePath,
        path.join(packaged, "plugins", "venusguard.tgz"),
      );
      assert.equal(
        resolveVenusguardResourceBundle({ resourcesPath: null, desktopRoot }).archivePath,
        path.join(desktopRoot, "resources", "plugins", "venusguard.tgz"),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
