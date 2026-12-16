/**
 * 一次性工作区提示队列（渲染层启动后经 `workspaceTakeNotices` drain 一次）。
 *
 * 两类来源，都是「用户需要知道、但只在启动时说得清」的事：
 *
 * - `ignored-registration`：server.json 里不属于当前账号（或无法确认真实路径）的
 *   本地登记，在启动恢复/列表刷新时被过滤掉。磁盘文件保留，列表里却消失了——
 *   用户需要一个出口去重新选择目录，否则只会以为是「工作区丢了」。
 * - `legacy-claim`：升级到多账号隔离后首次登录，把升级前的共享数据整树复制进当前
 *   账号根（原数据保留，回退旧版本仍可读）。磁盘会额外占用一份，用户应当知情。
 *
 * 纪律：一次性（drain 后清空）、按路径去重、条数封顶，避免每次刷新都弹提示。
 */

/** @typedef {{ kind: "ignored-registration", count: number, paths: string[] }} IgnoredRegistrationNotice */
/** @typedef {{ kind: "legacy-claim", itemCount: number }} LegacyClaimNotice */

/**
 * @param {{ maxPaths?: number }} [options] maxPaths：单条提示里最多带几个路径（去重后）
 */
export function createWorkspaceNoticeQueue({ maxPaths = 20 } = {}) {
  /** @type {Map<string, string>} path -> reason（本批待下发的） */
  const ignored = new Map();
  /** 本进程内已经提示过的路径：刷新会重复触发同一批跳过，不能反复打扰。 */
  const reported = new Set();
  /** @type {LegacyClaimNotice | null} */
  let legacyClaim = null;

  return {
    /**
     * 记录一条被过滤掉的工作区登记（同一路径只记一次）。
     * @param {{ path: string, reason: string }} skip
     */
    addIgnoredRegistration({ path, reason }) {
      const key = String(path ?? "").trim();
      if (!key || ignored.has(key) || reported.has(key)) return;
      if (ignored.size >= maxPaths) return;
      ignored.set(key, String(reason ?? ""));
      reported.add(key);
    },

    /**
     * 记录一次旧数据领取。只在真的复制了内容时记一条，重复领取（幂等）不重复提示。
     * @param {{ itemCount: number }} claim
     */
    addLegacyClaim({ itemCount }) {
      if (itemCount <= 0) return;
      legacyClaim = { kind: "legacy-claim", itemCount };
    },

    /**
     * 取走全部提示并清空（渲染层启动时调用一次）。
     * @returns {(IgnoredRegistrationNotice | LegacyClaimNotice)[]}
     */
    drain() {
      /** @type {(IgnoredRegistrationNotice | LegacyClaimNotice)[]} */
      const notices = [];
      if (ignored.size > 0) {
        notices.push({ kind: "ignored-registration", count: ignored.size, paths: [...ignored.keys()] });
      }
      if (legacyClaim) notices.push(legacyClaim);
      ignored.clear();
      legacyClaim = null;
      return notices;
    },
  };
}
