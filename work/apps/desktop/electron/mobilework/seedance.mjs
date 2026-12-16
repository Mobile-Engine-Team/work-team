// Seedance A2A client — runs in the Electron MAIN process so the long-lived
// SSE stream (minutes to ~15 min) and cross-origin HTTP are unaffected by
// browser CORS / mixed-content rules. Speaks A2A (JSON-RPC 2.0 over HTTP, with
// text/event-stream responses) per a2a-seedance.md.
//
// Streaming to the renderer mirrors the terminal pattern (main.mjs): each parsed
// A2A event is pushed via event.sender.send("mobilework:seedance:event", ...).

const DEFAULT_SCENARIO = "seedance";
// Sliding inactivity window: if no SSE chunk arrives for this long, treat the
// stream as dead. Plus a hard cap so a wedged connection can't run forever.
const IDLE_TIMEOUT_MS = 10 * 60 * 1000; // 10 min without any chunk → fail (queued/long gen can be quiet)
const HARD_CAP_MS = 35 * 60 * 1000; // absolute ceiling
// A reverse proxy / gateway in front of the Seedance service often kills a long
// SSE response during the quiet video-generation phase (~60s idle timeout). The
// A2A `tasks/resubscribe` method reconnects and replays in-process events, so we
// auto-resubscribe on a mid-task socket drop. Bounded so a wedged server can't
// loop forever; the hard cap above still applies across all reconnects.
const MAX_RECONNECTS = 20;
const RECONNECT_DELAY_MS = 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// taskId → { controller, webContentsId } so cancel()/cleanup can abort.
const active = new Map();
let identityGeneration = 0;

// Node's built-in fetch (undici) defaults to a ~5-min bodyTimeout/headersTimeout
// and aborts the request body if no bytes arrive in that window — which kills a
// long Seedance SSE stream that can go minutes between events (queued / long
// generation) with the opaque message "terminated". Build a dispatcher with
// those timeouts disabled. Resolved lazily; falls back to plain fetch if undici
// isn't importable in this runtime.
let noTimeoutDispatcher;
let dispatcherResolved = false;
async function getNoTimeoutDispatcher() {
  if (dispatcherResolved) return noTimeoutDispatcher;
  dispatcherResolved = true;
  try {
    const undici = await import("undici");
    if (undici?.Agent) {
      noTimeoutDispatcher = new undici.Agent({
        bodyTimeout: 0, // no inactivity timeout on the response body (SSE)
        headersTimeout: 0, // no timeout waiting for response headers
        keepAliveTimeout: 60_000,
      });
    }
  } catch {
    noTimeoutDispatcher = undefined;
  }
  return noTimeoutDispatcher;
}

/** Friendly Chinese message for known A2A JSON-RPC error codes. */
function describeRpcError(code, message) {
  switch (code) {
    case -32006:
      return "短剧视频服务未启用或初始化失败（服务端未配置）。";
    case -32007:
      return "请求的场景未在该服务端开放。";
    case -32001:
      return "任务不存在（服务可能已重启）。";
    case -32002:
      return "任务已结束，无法取消。";
    case -32003:
      return "同名任务已存在且未结束。";
    case -32602:
      return "请求参数不合法。";
    default:
      return message || `服务返回错误（${code ?? "?"}）。`;
  }
}

function trimTrailingSlash(url) {
  return String(url || "").replace(/\/+$/, "");
}

/** Resolve an asset URL: absolute http(s) as-is; `/data/...` → prefix baseUrl. */
export function resolveAssetUrl(baseUrl, url) {
  const u = String(url || "").trim();
  if (!u) return "";
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith("/")) return `${trimTrailingSlash(baseUrl)}${u}`;
  return u;
}

