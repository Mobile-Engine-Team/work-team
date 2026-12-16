import { exponentialDelays, sleep } from "@/app/lib/backoff";

const delays = exponentialDelays({ baseMs: 1000, maxMs: 30_000, attempts: 6 });

/** 订阅持续恢复；长时间健康连接后重置退避。只重建订阅，不重发审批决定。 */
export async function maintainApprovalConnection(options: {
  signal: AbortSignal;
  connect: (connected: () => void) => Promise<void>;
  disconnected: () => void;
  wait?: typeof sleep;
  now?: () => number;
}) {
  const wait = options.wait ?? sleep;
  const now = options.now ?? Date.now;
  let failures = 0;
  while (!options.signal.aborted) {
    let connectedAt: number | undefined;
    try {
      await options.connect(() => { connectedAt = now(); });
    } catch (error) {
      if (!options.signal.aborted) console.warn("[venusguard-approval] stream disconnected", error);
    } finally {
      options.disconnected();
    }
    if (options.signal.aborted) return;
    if (connectedAt !== undefined && now() - connectedAt >= 60_000) failures = 0;
    const delay = delays[Math.min(failures, delays.length - 1)];
    failures += 1;
    console.debug(`[retry] venusguard-approval-stream attempt ${failures}/continuous`);
    try { await wait(delay, options.signal); }
    catch (error) { if (!options.signal.aborted) throw error; }
  }
}
