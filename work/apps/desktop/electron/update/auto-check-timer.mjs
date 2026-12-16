// 周期自动检查更新（登录后每 4 小时再查一次）。
//
// 为什么需要：自动检查原先只在渲染层 boot 就绪（登录成功且工作区加载完毕）时触发
// 一次，四种终止形态都不会重来 —— 拥堵重试耗尽、下载/校验失败、网络探测不通、
// 信号到达时未登录。桌面客户端常驻，一次检查要等下次登录才有机会重来；本模块给
// 主进程补一条周期检查，让「已发现新版本但未装成」「重试耗尽仍未装成」在本次运行
// 内自行恢复。
//
// 边界：只负责「什么时候该再查一次」，不感知登录态与更新语义 —— tick 复用主进程
// 既有的自动检查入口，检查来源仍为 auto，因此协议、渲染层提示策略（24h 免打扰、
// 强更两段式、自动检查静默）与下载回执口径全部不变。
//
// 跳过规则见 shouldRunPeriodicAutoCheck。其中「已下载未安装」必须跳过：协调器对
// 重复检查会走「安装包已在盘上」短路分支，直接再上报一次下载成功 —— 不跳过会让
// 平台每 4 小时收到一条重复回执。
//
// 相位：restart() 把周期相位重新锚定到调用点（登录），ensure() 只保证定时器存在
// （应用启动时的兜底上弦）。tick 不做补偿：休眠或唤醒期间漏掉的周期不补，下个周期
// 照常。定时器 unref，不阻止进程退出；退出链另有 disarm。

/** 周期自动检查间隔：4 小时。 */
export const AUTO_UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

/**
 * 覆盖间隔的环境变量（真机验收用：不必等 4 小时即可观察周期行为）。
 * 仅接受不小于下限的整数毫秒，其余取值一律回落默认间隔 —— 配置写错不该退化成
 * 请求风暴。
 */
export const AUTO_CHECK_INTERVAL_ENV = "MOBILEWORK_UPDATE_AUTO_CHECK_INTERVAL_MS";

/** 环境变量覆盖的下限：挡住 0、负数与极小值造成的空转。 */
export const MIN_AUTO_UPDATE_CHECK_INTERVAL_MS = 1_000;

/** 周期检查跳过的生命周期状态：三类在途状态与已落包未安装。 */
export const PERIODIC_SKIP_STATES = Object.freeze([
  "checking",
  "downloading",
  "verifying",
  "downloaded",
]);

/**
 * 默认调度：setInterval 加 unref（不阻止进程退出），返回取消函数。
 * @param {() => void} tick
 * @param {number} ms
 * @returns {() => void}
 */
function defaultScheduleRepeat(tick, ms) {
  const handle = setInterval(tick, ms);
  handle.unref?.();
  return () => clearInterval(handle);
}

/**
 * 解析周期检查间隔（纯函数，供单测）。
 * @param {Record<string, string | undefined>} [env]
 * @returns {number}
 */
export function resolveAutoCheckIntervalMs(env = process.env) {
  const raw = env?.[AUTO_CHECK_INTERVAL_ENV];
  if (typeof raw !== "string") return AUTO_UPDATE_CHECK_INTERVAL_MS;
  const trimmed = raw.trim();
  if (!trimmed) return AUTO_UPDATE_CHECK_INTERVAL_MS;
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(value) || value < MIN_AUTO_UPDATE_CHECK_INTERVAL_MS) {
    return AUTO_UPDATE_CHECK_INTERVAL_MS;
  }
  return value;
}

/**
 * 本次周期到点时是否真的发起检查（纯函数，供单测）。
 * view 缺失（协调器未就绪）或状态为空时同样跳过。
 * @param {{ state?: string } | null | undefined} view
 * @returns {boolean}
 */
export function shouldRunPeriodicAutoCheck(view) {
  const state = view?.state;
  if (typeof state !== "string" || state.length === 0) return false;
  return !PERIODIC_SKIP_STATES.includes(state);
}

/**
 * 周期检查定时器。视图读取、tick 动作与调度实现均可注入，不依赖 Electron。
 * @param {{
 *   intervalMs?: number,
 *   getView: () => { state?: string } | null | undefined,
 *   onTick: () => unknown,
 *   log?: (message: string) => void,
 *   scheduleRepeat?: (tick: () => void, ms: number) => (() => void),
 * }} options
 */
export function createUpdateAutoCheckTimer({
  intervalMs = AUTO_UPDATE_CHECK_INTERVAL_MS,
  getView,
  onTick,
  log = () => {},
  scheduleRepeat = defaultScheduleRepeat,
}) {
  if (typeof getView !== "function" || typeof onTick !== "function") {
    throw new Error("createUpdateAutoCheckTimer: getView and onTick are required");
  }
  /** @type {null | (() => void)} */
  let cancel = null;

  async function handleTick() {
    const view = getView();
    if (!shouldRunPeriodicAutoCheck(view)) {
      log(`auto update check timer: skipped (state=${view?.state ?? "unknown"})`);
      return;
    }
    try {
      await onTick();
    } catch (error) {
      // 单次失败不影响下个周期：定时器继续走，错误只落日志。
      log(`auto update check timer: tick failed (${error instanceof Error ? error.message : String(error)})`);
    }
  }

  function arm() {
    cancel = scheduleRepeat(() => {
      void handleTick();
    }, intervalMs);
  }

  function clear() {
    if (!cancel) return;
    cancel();
    cancel = null;
  }

  return {
    /** 确保定时器存在（幂等）：应用启动时的兜底上弦。 */
    ensure() {
      if (cancel) return;
      arm();
      log(`auto update check timer armed (intervalMs=${intervalMs})`);
    },
    /** 重新起算周期（相位锚定到调用点），用于登录成功后的重锚。 */
    restart() {
      clear();
      arm();
      log(`auto update check timer restarted (intervalMs=${intervalMs})`);
    },
    /** 停表并释放句柄。 */
    disarm() {
      if (!cancel) return;
      clear();
      log("auto update check timer disarmed");
    },
    isArmed() {
      return cancel !== null;
    },
  };
}
