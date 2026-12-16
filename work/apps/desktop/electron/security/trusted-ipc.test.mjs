import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createDevelopmentShellDocumentPolicy } from "./shell-document-policy.mjs";
import {
  IPC_SENDER_ROLES,
  UNTRUSTED_IPC_ERROR_CODE,
  UNTRUSTED_IPC_ERROR_MESSAGE,
  createIpcSenderAuthorizer,
  createTrustedIpcMainFacade,
  isMainFrameIpcEvent,
} from "./trusted-ipc.mjs";

function fakeWebContents(id, url) {
  const mainFrame = { url };
  return {
    id,
    mainFrame,
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
  };
}

function fakeEvent(sender, senderFrame = sender.mainFrame) {
  return { sender, senderFrame };
}

function testAuthorizer() {
  const shell = fakeWebContents(1, "http://localhost:5173/workspaces/one");
  const overlay = fakeWebContents(2, "file:///menu-overlay.html");
  const browserTab = fakeWebContents(3, "https://example.com");
  const overlaySenders = new Set([overlay]);
  const browserTabSenders = new Set([browserTab]);
  const authorize = createIpcSenderAuthorizer({
    getShellWebContents: () => shell,
    shellDocumentPolicy: createDevelopmentShellDocumentPolicy(
      "http://localhost:5173",
    ),
    roleWebContents: {
      [IPC_SENDER_ROLES.MENU_OVERLAY]: overlaySenders,
      [IPC_SENDER_ROLES.BROWSER_TAB]: () => browserTabSenders,
    },
    roleDocumentMatchers: {
      [IPC_SENDER_ROLES.MENU_OVERLAY]: (url) => url === "file:///menu-overlay.html",
    },
  });
  return {
    authorize,
    shell,
    overlay,
    browserTab,
    overlaySenders,
    browserTabSenders,
  };
}

describe("IPC sender authorization", () => {
  it("allows only the trusted shell main frame for shell channels", () => {
    const { authorize, shell, browserTab } = testAuthorizer();

    assert.equal(
      authorize(fakeEvent(shell), IPC_SENDER_ROLES.SHELL_MAIN),
      true,
    );

    shell.mainFrame.url = "https://example.com";
    assert.equal(
      authorize(fakeEvent(shell), IPC_SENDER_ROLES.SHELL_MAIN),
      false,
    );
    assert.equal(
      authorize(fakeEvent(browserTab), IPC_SENDER_ROLES.SHELL_MAIN),
      false,
    );
  });

  it("rejects subframes, destroyed senders, missing frames, and unknown senders", () => {
    const { authorize, shell } = testAuthorizer();

    assert.equal(
      authorize(fakeEvent(shell, { url: shell.mainFrame.url }), IPC_SENDER_ROLES.SHELL_MAIN),
      false,
    );
    assert.equal(authorize({ sender: shell }, IPC_SENDER_ROLES.SHELL_MAIN), false);

    shell.destroyed = true;
    assert.equal(
      authorize(fakeEvent(shell), IPC_SENDER_ROLES.SHELL_MAIN),
      false,
    );
    assert.equal(isMainFrameIpcEvent(fakeEvent(shell)), false);
  });

  it("keeps overlay and browser-tab role sets separate and revocable", () => {
    const {
      authorize,
      overlay,
      browserTab,
      overlaySenders,
      browserTabSenders,
    } = testAuthorizer();

    assert.equal(
      authorize(fakeEvent(overlay), IPC_SENDER_ROLES.MENU_OVERLAY),
      true,
    );
    assert.equal(
      authorize(fakeEvent(overlay), IPC_SENDER_ROLES.BROWSER_TAB),
      false,
    );
    assert.equal(
      authorize(fakeEvent(browserTab), IPC_SENDER_ROLES.BROWSER_TAB),
      true,
    );
    assert.equal(
      authorize(fakeEvent(browserTab), IPC_SENDER_ROLES.MENU_OVERLAY),
      false,
    );
    assert.equal(authorize(fakeEvent(browserTab), "unknown-role"), false);

    overlay.mainFrame.url = "https://example.com/overlay.html";
    assert.equal(
      authorize(fakeEvent(overlay), IPC_SENDER_ROLES.MENU_OVERLAY),
      false,
    );
    overlay.mainFrame.url = "file:///menu-overlay.html";

    overlaySenders.delete(overlay);
    browserTabSenders.delete(browserTab);
    assert.equal(
      authorize(fakeEvent(overlay), IPC_SENDER_ROLES.MENU_OVERLAY),
      false,
    );
    assert.equal(
      authorize(fakeEvent(browserTab), IPC_SENDER_ROLES.BROWSER_TAB),
      false,
    );
  });

});

