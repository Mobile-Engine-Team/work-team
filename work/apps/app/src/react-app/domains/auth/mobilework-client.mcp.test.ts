import { afterEach, describe, expect, test } from "bun:test";

import { installBridgeMock, type MockHandle } from "../../../test/helpers/mock-window";
import {
  engineRegisterConnector,
  engineRemoveConnector,
  subscribeMcpRegistryChanges,
} from "./mobilework-client";

let windowMock: MockHandle | null = null;

afterEach(() => {
  windowMock?.restore();
  windowMock = null;
});

describe("engineRemoveConnector", () => {
  for (const requiresReload of [false, true]) {
    test(`透传配置层的删除重载判定：${requiresReload}`, async () => {
      windowMock = installBridgeMock(async () => ({ ok: true, requiresReload }));
      await expect(engineRemoveConnector("C:\\workspace", "custom-conn-test")).resolves.toEqual({
        ok: true,
        requiresReload,
      });
    });
  }

  test("returns the authoritative failure result instead of reporting success", async () => {
    windowMock = installBridgeMock(async () => ({ ok: false, error: "registry locked" }));

    await expect(engineRemoveConnector("C:\\workspace", "custom-conn-mail")).resolves.toEqual({
      ok: false,
      error: "registry locked",
    });
  });

  test("requests global deletion even when no local workspace root is available", async () => {
    const calls: Array<{ action: string; payload: unknown }> = [];
    windowMock = installBridgeMock(async (action, payload) => {
      calls.push({ action, payload });
      return { ok: true, requiresReload: false };
    });

    await expect(engineRemoveConnector("", "custom-conn-mail")).resolves.toEqual({ ok: true, requiresReload: false });
    expect(calls).toEqual([
      {
        action: "engine:removeConnector",
        payload: { projectDir: "", serverName: "custom-conn-mail" },
      },
    ]);
  });
});

describe("MCP registry change notifications", () => {
  test("notifies every mounted registry consumer after connector enablement changes", async () => {
    windowMock = installBridgeMock(async (action) =>
      action === "engine:removeConnector" ? { ok: true, requiresReload: true } : { ok: true },
    );
    let firstChanges = 0;
    let secondChanges = 0;
    const unsubscribeFirst = subscribeMcpRegistryChanges(() => {
      firstChanges += 1;
    });
    const unsubscribeSecond = subscribeMcpRegistryChanges(() => {
      secondChanges += 1;
    });

    await expect(
      engineRegisterConnector("C:\\workspace", "custom-conn-mail", {
        type: "local",
        command: ["mail-server"],
        enabled: false,
      }),
    ).resolves.toEqual({ ok: true });
    expect(firstChanges).toBe(1);
    expect(secondChanges).toBe(1);

    await expect(engineRemoveConnector("C:\\workspace", "custom-conn-mail")).resolves.toEqual({ ok: true, requiresReload: true });
    expect(firstChanges).toBe(2);
    expect(secondChanges).toBe(2);

    unsubscribeFirst();
    await engineRegisterConnector("C:\\workspace", "custom-conn-mail", {
      type: "local",
      command: ["mail-server"],
      enabled: true,
    });
    expect(firstChanges).toBe(2);
    expect(secondChanges).toBe(3);
    unsubscribeSecond();
  });
});