/** GET the A2A Agent Card for discovery / scenario validation. */
export async function discover({ baseUrl }) {
  const base = trimTrailingSlash(baseUrl);
  if (!base) return { ok: false, error: "未配置服务地址" };
  try {
    const res = await fetch(`${base}/.well-known/agent.json`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { ok: false, error: `发现失败（HTTP ${res.status}）` };
    const card = await res.json();
    const skills = Array.isArray(card?.skills) ? card.skills : [];
    const hasSeedance = skills.some((s) => String(s?.id || "").includes("seedance"));
    return { ok: true, card, hasSeedance };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Normalize an A2A Task snapshot / artifact into renderer-facing events. */
function* extractEvents(taskSnapshot, baseUrl) {
  if (!taskSnapshot || typeof taskSnapshot !== "object") return;
  const state = taskSnapshot.status?.state;
  if (state) {
    yield { kind: "status", state, metadata: taskSnapshot.metadata ?? null };
  }
  const artifacts = Array.isArray(taskSnapshot.artifacts) ? taskSnapshot.artifacts : [];
  for (const artifact of artifacts) {
    const parts = Array.isArray(artifact?.parts) ? artifact.parts : [];
    for (const part of parts) {
      const data = part?.data;
      if (!data || typeof data !== "object") continue;
      const kind = data.kind;
      if (kind === "expert_card" && data.expert_card) {
        yield { kind: "expert_card", expert_card: data.expert_card };
      } else if (kind === "agent_lifecycle" && data.lifecycle) {
        // Normalize artifact urls inside the lifecycle event for direct use.
        const event = data.lifecycle.event ?? data.lifecycle;
        const evtArtifacts = Array.isArray(event?.artifacts) ? event.artifacts : [];
        for (const a of evtArtifacts) {
          if (a && typeof a === "object") {
            if (a.url) a.url = resolveAssetUrl(baseUrl, a.url);
            if (a.preview_url) a.preview_url = resolveAssetUrl(baseUrl, a.preview_url);
          }
        }
        yield { kind: "agent_lifecycle", lifecycle: { event } };
      } else if (kind === "seedance_result" && data.result) {
        const result = data.result;
        const finalUrl =
          result.final_video_url ||
          result.distribution?.final_video_url ||
          result.video_job?.final_oss_url ||
          result.final_video?.url ||
          "";
        yield {
          kind: "seedance_result",
          result,
          finalVideoUrl: resolveAssetUrl(baseUrl, finalUrl),
        };
      } else if (kind === "seedance_failed" && data.error) {
        yield { kind: "seedance_failed", error: data.error };
      }
    }
  }
}

/**
 * Start a Seedance generation and stream events to `sender`. Returns when the
 * stream ends (terminal state, error, or abort). `params` carries ratio/
 * duration/style/resolution/source_script/reference_assets.
 */
export async function start({ baseUrl, taskId, sessionId, text, params }, sender) {
  const generation = identityGeneration;
  const base = trimTrailingSlash(baseUrl);
  if (!base) return { ok: false, error: "未配置服务地址" };
  if (!taskId) return { ok: false, error: "缺少任务 ID" };

  const controller = new AbortController();
  active.set(taskId, { controller, webContentsId: sender?.id });

  const push = (event) => {
    if (generation !== identityGeneration) return;
    if (!sender || sender.isDestroyed()) return;
    sender.send("mobilework:seedance:event", { taskId, sessionId, event });
  };

  const dataPart = {
    scenario_id: DEFAULT_SCENARIO,
    seedance_ratio: params?.ratio,
    seedance_duration: params?.duration,
    seedance_style: params?.style,
    seedance_resolution: params?.resolution,
  };
  if (params?.source_script) dataPart.source_script = params.source_script;
  if (Array.isArray(params?.reference_assets) && params.reference_assets.length > 0) {
    dataPart.reference_assets = params.reference_assets;
  }

  const body = {
    jsonrpc: "2.0",
    id: taskId,
    method: "tasks/sendSubscribe",
    params: {
      id: taskId,
      message: {
        role: "user",
        parts: [
          { type: "text", text: String(text || "") },
          { type: "data", data: dataPart },
        ],
      },
    },
  };

  const hardCap = setTimeout(() => controller.abort(), HARD_CAP_MS);
  let idleTimer = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS);
  };

  const startedAt = Date.now();
  let frameCount = 0;
  let lastState = "";
  let terminalSeen = false;
  const elapsed = () => Math.round((Date.now() - startedAt) / 1000);

  /** Consume one SSE response stream. Resolves with how it ended; throws on
   * socket-level errors so the caller can decide to resubscribe. */
  const consumeStream = async (res) => {
    resetIdle();
    const decoder = new TextDecoder();
    let buffer = "";
    const reader = res.body.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      resetIdle();
      buffer += decoder.decode(value, { stream: true });
      let sep;
      while ((sep = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split(/\r?\n/)) {
          const trimmed = line.trimStart();
          if (!trimmed.startsWith("data:")) continue;
          const json = trimmed.slice(5).trim();
          if (!json) continue;
          let rpc;
          try {
            rpc = JSON.parse(json);
          } catch {
            continue;
          }
          if (rpc?.error) {
            // -32001 (task gone, e.g. server restarted) is terminal on reconnect.
            terminalSeen = true;
            push({
              kind: "seedance_failed",
              error: { code: rpc.error.code, message: describeRpcError(rpc.error.code, rpc.error.message) },
            });
            continue;
          }
          frameCount += 1;
          for (const event of extractEvents(rpc?.result, base)) {
            if (event.kind === "status" && event.state) lastState = event.state;
            if (event.kind === "seedance_result" || event.kind === "seedance_failed") terminalSeen = true;
            push(event);
          }
        }
      }
    }
  };

  /** Open an SSE response for the given JSON-RPC request body. */
  const openStream = async (rpcBody) => {
    const dispatcher = await getNoTimeoutDispatcher();
    return fetch(`${base}/a2a`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(rpcBody),
      signal: controller.signal,
      ...(dispatcher ? { dispatcher } : {}),
    });
  };

  const resubscribeBody = () => ({
    jsonrpc: "2.0",
    id: taskId,
    method: "tasks/resubscribe",
    params: { id: taskId, message: { role: "user", parts: [] } },
  });

  let attempt = 0; // 0 = initial sendSubscribe; >0 = resubscribe reconnects
  try {
    for (;;) {
      const rpcBody = attempt === 0 ? body : resubscribeBody();
      let res;
      try {
        res = await openStream(rpcBody);
      } catch (error) {
        if (controller.signal.aborted) throw error;
        // Couldn't even (re)connect → if we have a task running, retry; else fail.
        if (attempt === 0 || attempt >= MAX_RECONNECTS) throw error;
        attempt += 1;
        await sleep(RECONNECT_DELAY_MS);
        continue;
      }
      if (!res.ok || !res.body) {
        if (attempt === 0) {
          push({ kind: "seedance_failed", error: { message: `服务连接失败（HTTP ${res.status}）` } });
          return { ok: false, error: `HTTP ${res.status}` };
        }
        // Resubscribe rejected (e.g. task gone) → stop reconnecting.
        push({
          kind: "seedance_failed",
          error: {
            message: "与服务的连接已断开且无法恢复（任务可能已在服务端结束）。请重新发起。",
            detail: `resubscribe HTTP ${res.status} after ${elapsed()}s, frames=${frameCount}`,
          },
        });
        return { ok: false, error: `resubscribe HTTP ${res.status}` };
      }

      try {
        await consumeStream(res);
      } catch (streamErr) {
        if (controller.signal.aborted) throw streamErr;
        const cause = streamErr && typeof streamErr === "object" ? streamErr.cause : undefined;
        const code = cause && typeof cause === "object" ? cause.code : undefined;
        const raw = streamErr instanceof Error ? streamErr.message : String(streamErr);
        const dropped = /terminated|ECONNRESET|socket hang up|other side closed|UND_ERR/i.test(
          `${raw} ${code ?? ""}`,
        );
        // Mid-task socket drop (proxy/idle timeout) with no terminal yet → auto
        // resubscribe to continue. Replayed events re-upsert the same cards.
        if (dropped && !terminalSeen && attempt < MAX_RECONNECTS) {
          attempt += 1;
          // eslint-disable-next-line no-console
          console.warn(
            `[seedance] stream dropped after ${elapsed()}s (frames=${frameCount}, cause=${code ?? raw}); resubscribe attempt ${attempt}/${MAX_RECONNECTS}`,
          );
          await sleep(RECONNECT_DELAY_MS);
          continue;
        }
        throw streamErr;
      }

      // Stream ended without throwing.
      if (terminalSeen) {
        // eslint-disable-next-line no-console
        console.log(`[seedance] done after ${elapsed()}s, frames=${frameCount}, reconnects=${attempt}`);
        return { ok: true };
      }
      // Server closed the stream cleanly but task not finished → resubscribe.
      if (attempt < MAX_RECONNECTS) {
        attempt += 1;
        // eslint-disable-next-line no-console
        console.warn(`[seedance] stream closed pre-terminal after ${elapsed()}s; resubscribe attempt ${attempt}`);
        await sleep(RECONNECT_DELAY_MS);
        continue;
      }
      // Exhausted reconnects.
      push({
        kind: "seedance_failed",
        error: {
          message: `生成耗时过长或连接反复中断，已停止等待（${elapsed()} 秒，最后状态：${lastState || "working"}）。请重试。`,
          detail: `gave up after ${attempt} reconnects, frames=${frameCount}`,
        },
      });
      return { ok: false, error: "max reconnects" };
    }
  } catch (error) {
    const aborted = controller.signal.aborted;
    const cause = error && typeof error === "object" ? error.cause : undefined;
    const code = cause && typeof cause === "object" ? cause.code : undefined;
    const raw = error instanceof Error ? error.message : String(error);
    // eslint-disable-next-line no-console
    console.error(
      `[seedance] stream error after ${elapsed()}s frames=${frameCount} lastState=${lastState} aborted=${aborted} attempt=${attempt} msg=${raw} cause=${code ?? cause ?? "?"}`,
    );
    if (aborted) {
      push({ kind: "seedance_failed", error: { message: "短剧视频生成已取消或超时。" } });
      return { ok: false, aborted: true };
    }
    const dropped = /terminated|ECONNRESET|socket hang up|other side closed|UND_ERR/i.test(
      `${raw} ${code ?? ""}`,
    );
    const friendly = dropped
      ? frameCount > 0
        ? `生成过程中与服务的连接中断（已进行 ${elapsed()} 秒，最后状态：${lastState || "working"}）。请重试；若反复出现，可能是服务端处理超时或网络/代理中断了长连接。`
        : `无法与短剧视频服务建立稳定连接（${raw}）。请检查服务地址是否可达、是否为 HTTPS，以及网络/代理是否允许长连接。`
      : raw;
    const detail = `frames=${frameCount} elapsed=${elapsed()}s lastState=${lastState || "-"} reconnects=${attempt} cause=${code ?? cause ?? "-"} raw=${raw}`;
    push({ kind: "seedance_failed", error: { message: friendly, detail } });
    return { ok: false, error: raw };
  } finally {
    clearTimeout(hardCap);
    if (idleTimer) clearTimeout(idleTimer);
    if (active.get(taskId)?.controller === controller) active.delete(taskId);
  }
}