describe("trusted ipcMain facade", () => {
  function fakeIpcMain() {
    return {
      handles: new Map(),
      listeners: new Map(),
      handle(channel, listener) {
        this.handles.set(channel, listener);
      },
      on(channel, listener) {
        this.listeners.set(channel, listener);
      },
    };
  }

  it("passes authorized handle calls through with their result and arguments", async () => {
    const ipcMain = fakeIpcMain();
    const event = { trusted: true };
    const facade = createTrustedIpcMainFacade(ipcMain, {
      role: IPC_SENDER_ROLES.SHELL_MAIN,
      authorize: (candidate, role) =>
        candidate.trusted && role === IPC_SENDER_ROLES.SHELL_MAIN,
    });
    facade.handle("mobilework:test", async (receivedEvent, value) => {
      assert.equal(receivedEvent, event);
      return value + 1;
    });

    assert.equal(await ipcMain.handles.get("mobilework:test")(event, 41), 42);
  });

  it("serializes authorized handler failures instead of exposing rejected error text", async () => {
    const ipcMain = fakeIpcMain();
    const facade = createTrustedIpcMainFacade(ipcMain, {
      role: IPC_SENDER_ROLES.SHELL_MAIN,
      authorize: () => true,
      serializeError: (error, details) => ({
        type: "safe-error",
        causeCode: details.channel,
        diagnosticMessage: error.message,
      }),
    });
    facade.handle("mobilework:test", async () => {
      throw new Error("sensitive path /Users/example/private.txt");
    });

    assert.deepEqual(await ipcMain.handles.get("mobilework:test")({ sender: { id: 7 } }), {
      type: "safe-error",
      causeCode: "mobilework:test",
      diagnosticMessage: "sensitive path /Users/example/private.txt",
    });
  });

  it("throws a fixed error and audits denied handle calls", () => {
    const ipcMain = fakeIpcMain();
    const denied = [];
    const facade = createTrustedIpcMainFacade(ipcMain, {
      role: IPC_SENDER_ROLES.SHELL_MAIN,
      authorize: () => false,
      onDenied: (details) => denied.push(details),
    });
    facade.handle("mobilework:test", () => "unreachable");

    assert.throws(
      () => ipcMain.handles.get("mobilework:test")({ sender: { id: 91 } }),
      (error) =>
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === UNTRUSTED_IPC_ERROR_CODE &&
        "message" in error &&
        error.message === UNTRUSTED_IPC_ERROR_MESSAGE,
    );
    assert.deepEqual(
      denied,
      [
        {
          channel: "mobilework:test",
          role: IPC_SENDER_ROLES.SHELL_MAIN,
          method: "handle",
          senderId: 91,
        },
      ],
    );
    assert.equal("event" in denied[0], false);
  });

  it("drops denied on events without calling the listener or throwing", () => {
    const ipcMain = fakeIpcMain();
    const denied = [];
    let calls = 0;
    const facade = createTrustedIpcMainFacade(ipcMain, {
      role: IPC_SENDER_ROLES.MENU_OVERLAY,
      authorize: (event) => event.trusted === true,
      onDenied: (details) => denied.push(details),
    });
    facade.on("mobilework:overlay:test", (_event, value) => {
      calls += value;
    });

    assert.doesNotThrow(() =>
      ipcMain.listeners.get("mobilework:overlay:test")({ trusted: false }, 2),
    );
    assert.equal(calls, 0);
    assert.equal(denied[0].method, "on");

    ipcMain.listeners.get("mobilework:overlay:test")({ trusted: true }, 2);
    assert.equal(calls, 2);
  });

  it("fails closed when authorization or audit callbacks throw", () => {
    const ipcMain = fakeIpcMain();
    const facade = createTrustedIpcMainFacade(ipcMain, {
      role: IPC_SENDER_ROLES.BROWSER_TAB,
      authorize: () => {
        throw new Error("lookup failed");
      },
      onDenied: () => {
        throw new Error("logger failed");
      },
    });
    facade.on("mobilework:browser:test", () => {
      assert.fail("denied listener must not run");
    });

    assert.doesNotThrow(() =>
      ipcMain.listeners.get("mobilework:browser:test")({}),
    );
  });
});
