#!/usr/bin/env bun

import { mkdir } from "node:fs/promises";

import { parseCliArgs, printHelp, resolveServerConfig } from "./config.js";
import { prepareManagedOpencodeConfig } from "./managed-opencode-config.js";
import { createManagedOpencodeServer } from "./managed-opencode.js";
import {
  applyManagedOpencodeConnection,
  createManagedOpencodeSupervisor,
  type ManagedOpencodeSupervisor,
} from "./managed-opencode-supervisor.js";
import { createServerLogger, startServer } from "./server.js";
import { ensureWorkspaceFilesBestEffort } from "./workspace-init.js";
import pkg from "../package.json" with { type: "json" };

const args = parseCliArgs(process.argv.slice(2));

if (args.help) {
  printHelp();
  process.exit(0);
}

if (args.version) {
  console.log(pkg.version);
  process.exit(0);
}

const config = await resolveServerConfig(args);
const logger = createServerLogger(config);
const serverUrl = `http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${config.port}`;
let managedOpencode: ManagedOpencodeSupervisor | null = null;

if (!config.readOnly) {
  await ensureWorkspaceFilesBestEffort(config.workspaces);
}

if (!config.opencodeBaseUrl && process.env.MOBILEWORK_MANAGE_OPENCODE === "1") {
  const workspace = config.workspaces[0];
  if (workspace?.path) {
    const managedOpencodeCwd = process.env.MOBILEWORK_MANAGED_OPENCODE_CWD?.trim() || workspace.path;
    await mkdir(managedOpencodeCwd, { recursive: true });
    const managedConfig = await prepareManagedOpencodeConfig({
      config,
      workspaceId: workspace.id,
      cwd: managedOpencodeCwd,
      inheritedConfigPath: process.env.MOBILE_CODER_CONFIG,
      inheritedConfigContent: process.env.MOBILE_CODER_CONFIG_CONTENT,
    });
    // 崩溃重拉优先复用同一端口与凭据；同端口起不来则下次重试换随机端口
    // （渲染层的引擎端点是 <server>/workspace/<id>/opencode 挂载，与端口无关）。
    let pinnedPort: number | undefined;
    let pinnedCredentials: { username: string; password: string } | undefined;
    const spawnManagedOpencode = async () => {
      try {
        const server = await createManagedOpencodeServer({
          bin: process.env.MOBILEWORK_OPENCODE_BIN,
          cwd: managedOpencodeCwd,
          projectDirectories: config.workspaces.flatMap((entry) =>
            entry.workspaceType === "remote" ? [] : [entry.path]
          ),
          excludedPorts: [config.port],
          port: pinnedPort,
          credentials: pinnedCredentials,
          env: {
            ...(process.env.MOBILEWORK_DEV_MODE ? { MOBILEWORK_DEV_MODE: process.env.MOBILEWORK_DEV_MODE } : {}),
            ...(process.env.MOBILEWORK_UI_CONTROL_DISCOVERY ? { MOBILEWORK_UI_CONTROL_DISCOVERY: process.env.MOBILEWORK_UI_CONTROL_DISCOVERY } : {}),
            MOBILEWORK_SERVER_URL: serverUrl,
            MOBILEWORK_SERVER_TOKEN: config.token,
            MOBILE_CODER_CONFIG_CONTENT: managedConfig.inlineConfig,
            MOBILE_CODER_CONFIG: managedConfig.configPath,
          },
        });
        pinnedPort = Number(new URL(server.url).port) || undefined;
        pinnedCredentials = { username: server.username, password: server.password };
        return server;
      } catch (error) {
        pinnedPort = undefined;
        throw error;
      }
    };
    const supervisor = createManagedOpencodeSupervisor({
      spawn: spawnManagedOpencode,
      onEngineReady: (server) => {
        applyManagedOpencodeConnection(config, server);
      },
      log: (level, message) => logger.log(level, message),
    });
    managedOpencode = supervisor;
    config.engineControl = {
      availability: supervisor.availability,
      attempts: supervisor.attempts,
      lastError: supervisor.lastError,
      restart: supervisor.restartNow,
    };
    const started = await supervisor.start();
    logger.log("info", `Managed OpenCode listening on ${started.url}`);
  }
}

const server = await startServer(config);

const url = `http://${config.host}:${server.port}`;
logger.log("info", `OpenWork server listening on ${url}`);

if (config.tokenSource === "generated") {
  logger.log("info", `Client token: ${config.token}`);
}

if (config.hostTokenSource === "generated") {
  logger.log("info", `Host token: ${config.hostToken}`);
}

if (config.workspaces.length === 0) {
  logger.log("info", "No workspaces configured. Add --workspace or update server.json.");
} else {
  logger.log("info", `Workspaces: ${config.workspaces.length}`);
}

if (args.verbose) {
  logger.log("info", `Config path: ${config.configPath ?? "unknown"}`);
  logger.log("info", `Read-only: ${config.readOnly ? "true" : "false"}`);
  logger.log("info", `CORS origins: ${config.corsOrigins.join(", ")}`);
  logger.log("info", `Authorized roots: ${config.authorizedRoots.join(", ")}`);
  logger.log("info", `Token source: ${config.tokenSource}`);
  logger.log("info", `Host token source: ${config.hostTokenSource}`);
}

const shutdown = () => {
  void managedOpencode?.stop();
  (server as { stop?: (closeActiveConnections?: boolean) => void }).stop?.(true);
};

process.once("SIGINT", () => {
  shutdown();
  process.exit(0);
});
process.once("SIGTERM", () => {
  shutdown();
  process.exit(0);
});
