export type AccountLogoutActions = {
  abortCurrentSession?: () => Promise<void>;
  logout: () => Promise<void>;
  /** 登出成功后的收尾（关确认弹窗等）；失败路径不调用。 */
  onLoggedOut: () => void;
  onBusyChange: (busy: boolean) => void;
};

export async function runAccountLogoutFromUi(
  action: () => Promise<void>,
  onFailure: () => void,
): Promise<void> {
  try {
    await action();
  } catch {
    onFailure();
  }
}

export function createAccountLogoutRunner() {
  let active: Promise<void> | null = null;

  const run = (actions: AccountLogoutActions): Promise<void> => {
    if (active) return active;

    actions.onBusyChange(true);
    const pending = (async () => {
      if (actions.abortCurrentSession) await actions.abortCurrentSession();
      await actions.logout();
      actions.onLoggedOut();
    })().finally(() => {
      active = null;
      actions.onBusyChange(false);
    });
    active = pending;
    return pending;
  };

  return { run };
}
