import { isTrustedShellDocumentUrl } from "./shell-document-policy.mjs";

export const IPC_SENDER_ROLES = Object.freeze({
  SHELL_MAIN: "shell-main",
  MENU_OVERLAY: "menu-overlay",
  BROWSER_TAB: "browser-tab",
  INNER_BROWSER: "inner-browser",
});

export const UNTRUSTED_IPC_ERROR_CODE = "ERR_MOBILEWORK_UNTRUSTED_IPC_SENDER";
export const UNTRUSTED_IPC_ERROR_MESSAGE = "Blocked untrusted IPC sender";

function isDestroyed(value) {
  try {
    return typeof value?.isDestroyed === "function" && value.isDestroyed();
  } catch {
    return true;
  }
}

export function isMainFrameIpcEvent(event) {
  try {
    return Boolean(
      event?.sender &&
        event.senderFrame &&
        !isDestroyed(event.sender) &&
        event.senderFrame === event.sender.mainFrame,
    );
  } catch {
    return false;
  }
}

function roleSource(roleWebContents, role) {
  if (roleWebContents instanceof Map) return roleWebContents.get(role);
  if (
    roleWebContents &&
    Object.prototype.hasOwnProperty.call(roleWebContents, role)
  ) {
    return roleWebContents[role];
  }
  return undefined;
}

function roleDocumentMatcher(roleDocumentMatchers, role) {
  if (roleDocumentMatchers instanceof Map) return roleDocumentMatchers.get(role);
  if (
    roleDocumentMatchers &&
    Object.prototype.hasOwnProperty.call(roleDocumentMatchers, role)
  ) {
    return roleDocumentMatchers[role];
  }
  return undefined;
}

function collectionHasWebContents(source, webContents) {
  try {
    const collection = typeof source === "function" ? source() : source;
    if (collection instanceof Set || collection instanceof WeakSet) {
      return collection.has(webContents);
    }
    if (Array.isArray(collection)) return collection.includes(webContents);
    return false;
  } catch {
    return false;
  }
}

export function createIpcSenderAuthorizer(options) {
  const {
    getShellWebContents,
    shellDocumentPolicy,
    roleWebContents = {},
    roleDocumentMatchers = {},
  } = options ?? {};
  if (typeof getShellWebContents !== "function") {
    throw new TypeError("getShellWebContents must be a function");
  }

  return (event, role) => {
    try {
      if (!isMainFrameIpcEvent(event)) return false;

      if (role === IPC_SENDER_ROLES.SHELL_MAIN) {
        const shellWebContents = getShellWebContents();
        return Boolean(
          shellWebContents &&
            event.sender === shellWebContents &&
            isTrustedShellDocumentUrl(event.senderFrame.url, shellDocumentPolicy),
        );
      }

      const senderHasRole = collectionHasWebContents(
        roleSource(roleWebContents, role),
        event.sender,
      );
      if (!senderHasRole) return false;

      const matcher = roleDocumentMatcher(roleDocumentMatchers, role);
      return matcher === undefined
        ? true
        : typeof matcher === "function" && matcher(event.senderFrame.url) === true;
    } catch {
      return false;
    }
  };
}

function unauthorizedIpcError(role) {
  return Object.assign(new Error(UNTRUSTED_IPC_ERROR_MESSAGE), {
    code: UNTRUSTED_IPC_ERROR_CODE,
    role,
  });
}

function reportDenied(onDenied, details) {
  if (typeof onDenied !== "function") return;
  try {
    onDenied(details);
  } catch {
    // Security checks remain fail-closed even if diagnostic logging fails.
  }
}

function deniedDetails(channel, role, method, event) {
  let senderId = null;
  try {
    if (Number.isInteger(event?.sender?.id)) senderId = event.sender.id;
  } catch {
    senderId = null;
  }
  return Object.freeze({ channel, role, method, senderId });
}

export function createTrustedIpcMainFacade(ipcMain, options) {
  const { role, authorize, onDenied, serializeError } = options ?? {};
  if (
    !ipcMain ||
    typeof ipcMain.handle !== "function" ||
    typeof ipcMain.on !== "function"
  ) {
    throw new TypeError("ipcMain must provide handle and on methods");
  }
  if (typeof role !== "string" || !role) {
    throw new TypeError("role must be a non-empty string");
  }
  if (typeof authorize !== "function") {
    throw new TypeError("authorize must be a function");
  }

  function isAuthorized(event) {
    try {
      return authorize(event, role) === true;
    } catch {
      return false;
    }
  }

  function handleError(error, channel, event) {
    if (typeof serializeError !== "function") throw error;
    return serializeError(error, deniedDetails(channel, role, "handle", event));
  }

  return Object.freeze({
    handle(channel, handler) {
      if (typeof handler !== "function") {
        throw new TypeError("IPC handle listener must be a function");
      }
      return ipcMain.handle(channel, (event, ...args) => {
        if (!isAuthorized(event)) {
          reportDenied(
            onDenied,
            deniedDetails(channel, role, "handle", event),
          );
          throw unauthorizedIpcError(role);
        }
        try {
          const result = handler(event, ...args);
          return result && typeof result.then === "function"
            ? Promise.resolve(result).catch((error) => handleError(error, channel, event))
            : result;
        } catch (error) {
          return handleError(error, channel, event);
        }
      });
    },

    on(channel, listener) {
      if (typeof listener !== "function") {
        throw new TypeError("IPC event listener must be a function");
      }
      return ipcMain.on(channel, (event, ...args) => {
        if (!isAuthorized(event)) {
          reportDenied(onDenied, deniedDetails(channel, role, "on", event));
          return undefined;
        }
        return listener(event, ...args);
      });
    },
  });
}
