/** 只有此入口启动退出操作；状态机覆盖准备、服务停止及遥测收尾。 */
export function createBeforeQuitHandler({ lifecycle, prepare, stopServices, flush, quit, onError }) {
  return (event) => {
    if (lifecycle.disposed) return;
    event.preventDefault();
    lifecycle.requestQuit();
    if (lifecycle.beginDispose() !== "started") return;
    void Promise.resolve()
      .then(prepare)
      .catch(onError)
      .then(stopServices)
      .catch(onError)
      .then(flush)
      .catch(onError)
      .finally(() => {
        lifecycle.finishDispose();
        quit();
      });
  };
}
