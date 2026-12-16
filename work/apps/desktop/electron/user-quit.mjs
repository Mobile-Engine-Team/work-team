/**
 * 关闭按钮的「退出」与托盘退出共用任务确认；系统退出仍由原生命周期处理。
 * @param {{
 *   lifecycle: ReturnType<typeof import("./quit-lifecycle.mjs").createQuitLifecycle>,
 *   getActiveSessionCount: () => number,
 *   showMainWindow: () => Promise<void>,
 *   sendCloseConfirmation: () => void,
 *   quitApp: () => void,
 *   onError: (error: unknown) => void,
 * }} options
 */
export function createUserQuitHandler({
  lifecycle,
  getActiveSessionCount,
  showMainWindow,
  sendCloseConfirmation,
  quitApp,
  onError,
}) {
  return async function requestUserQuit() {
    if (lifecycle.isQuitting) return;
    // 已弹出的确认必须由用户应答，任务此时结束也不能让第二次点击绕过确认。
    if (lifecycle.confirmationPending || getActiveSessionCount() > 0) {
      const shouldNotify = lifecycle.requestCloseConfirmation();
      try {
        // 托盘退出时窗口可能已隐藏；重复请求也要让已有确认框重新可见。
        await showMainWindow();
        if (shouldNotify && lifecycle.confirmationPending) sendCloseConfirmation();
      } catch (error) {
        if (shouldNotify) lifecycle.resolveCloseConfirmation(false);
        onError(error);
      }
      return;
    }
    lifecycle.requestQuit();
    quitApp();
  };
}