/** Cancel a running task: JSON-RPC tasks/cancel + abort the local stream. */
export async function cancel({ baseUrl, taskId }) {
  const entry = active.get(taskId);
  if (entry) {
    try {
      entry.controller.abort();
    } catch {
      /* ignore */
    }
  }
  const base = trimTrailingSlash(baseUrl);
  if (!base || !taskId) return { ok: true };
  try {
    await fetch(`${base}/a2a`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: `cancel-${taskId}`, method: "tasks/cancel", params: { id: taskId } }),
    });
  } catch {
    /* best-effort */
  }
  return { ok: true };
}

/** Abort any streams owned by a destroyed renderer (cleanup). */
export function abortForWebContents(webContentsId) {
  for (const [taskId, entry] of active) {
    if (entry.webContentsId === webContentsId) {
      try {
        entry.controller.abort();
      } catch {
        /* ignore */
      }
      active.delete(taskId);
    }
  }
}

/**
 * Register Seedance IPC. Uses dedicated handlers (not the shared mobilework
 * `dispatch`) so we can capture `event.sender` for streaming.
 */
export function abortSeedanceForIdentityChange() {
  identityGeneration++;
  for (const entry of active.values()) entry.controller.abort();
  active.clear();
}

export function registerSeedanceIpc(ipcMain, identity = {}) {
  ipcMain.handle("mobilework:seedance:discover", (_event, payload) => discover(payload ?? {}));
  ipcMain.handle("mobilework:seedance:start", (event, payload) => {
    identity.assertCurrent?.(payload?.expectedIdentity ?? identity.capture?.());
    event.sender.once("destroyed", () => abortForWebContents(event.sender.id));
    // Fire-and-forget: events stream via sender.send; resolve when stream ends.
    return start(payload ?? {}, event.sender);
  });
  ipcMain.handle("mobilework:seedance:cancel", (_event, payload) => {
    identity.assertCurrent?.(payload?.expectedIdentity ?? identity.capture?.());
    return cancel(payload ?? {});
  });
}
