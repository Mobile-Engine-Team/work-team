// Shared `logger.info(tag, ctx)` adapter for the main process.
//
// Calls into the file logger initialised in main.mjs (see ../file-log.mjs).
// When the file logger is not yet available (unit tests, early boot, packaged
// failure to create the log directory), writes fall back to console.* and
// never throw — observability must never break the code path it observes.
//
// Mirrors the ergonomics of `import logger from "electron-log"`:
//   import { logger } from "./logger.mjs";
//   logger.info("[oidc] getOidcBaseUrl", { baseUrl });
//
// Domain prefixes (e.g. `[oidc]`) are part of the call-site tag, matching the
// convention used in the rest of the project (see digital-employees logs).

import { getSharedFileLog } from "../file-log.mjs";

function sink(level, tag, ctx) {
  try {
    const fileLog = getSharedFileLog();
    if (fileLog) {
      fileLog.log("main", level, ctx === undefined ? [tag] : [tag, ctx]);
      return;
    }
    const fn = console[level];
    if (typeof fn === "function") fn.call(console, tag, ctx);
  } catch {
    // Diagnostic path must be fail-silent so it never affects business flow.
  }
}

export const logger = Object.freeze({
  debug: (tag, ctx) => sink("debug", tag, ctx),
  info:  (tag, ctx) => sink("info",  tag, ctx),
  warn:  (tag, ctx) => sink("warn",  tag, ctx),
  error: (tag, ctx) => sink("error", tag, ctx),
});
