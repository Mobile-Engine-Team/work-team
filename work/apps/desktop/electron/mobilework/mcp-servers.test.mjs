// MCP connector 全局注册表(mcp-servers.mjs)的行为契约测试。
// 覆盖:读写往返/SM4 加密/损坏语义/revision 稳定性/注入状态矩阵/
// 删除孤儿清理/每工作区开关/存量收编(去重、幂等、jsonc 清段)。
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import * as mcpServers from "./mcp-servers.mjs";
import { _resetVaultKeyAdapter, setVaultKeyAdapter } from "./secret-vault.mjs";

// Deterministic 16-byte DEK so SM4 round-trips without a real OS keychain
// (mirrors store.test.mjs); sm-crypto still performs the real transforms.
const FAKE_DEK = Buffer.from("0123456789abcdef0123456789abcdef", "hex");

let tempDir = "";

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "mobilework-mcp-servers-test-"));
  mcpServers.setMcpServersRegistryPath(path.join(tempDir, "mcp-servers.json"));
  setVaultKeyAdapter({ getDek: () => FAKE_DEK });
});

afterEach(async () => {
  mcpServers._resetMcpServersRegistryPath();
  _resetVaultKeyAdapter();
  if (tempDir && existsSync(tempDir)) {
    await rm(tempDir, { recursive: true, force: true });
  }
});

const quietLogger = { log() {}, warn() {} };

async function writeJsonc(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2), "utf8");
}

describe("registry read/write round-trip", () => {
  it("删除从未连接的工具只清定义，不要求重载", async () => {
    await mcpServers.saveConnectorMeta("custom-never-connected", {
      custom: { id: "custom-never-connected", mcp: { type: "remote", url: "http://127.0.0.1/mcp" } },
    });
    const result = await mcpServers.removeMcpServer("custom-never-connected");
    assert.equal(result.ok, true);
    assert.equal(result.requiresReload, false);
    assert.equal((await mcpServers.listMcpServers()).servers["custom-never-connected"], undefined);
  });

  for (const enabled of [true, false]) {
    it(`删除已注册工具仍要求重载（enabled:${enabled}）`, async () => {
      await mcpServers.upsertMcpServer("registered", {
        server: { type: "remote", url: "http://127.0.0.1/mcp", enabled },
      });
      assert.equal((await mcpServers.removeMcpServer("registered")).requiresReload, true);
      assert.equal((await mcpServers.listMcpServers()).servers.registered, undefined);
    });
  }

  it("重复删除不存在的工具不要求重载", async () => {
    assert.equal((await mcpServers.removeMcpServer("missing")).requiresReload, false);
  });

  it("upsert + list returns decrypted secrets and stable revision", async () => {
    await mcpServers.upsertMcpServer("notion", {
      server: { type: "remote", url: "https://mcp.example/x", enabled: true },
      secrets: { apiKey: "sk-live-123" },
    });
    const first = await mcpServers.listMcpServers();
    assert.equal(first.servers.notion.secrets?.apiKey, "sk-live-123");

    // 落盘为密文(mw-sm4: 前缀),不落明文。
    const raw = JSON.parse(await readFile(mcpServers.mcpServersRegistryPath(), "utf8"));
    assert.match(raw.servers.notion.secrets.apiKey, /^mw-sm4:/);

    // revision 对相同内容稳定。
    const second = await mcpServers.listMcpServers();
    assert.equal(first.revision, second.revision);
  });

  it("disconnected keeps the definition (enabled:false)", async () => {
    await mcpServers.upsertMcpServer("notion", {
      server: { type: "remote", url: "https://mcp.example/x", enabled: true },
    });
    await mcpServers.upsertMcpServer("notion", {
      server: { type: "remote", url: "https://mcp.example/x", enabled: false },
    });
    const { servers } = await mcpServers.listMcpServers();
    assert.equal(servers.notion.server?.enabled, false);
    assert.ok(servers.notion.server?.url, "断开后定义必须保留");
  });

  it("corrupt registry: store read throws, safe read returns empty, writes refuse", async () => {
    await writeFile(mcpServers.mcpServersRegistryPath(), "{ truncated", "utf8");
    await assert.rejects(() => mcpServers.listMcpServers(), /mcpConfigReadFailed/);
    const safe = await mcpServers.readMcpServersRegistrySafe(quietLogger);
    assert.deepEqual(safe.servers, {});
    // fail-closed:损坏时拒绝写(不会把空列表固化回盘)。
    await assert.rejects(() => mcpServers.upsertMcpServer("x", {
      server: { type: "remote", url: "https://x.example" },
    }), /mcpConfigReadFailed/);
  });

  it("removeMcpServer clears per-workspace override orphans", async () => {
    await mcpServers.upsertMcpServer("notion", {
      server: { type: "remote", url: "https://mcp.example/x", enabled: true },
    });
    await mcpServers.setWorkspaceEnabled("notion", "ws_a", false);
    await mcpServers.setWorkspaceEnabled("notion", "ws_b", false);
    await mcpServers.setWorkspaceEnabled("kept", "ws_b", false);
    await mcpServers.upsertMcpServer("kept", {
      server: { type: "remote", url: "https://mcp.example/kept", enabled: true },
    });

    await mcpServers.removeMcpServer("notion");

    const { servers, workspaceOverrides } = await mcpServers.listMcpServers();
    assert.equal(servers.notion, undefined);
    assert.deepEqual(workspaceOverrides.ws_a, undefined, "notion 拔除后 ws_a 覆盖应整键删除");
    assert.deepEqual(workspaceOverrides.ws_b, { disabled: ["kept"] }, "ws_b 里其它工具的禁用保留");
  });
});

