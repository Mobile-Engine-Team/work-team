import { afterAll, describe, expect, test } from "bun:test";

import { useTokenQuotaStore } from "../src/react-app/domains/session/status/token-quota-store";

// bun test 全部文件共享同一进程：末个用例把共享 store 留在 exceeded 态，
// 不复位就会泄漏给后续文件（实测 token-quota-preflight 的 6 个软闸用例整组变红）。
afterAll(() => {
  useTokenQuotaStore.setState({
    exceeded: false,
    bannerVisible: false,
    bannerDismissed: false,
    sessionId: null,
  });
});

describe("token-quota-store dismiss vs later 429", () => {
  test("first markExceeded shows the banner", () => {
    useTokenQuotaStore.setState({
      exceeded: false,
      bannerVisible: false,
      bannerDismissed: false,
      sessionId: null,
    });
    useTokenQuotaStore.getState().markExceeded("ses_1");
    const quota = useTokenQuotaStore.getState();
    expect(quota.exceeded).toBe(true);
    expect(quota.bannerVisible).toBe(true);
    expect(quota.bannerDismissed).toBe(false);
    expect(quota.sessionId).toBe("ses_1");
  });

  test("dismiss hides banner but keeps exceeded; later markExceeded does not re-open", () => {
    useTokenQuotaStore.setState({
      exceeded: false,
      bannerVisible: false,
      bannerDismissed: false,
      sessionId: null,
    });
    useTokenQuotaStore.getState().markExceeded("ses_1");
    useTokenQuotaStore.getState().dismissBanner();
    let quota = useTokenQuotaStore.getState();
    expect(quota.bannerVisible).toBe(false);
    expect(quota.bannerDismissed).toBe(true);
    expect(quota.exceeded).toBe(true);

    useTokenQuotaStore.getState().markExceeded("ses_1");
    quota = useTokenQuotaStore.getState();
    expect(quota.bannerVisible).toBe(false);
    expect(quota.exceeded).toBe(true);
    expect(quota.bannerDismissed).toBe(true);
  });

  test("prepareSendRetry starts a new episode so the next markExceeded can show", () => {
    useTokenQuotaStore.setState({
      exceeded: true,
      bannerVisible: false,
      bannerDismissed: true,
      sessionId: "ses_1",
    });
    useTokenQuotaStore.getState().prepareSendRetry();
    expect(useTokenQuotaStore.getState()).toMatchObject({
      exceeded: false,
      bannerVisible: false,
      bannerDismissed: false,
      sessionId: null,
    });
    useTokenQuotaStore.getState().markExceeded("ses_2");
    const quota = useTokenQuotaStore.getState();
    expect(quota.bannerVisible).toBe(true);
    expect(quota.exceeded).toBe(true);
  });
});
