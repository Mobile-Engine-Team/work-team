/** 保留既有退出等待预算；发送过信号不等于进程已经退出。 */
export async function stopOwnedChild(state, options = {}) {
  const child = state.child;
  if (!child) return;
  const wait = options.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const exited = () => child.exitCode != null || child.signalCode != null || !child.pid;
  const release = () => {
    if (state.child === child) { state.child = null; state.childExited = true; }
  };
  if (exited()) { release(); return; }
  if (options.requestShutdown) {
    try { if (await options.requestShutdown()) await wait(750); }
    catch { /* 沿用既有策略，继续尝试进程信号。 */ }
  }
  if (!exited()) {
    child.kill("SIGTERM");
    await wait(500);
    if (!exited()) child.kill("SIGKILL");
  }
  if (!exited()) throw new Error("子进程尚未退出，保留归属等待退出或重试关闭");
  release();
}