describe("injectableMcpServers effective-enabled matrix", () => {
  it("connected+not disabled → true; workspace-disabled → false (entry kept)", async () => {
    const registry = {
      servers: {
        notion: { server: { type: "remote", url: "u1", enabled: true } },
        jira: { server: { type: "remote", url: "u2", enabled: true } },
        off: { server: { type: "remote", url: "u3", enabled: false } },
        metaOnly: { secrets: { apiKey: "x" } },
      },
      workspaceOverrides: { ws_a: { disabled: ["jira"] } },
    };
    const injected = mcpServers.injectableMcpServers(registry, "ws_a");
    assert.equal(injected.notion.enabled, true);
    assert.equal(injected.jira.enabled, false, "本工作区停用 → 注入 enabled:false");
    assert.ok(injected.jira.url, "停用条目保留,不过滤");
    assert.equal(injected.off.enabled, false, "全局断开 → enabled:false 且定义保留");
    assert.equal(injected.metaOnly, undefined, "纯 meta 条目不注入");
    // 其他工作区不受 ws_a 的禁用影响。
    const other = mcpServers.injectableMcpServers(registry, "ws_b");
    assert.equal(other.jira.enabled, true);
  });
});

describe("resolveWorkspaceIdByPath", () => {
  it("matches server.json entry (path-insensitive on Windows) and falls back to stable id", async () => {
    const serverConfigPath = path.join(tempDir, "server.json");
    const wsPath = path.join(tempDir, "ws-a");
    await writeJsonc(serverConfigPath, { workspaces: [{ id: "ws_registered", path: wsPath }] });
    assert.equal(await mcpServers.resolveWorkspaceIdByPath(serverConfigPath, wsPath.toUpperCase()), "ws_registered");
    const unregistered = path.join(tempDir, "ws-new");
    assert.match(
      await mcpServers.resolveWorkspaceIdByPath(serverConfigPath, unregistered),
      /^ws_[0-9a-f]{12}$/,
    );
  });
});

describe("absorbLegacyWorkspaceMcp", () => {
  it("absorbs workspace jsonc mcp sections + overlay meta, strips jsonc, idempotent", async () => {
    const wsA = path.join(tempDir, "ws-a");
    const wsB = path.join(tempDir, "ws-b");
    const wsAConfig = path.join(wsA, ".opencode", "opencode.jsonc");
    const wsBConfig = path.join(wsB, ".opencode", "opencode.jsonc");
    // 同名条目:wsB 定义更完整(多 headers)→ 收编保留 wsB 版。
    await writeJsonc(wsAConfig, {
      agent: { ask: true },
      mcp: { notion: { type: "remote", url: "https://mcp.example/x" } },
    });
    await writeJsonc(wsBConfig, {
      mcp: {
        notion: { type: "remote", url: "https://mcp.example/x", headers: { Authorization: "Bearer t" } },
        jira: { type: "remote", url: "https://mcp.example/j" },
      },
    });

    // overlay:secrets/custom/connected 上移(账号 × 工作区两级目录)。
    const overlayRoot = path.join(tempDir, "data");
    const overlayA = path.join(overlayRoot, "acc1", "connectors", "registry", "wsA.json");
    await writeJsonc(overlayA, {
      notion: {
        connected: true,
        lifecycleState: "connected",
        secrets: { apiKey: "sk-overlay" },
        custom: { id: "notion", name: "Notion", category: "外部", group: "external" },
      },
    });

    const serverConfigPath = path.join(tempDir, "server.json");
    await writeJsonc(serverConfigPath, { workspaces: [] });

    const first = await mcpServers.absorbLegacyWorkspaceMcp({
      workspacePaths: [wsA, wsB],
      overlayRoots: [overlayRoot],
      serverConfigPath,
      logger: quietLogger,
    });

    assert.ok(first.absorbedNames.includes("notion"));
    assert.ok(first.absorbedNames.includes("jira"));
    assert.ok(first.workspaces.every((w) => w.ok));

    const { servers } = await mcpServers.listMcpServers();
    // 更完整定义胜出(headers 保留)+ overlay meta 上移 + connected → enabled。
    assert.equal(servers.notion.server?.headers?.Authorization, "Bearer t");
    assert.equal(servers.notion.server?.enabled, true);
    assert.equal(servers.notion.secrets?.apiKey, "sk-overlay");
    assert.equal(servers.notion.custom?.id, "notion");

    // jsonc 的 mcp 段被清空(wsA 只剩 agent),wsB 的整个 mcp 键被删除。
    const aAfter = JSON.parse(await readFile(wsAConfig, "utf8"));
    assert.equal(aAfter.mcp, undefined);
    assert.deepEqual(aAfter.agent, { ask: true }, "非 mcp 内容不动");
    const bAfter = JSON.parse(await readFile(wsBConfig, "utf8"));
    assert.equal(bAfter.mcp, undefined);

    // 恢复件落盘(原 jsonc mcp 段按工作区记录)。
    assert.ok(existsSync(mcpServers.mcpServersAbsorbBackupPath()));

    // 幂等:二次执行全 noop,无新增收编。
    const second = await mcpServers.absorbLegacyWorkspaceMcp({
      workspacePaths: [wsA, wsB],
      overlayRoots: [overlayRoot],
      serverConfigPath,
      logger: quietLogger,
    });
    assert.deepEqual(second.absorbedNames, []);
    assert.equal(second.workspaces.length, 0);
  });
});

