import { describe, expect, test } from "bun:test";

import {
  ensureTokenBalanceAllowsSend,
  fetchRemainTokenPointForPreflight,
  isRemainPointBalanceDepleted,
} from "../src/react-app/domains/session/status/token-quota-preflight";
import { useTokenQuotaStore } from "../src/react-app/domains/session/status/token-quota-store";

describe("isRemainPointBalanceDepleted", () => {
  test("blocks a finite balance at or below zero", () => {
    expect(isRemainPointBalanceDepleted(null)).toBe(false);
    expect(isRemainPointBalanceDepleted(0)).toBe(true);
    expect(isRemainPointBalanceDepleted(-1)).toBe(true);
    expect(isRemainPointBalanceDepleted(-0.01)).toBe(true);
    expect(isRemainPointBalanceDepleted(1)).toBe(false);
    expect(isRemainPointBalanceDepleted(1_000_000)).toBe(false);
    expect(isRemainPointBalanceDepleted(Number.NaN)).toBe(false);
  });
});

const userModelDeps = {
  loadUserModelIds: async () => new Set(["my-custom"]),
};

describe("ensureTokenBalanceAllowsSend", () => {
  test("blocks and marks exceeded when balance is below zero", async () => {
    const exceeded: string[] = [];
    const allowed = await ensureTokenBalanceAllowsSend("ses_neg", {
      ...userModelDeps,
      providerId: "platform",
      fetchBalance: async () => ({ ok: true, balance: -1, total: null }),
      markExceeded: (id) => {
        exceeded.push(id);
      },
    });
    expect(allowed).toBe(false);
    expect(exceeded).toEqual(["ses_neg"]);
  });

  test("blocks and marks exceeded when balance is zero", async () => {
    const exceeded: string[] = [];
    const allowed = await ensureTokenBalanceAllowsSend("ses_zero", {
      ...userModelDeps,
      providerId: "platform",
      fetchBalance: async () => ({ ok: true, balance: 0, total: null }),
      markExceeded: (id) => {
        exceeded.push(id);
      },
    });
    expect(allowed).toBe(false);
    expect(exceeded).toEqual(["ses_zero"]);
  });

  test("does not block when balance is null", async () => {
    const exceeded: string[] = [];
    const allowed = await ensureTokenBalanceAllowsSend("ses_2", {
      ...userModelDeps,
      providerId: "platform",
      fetchBalance: async () => ({ ok: true, balance: null, total: null }),
      markExceeded: (id) => {
        exceeded.push(id);
      },
    });
    expect(allowed).toBe(true);
    expect(exceeded).toEqual([]);
  });

  test("allows send when balance is positive", async () => {
    const exceeded: string[] = [];
    const allowed = await ensureTokenBalanceAllowsSend("ses_3", {
      ...userModelDeps,
      providerId: "platform",
      fetchBalance: async () => ({ ok: true, balance: 1, total: null }),
      markExceeded: (id) => {
        exceeded.push(id);
      },
    });
    expect(allowed).toBe(true);
    expect(exceeded).toEqual([]);
  });

  test("does not block on fetch failure", async () => {
    const exceeded: string[] = [];
    const allowed = await ensureTokenBalanceAllowsSend("ses_4", {
      ...userModelDeps,
      providerId: "platform",
      fetchBalance: async () => ({ ok: false, error: "network" }),
      markExceeded: (id) => {
        exceeded.push(id);
      },
    });
    expect(allowed).toBe(true);
    expect(exceeded).toEqual([]);
  });

  test("times out a slow balance query and allows send", async () => {
    const exceeded: string[] = [];
    const allowed = await ensureTokenBalanceAllowsSend("ses_slow", {
      ...userModelDeps,
      providerId: "platform",
      preflightTimeoutMs: 20,
      fetchBalance: () => new Promise(() => {}),
      markExceeded: (id) => {
        exceeded.push(id);
      },
    });
    expect(allowed).toBe(true);
    expect(exceeded).toEqual([]);
  });

  test("late depleted result after timeout does not block the already-allowed send", async () => {
    const raced = await fetchRemainTokenPointForPreflight(
      () => new Promise((resolve) => {
        setTimeout(() => resolve({ ok: true, balance: 0, total: null }), 50);
      }),
      10,
    );
    expect(raced).toEqual({ ok: false, error: "remainTokenPoint preflight timeout" });
  });

  test("skips balance and soft gate for user-custom provider", async () => {
    let fetchCalls = 0;
    let bannerShown = false;
    const allowed = await ensureTokenBalanceAllowsSend("ses_custom", {
      ...userModelDeps,
      providerId: "my-custom",
      isExceeded: () => true,
      showExceededBanner: () => {
        bannerShown = true;
      },
      fetchBalance: async () => {
        fetchCalls += 1;
        return { ok: true, balance: 0, total: null };
      },
      markExceeded: () => {
        throw new Error("should not mark");
      },
    });
    expect(allowed).toBe(true);
    expect(fetchCalls).toBe(0);
    expect(bannerShown).toBe(false);
  });

  test("soft-gates exceeded platform provider without re-fetch when skipBalanceCheck", async () => {
    let fetchCalls = 0;
    let bannerShown = false;
    const allowed = await ensureTokenBalanceAllowsSend("ses_soft", {
      ...userModelDeps,
      providerId: "platform",
      skipBalanceCheck: true,
      isExceeded: () => true,
      showExceededBanner: () => {
        bannerShown = true;
      },
      fetchBalance: async () => {
        fetchCalls += 1;
        return { ok: true, balance: 99, total: null };
      },
    });
    expect(allowed).toBe(false);
    expect(bannerShown).toBe(true);
    expect(fetchCalls).toBe(0);
  });

  test("dismissed episode lets a new send through and resets the quota store", async () => {
    useTokenQuotaStore.setState({
      exceeded: true,
      bannerVisible: false,
      bannerDismissed: true,
      sessionId: "ses_old",
    });
    const allowed = await ensureTokenBalanceAllowsSend("ses_retry", {
      ...userModelDeps,
      providerId: "platform",
      fetchBalance: async () => ({ ok: true, balance: 12, total: null }),
    });
    expect(allowed).toBe(true);
    expect(useTokenQuotaStore.getState()).toMatchObject({
      exceeded: false,
      bannerVisible: false,
      bannerDismissed: false,
      sessionId: null,
    });
  });
});
