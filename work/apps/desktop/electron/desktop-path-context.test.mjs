import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { OFFICIAL_PROVIDERS_PATH_ENV } from "@openwork/mobilework-paths";

import { createDesktopPathContext, desktopPathHostEnv } from "./desktop-path-context.mjs";

const PROD = Object.freeze({ dataDirName: "cmcc/.mobilework", defaultWorkspaceName: "cmcc/MobileWork" });
const UAT = Object.freeze({ dataDirName: "cmcc/.mobilework_uat", defaultWorkspaceName: "cmcc/MobileWork_uat" });
const DEV = Object.freeze({ dataDirName: "cmcc/.mobilework_dev", defaultWorkspaceName: "cmcc/MobileWork_dev" });

describe("createDesktopPathContext", () => {
  it("isolates desktop data roots without recorder package storage", () => {
    const home = path.resolve("desktop-path-test", "home");
    const userDataDir = path.join(home, "dev-electron");
    const dev = createDesktopPathContext({ systemHomeDir: home, userDataDir, dev: true, ...DEV });
    const uat = createDesktopPathContext({ systemHomeDir: home, userDataDir, ...UAT });
    const prod = createDesktopPathContext({ systemHomeDir: home, userDataDir, ...PROD });
    assert.equal(new Set([dev, uat, prod].map((value) => value.runtime.expertsDir)).size, 3);
    for (const value of [dev, uat, prod]) assert.equal(Object.hasOwn(value.runtime, "recorderPackagesDir"), false);
    assert.equal(Object.keys(desktopPathHostEnv(dev)).some((key) => key.includes("RECORDER")), false);
  });
  it("rejects relative roots at the desktop boundary", () => {
    assert.throws(
      () => createDesktopPathContext({ systemHomeDir: "relative", userDataDir: "/tmp/data", dev: true }),
      /systemHomeDir must be absolute/,
    );
  });

  it("keeps persistent MobileWork data on the system home in dev mode", () => {
    const paths = createDesktopPathContext({
      systemHomeDir: path.join("/Users", "tester"),
      userDataDir: path.join("/tmp", "mobilework-electron-dev"),
      dev: true,
      ...DEV,
    });

    assert.equal(paths.persistent.rootDir, path.join("/Users", "tester", "cmcc/.mobilework_dev"));
    assert.equal(paths.persistent.modelsJsonPath, path.join("/Users", "tester", "cmcc/.mobilework_dev", "signed-out", "models.json"));
    assert.equal(paths.persistent.sessionJsonPath, path.join("/Users", "tester", "cmcc/.mobilework_dev", "session.json"));
    assert.equal(
      paths.persistent.mcpProxyRegistryPath,
      path.join("/Users", "tester", "cmcc/.mobilework_dev", "mcp-proxy-registry.json"),
    );
    assert.equal(paths.persistent.defaultWorkspaceDir, path.join("/Users", "tester", "cmcc/MobileWork_dev"));
    // automations 目录（legacy v1 自动化布局）已随逻辑删除，不得再出现在路径契约里。
    assert.equal(Object.hasOwn(paths.persistent, "automationsDir"), false);
    assert.equal(Object.hasOwn(paths.persistent, "automationsDirName"), false);
    assert.equal(paths.runtime.homeDir, path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home"));
    // dev 虚拟 home 需补建标准 shell 子目录：Windows 已知文件夹与系统文件对话框
    // 按 `%USERPROFILE%\<名>` 展开，缺失时「选择本地文件夹」报「位置不可用」。
    assert.deepEqual(paths.runtime.managedHomeShellDirs, [
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "Desktop"),
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "Documents"),
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "Downloads"),
    ]);
    assert.equal(
      paths.runtime.expertsDir,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "cmcc/.mobilework_dev", "experts"),
    );
    assert.equal(
      paths.runtime.venusguardDir,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "cmcc/.mobilework_dev", "venusguard"),
    );
    assert.equal(
      paths.runtime.modelProxyPortPath,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "cmcc/.mobilework_dev", "model-proxy-port"),
    );
    assert.equal(
      paths.runtime.modelTraceRegistryPath,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "cmcc/.mobilework_dev", "telemetry", "model-trace-registry.ndjson"),
    );
    assert.equal(
      paths.runtime.legacyMcpProxyRegistryPath,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "cmcc/.mobilework_dev", "mcp-proxy-registry.json"),
    );
    assert.equal(
      paths.runtime.remoteControlDiagnosticsDir,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "home", "cmcc/.mobilework_dev", "remote-control", "diagnostics"),
    );
    assert.equal(
      paths.runtime.opencodeConfigDir,
      path.join("/tmp", "mobilework-electron-dev", "mobilework-dev-data", "skills-activated"),
    );
    // VenusGuard 渠道根契约：绝对路径取自持久数据根，不靠 HOME 推导。
    assert.equal(desktopPathHostEnv(paths).MOBILEWORK_HOST_ROOT, path.join("/Users", "tester", "cmcc/.mobilework_dev"));
  });

  it("isolates uat packaged paths under cmcc/.mobilework_uat", () => {
    const home = path.join("/Users", "tester");
    const paths = createDesktopPathContext({
      systemHomeDir: home,
      userDataDir: path.join(home, "cmcc/.mobilework_uat", "electron"),
      dev: false,
      ...UAT,
    });

    assert.equal(paths.persistent.rootDir, path.join(home, "cmcc/.mobilework_uat"));
    assert.equal(paths.persistent.dataDirName, "cmcc/.mobilework_uat");
    assert.equal(paths.persistent.skillsDir, path.join(home, "cmcc/.mobilework_uat", "skills"));
    assert.equal(paths.persistent.skillsEnabledDir, path.join(home, "cmcc/.mobilework_uat", "skills-enabled"));
    assert.equal(paths.persistent.defaultWorkspaceDir, path.join(home, "cmcc/MobileWork_uat"));
    assert.equal(
      paths.persistent.officialProvidersPath,
      path.join(home, "cmcc/.mobilework_uat", "official-providers.json"),
    );
    assert.equal(paths.runtime.modelProxyPortPath, path.join(home, "cmcc/.mobilework_uat", "model-proxy-port"));
    assert.equal(
      paths.runtime.modelTraceRegistryPath,
      path.join(home, "cmcc/.mobilework_uat", "telemetry", "model-trace-registry.ndjson"),
    );
    assert.equal(
      paths.runtime.remoteControlDiagnosticsDir,
      path.join(home, "cmcc/.mobilework_uat", "remote-control", "diagnostics"),
    );
    assert.equal(
      paths.runtime.opencodeConfigDir,
      path.join(home, "cmcc/.mobilework_uat", "skills-activated"),
    );
    assert.equal(paths.runtime.expertsDir, path.join(home, "cmcc/.mobilework_uat", "experts"));
    const hostEnv = desktopPathHostEnv(paths);
    assert.equal(hostEnv.MOBILEWORK_DIR_NAME, "cmcc/.mobilework_uat");
    assert.equal(hostEnv.MOBILEWORK_HOST_ROOT, path.join(home, "cmcc/.mobilework_uat"));
    assert.equal(hostEnv.MOBILEWORK_SERVER_CONFIG, path.join(home, "cmcc/.mobilework_uat", "config", "server.json"));
    assert.equal(hostEnv.MOBILEWORK_ENV_STORE, path.join(home, "cmcc/.mobilework_uat", "config", "env.json"));
    assert.equal(hostEnv.MOBILEWORK_EXPERTS_DIR, path.join(home, "cmcc/.mobilework_uat", "experts"));
    assert.equal(hostEnv.MOBILEWORK_VENUSGUARD_DIR, path.join(home, "cmcc/.mobilework_uat", "venusguard"));
    assert.equal(hostEnv.MOBILEWORK_SKILLS_DIR, path.join(home, "cmcc/.mobilework_uat", "skills"));
    assert.equal(hostEnv.MOBILEWORK_WORKSPACE_STORAGE_ROOT, path.join(home, "cmcc/MobileWork_uat"));
    assert.equal(hostEnv.MOBILEWORK_SKILLS_ENABLED_DIR, path.join(home, "cmcc/.mobilework_uat", "skills-enabled"));
    assert.equal(hostEnv.MOBILEWORK_SESSION_PATH, path.join(home, "cmcc/.mobilework_uat", "session.json"));
    // 上报插件读官方模型集合只认这个绝对路径，不自行推导数据根。
    assert.equal(
      hostEnv[OFFICIAL_PROVIDERS_PATH_ENV],
      path.join(home, "cmcc/.mobilework_uat", "official-providers.json"),
    );
  });

  it("uses the system home for both persistent and runtime ownership in packaged mode", () => {
    const home = path.join("/home", "tester");
    const paths = createDesktopPathContext({
      systemHomeDir: home,
      userDataDir: path.join(home, "cmcc/.mobilework", "electron"),
      dev: false,
      ...PROD,
    });

    assert.equal(paths.runtime.homeDir, home);
    // 打包态不重定向 HOME：shell 子目录列表必须为空，真实 home 永不由这里补建。
    assert.deepEqual(paths.runtime.managedHomeShellDirs, []);
    assert.equal(paths.runtime.modelProxyPortPath, path.join(home, "cmcc/.mobilework", "model-proxy-port"));
    assert.equal(
      paths.runtime.opencodeConfigDir,
      path.join(home, "cmcc/.mobilework", "skills-activated"),
    );
    assert.equal(paths.runtime.venusguardDir, path.join(home, "cmcc/.mobilework", "venusguard"));
  });

  it("falls back to the app identity when callers omit the directory names", () => {
    const home = path.join("/home", "tester");
    const prod = createDesktopPathContext({ systemHomeDir: home, userDataDir: path.join(home, "electron"), dev: false });
    assert.equal(prod.persistent.dataDirName, "cmcc/.mobilework");
    assert.equal(prod.persistent.defaultWorkspaceName, "cmcc/MobileWork");
    const dev = createDesktopPathContext({ systemHomeDir: home, userDataDir: path.join(home, "electron-dev"), dev: true });
    assert.equal(dev.persistent.dataDirName, "cmcc/.mobilework_dev");
    assert.equal(dev.persistent.defaultWorkspaceName, "cmcc/MobileWork_dev");
  });
});