describe("syncMcpServersToWorkspaces (registry → workspace jsonc projection)", () => {
  it("projects effective entries per workspace, absorbs hand-added ones, removes stale, idempotent", async () => {
    const wsA = path.join(tempDir, "ws-a");
    const wsB = path.join(tempDir, "ws-b");
    const wsAConfig = path.join(wsA, ".opencode", "opencode.jsonc");
    await writeJsonc(wsAConfig, { agent: { ask: true } });
    // wsB 无 jsonc(新工作区,投影应跳过 missing,不凭空建文件)。
    const serverConfigPath = path.join(tempDir, "server.json");
    await writeJsonc(serverConfigPath, {
      workspaces: [
        { id: "ws_a_id", path: wsA },
        { id: "ws_b_id", path: wsB },
      ],
    });

    await mcpServers.upsertMcpServer("notion", {
      server: { type: "remote", url: "https://mcp.example/x", enabled: true },
    });
    await mcpServers.setWorkspaceEnabled("notion", "ws_a_id", false);

    const first = await mcpServers.syncMcpServersToWorkspaces({
      workspacePaths: [wsA, wsB],
      serverConfigPath,
      logger: quietLogger,
    });
    const aAfter = JSON.parse(await readFile(wsAConfig, "utf8"));
    // wsA 已禁用 → 条目投影为 enabled:false(保留);非 mcp 内容不动。
    assert.equal(aAfter.mcp.notion.enabled, false);
    assert.equal(aAfter.mcp.notion.url, "https://mcp.example/x");
    assert.deepEqual(aAfter.agent, { ask: true });

    // wsB 此前无配置文件:注册表非空 → ensureMobileworkConfig 建文件再投影
    // (否则新建/从未打开的工作区永远拿不到工具——引擎逐目录读的是活文件)。
    const bProjected = JSON.parse(await readFile(path.join(wsB, ".opencode", "opencode.jsonc"), "utf8"));
    assert.equal(bProjected.mcp.notion.enabled, true, "未禁用的工作区投影 enabled:true");

    // 手工添加条目(非投影产物):sync 保留不误删,也不即时收编(收编只在启动
    // absorb 一次性做——否则删除后的 jsonc 残留会被当新条目复活)。
    await writeJsonc(path.join(wsB, ".opencode", "opencode.jsonc"), {
      mcp: { handTool: { type: "remote", url: "https://hand.example" } },
    });
    await mcpServers.syncMcpServersToWorkspaces({
      workspacePaths: [wsA, wsB],
      serverConfigPath,
      logger: quietLogger,
    });
    const listed = await mcpServers.listMcpServers();
    assert.equal(listed.servers.handTool, undefined, "运行中手工条目不被 sync 即时收编");
    const bAfterHand = JSON.parse(await readFile(path.join(wsB, ".opencode", "opencode.jsonc"), "utf8"));
    assert.equal(bAfterHand.mcp.handTool.url, "https://hand.example", "手工条目在原地保留");

    // 全局删除 → 台账判据:仅投影产物被清除,手工条目不受影响。
    await mcpServers.removeMcpServer("notion");
    await mcpServers.syncMcpServersToWorkspaces({
      workspacePaths: [wsA, wsB],
      serverConfigPath,
      logger: quietLogger,
    });
    const aClean = JSON.parse(await readFile(wsAConfig, "utf8"));
    assert.equal(aClean.mcp, undefined, "投影条目删除后 mcp 段整键移除");
    assert.deepEqual(aClean.agent, { ask: true }, "非 mcp 内容始终不动");
    const bClean = JSON.parse(await readFile(path.join(wsB, ".opencode", "opencode.jsonc"), "utf8"));
    assert.equal(bClean.mcp.handTool.url, "https://hand.example", "手工条目在删除投影后仍保留");
  });
});
