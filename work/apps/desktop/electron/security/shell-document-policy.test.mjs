import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX,
  createDevelopmentShellDocumentPolicy,
  createLocalFileShellDocumentPolicy,
  createPackagedShellDocumentPolicy,
  createShellDocumentPolicy,
  deserializeShellDocumentPolicy,
  isSameDocumentUrl,
  isTrustedShellDocumentUrl,
  serializeShellDocumentPolicy,
  shellDocumentPolicyAdditionalArgument,
  shellDocumentPolicyFromArgv,
} from "./shell-document-policy.mjs";

const PACKAGED_URL =
  "file:///C:/Program%20Files/MobileWork/resources/app.asar/app-dist/index.html";
const PACKAGED_SHELL_URL = "mobilework-shell://app/index.html";

describe("packaged shell document policy", () => {
  it("allows only the exact packaged index, with query and hash routes", () => {
    const policy = createPackagedShellDocumentPolicy(PACKAGED_URL);

    assert.equal(isTrustedShellDocumentUrl(PACKAGED_URL, policy), true);
    assert.equal(
      isTrustedShellDocumentUrl(`${PACKAGED_URL}?workspace=one#/sessions/1`, policy),
      true,
    );
    assert.equal(
      isTrustedShellDocumentUrl(
        "file:///C:/Program%20Files/MobileWork/resources/app.asar/app-dist/other.html",
        policy,
      ),
      false,
    );
    assert.equal(
      isTrustedShellDocumentUrl(
        "file:///C:/tmp/app-dist/index.html",
        policy,
      ),
      false,
    );
  });

  it("normalizes equivalent Windows path casing and URL encoding", () => {
    const policy = createPackagedShellDocumentPolicy(PACKAGED_URL);

    assert.equal(
      isTrustedShellDocumentUrl(
        "file:///c:/program%20files/mobile%57ork/resources/app.asar/app-dist/index.html",
        policy,
      ),
      true,
    );
  });

  it("rejects invalid packaged policy roots at configuration time", () => {
    assert.throws(
      () => createPackagedShellDocumentPolicy("file:///C:/tmp/index.html"),
      /app-dist\/index\.html/,
    );
    assert.throws(
      () =>
        createPackagedShellDocumentPolicy(
          "https://example.com/app-dist/index.html",
        ),
      /exact file URL/,
    );
  });
});

describe("packaged shell document policy (custom scheme)", () => {
  it("allows the exact shell document with query and hash routes", () => {
    const policy = createPackagedShellDocumentPolicy(PACKAGED_SHELL_URL);

    assert.equal(isTrustedShellDocumentUrl(PACKAGED_SHELL_URL, policy), true);
    assert.equal(
      isTrustedShellDocumentUrl(`${PACKAGED_SHELL_URL}?workspace=one#/sessions/1`, policy),
      true,
    );
    assert.equal(
      isTrustedShellDocumentUrl("mobilework-shell://app/other.html", policy),
      false,
    );
    assert.equal(
      isTrustedShellDocumentUrl("mobilework-shell://evil/index.html", policy),
      false,
    );
    assert.equal(
      isTrustedShellDocumentUrl("mobilework-shell://app:80/index.html", policy),
      false,
    );
    assert.equal(isTrustedShellDocumentUrl(PACKAGED_URL, policy), false);
  });

  it("is created by the packaged branch and survives serialize round-trip", () => {
    const policy = createShellDocumentPolicy({
      isPackaged: true,
      packagedDocumentUrl: PACKAGED_SHELL_URL,
    });
    const restored = deserializeShellDocumentPolicy(
      serializeShellDocumentPolicy(policy),
    );
    assert.equal(restored.mode, "packaged");
    assert.equal(isTrustedShellDocumentUrl(PACKAGED_SHELL_URL, restored), true);
  });

  it("compares query/hash routes against the shell document", () => {
    assert.equal(
      isSameDocumentUrl(
        "mobilework-shell://app/index.html#/session",
        PACKAGED_SHELL_URL,
      ),
      true,
    );
    assert.equal(
      isSameDocumentUrl("mobilework-shell://app/other.html", PACKAGED_SHELL_URL),
      false,
    );
  });
});

describe("development shell document policy", () => {
  it("allows the configured scheme, host, and port on any renderer route", () => {
    const policy = createDevelopmentShellDocumentPolicy(
      "http://localhost:5173/index.html",
    );

    assert.equal(
      isTrustedShellDocumentUrl("http://localhost:5173/", policy),
      true,
    );
    assert.equal(
      isTrustedShellDocumentUrl(
        "http://LOCALHOST:5173/workspaces/one?tab=two#session",
        policy,
      ),
      true,
    );
    assert.equal(
      isTrustedShellDocumentUrl("https://localhost:5173/", policy),
      false,
    );
    assert.equal(
      isTrustedShellDocumentUrl("http://localhost:5174/", policy),
      false,
    );
    assert.equal(
      isTrustedShellDocumentUrl("http://127.0.0.1:5173/", policy),
      false,
    );
  });

  it("rejects non-web development origins at configuration time", () => {
    for (const url of [
      "file:///tmp/app-dist/index.html",
      "data:text/html,hello",
      "about:blank",
      "javascript:void(0)",
      "not a url",
    ]) {
      assert.throws(() => createDevelopmentShellDocumentPolicy(url));
    }
  });
});

describe("local development file shell document policy", () => {
  it("allows only the configured local renderer entry", () => {
    const documentUrl = "file:///D:/work/mobilework/apps/app/dist/index.html";
    const policy = createLocalFileShellDocumentPolicy(documentUrl);

    assert.equal(isTrustedShellDocumentUrl(`${documentUrl}#/sessions/1`, policy), true);
    assert.equal(
      isTrustedShellDocumentUrl("file:///D:/work/mobilework/apps/app/dist/other.html", policy),
      false,
    );
    assert.equal(
      isTrustedShellDocumentUrl("file:///D:/tmp/index.html", policy),
      false,
    );
  });
});

describe("shell document matcher", () => {
  it("fails closed for unsafe, empty, and malformed URLs", () => {
    const policy = createDevelopmentShellDocumentPolicy(
      "http://localhost:5173",
    );

    for (const url of [
      "",
      " ",
      "not a url",
      "about:blank",
      "data:text/html,hello",
      "blob:http://localhost:5173/id",
      "javascript:void(0)",
      "file:///C:/tmp/app-dist/index.html",
    ]) {
      assert.equal(isTrustedShellDocumentUrl(url, policy), false, url);
    }
    assert.equal(isTrustedShellDocumentUrl("http://localhost:5173", null), false);
  });

  it("selects the correct policy mode explicitly", () => {
    assert.deepEqual(
      createShellDocumentPolicy({
        isPackaged: true,
        packagedDocumentUrl: PACKAGED_URL,
      }),
      createPackagedShellDocumentPolicy(PACKAGED_URL),
    );
    assert.deepEqual(
      createShellDocumentPolicy({
        isPackaged: false,
        developmentDocumentUrl: "http://localhost:5173",
      }),
      createDevelopmentShellDocumentPolicy("http://localhost:5173"),
    );
    assert.deepEqual(
      createShellDocumentPolicy({
        isPackaged: false,
        localFileDocumentUrl: "file:///D:/work/mobilework/apps/app/dist/index.html",
      }),
      createLocalFileShellDocumentPolicy(
        "file:///D:/work/mobilework/apps/app/dist/index.html",
      ),
    );
    assert.throws(() => createShellDocumentPolicy({}), /isPackaged/);
  });
});

describe("exact document matcher", () => {
  it("matches one document while ignoring only its query and hash", () => {
    assert.equal(
      isSameDocumentUrl(
        "http://localhost:5173/overlay.html?cache=1#menu",
        "http://localhost:5173/overlay.html",
      ),
      true,
    );
    assert.equal(
      isSameDocumentUrl(
        "http://localhost:5173/not-overlay.html",
        "http://localhost:5173/overlay.html",
      ),
      false,
    );
    assert.equal(
      isSameDocumentUrl(
        "file:///C:/APP/app-dist/overlay.html?cache=1",
        "file:///c:/app/app-dist/overlay.html",
      ),
      true,
    );
    assert.equal(isSameDocumentUrl("data:text/html,overlay", PACKAGED_URL), false);
  });
});

describe("serialized shell document policy", () => {
  it("round-trips as a JSON-safe preload additional argument", () => {
    const policy = createPackagedShellDocumentPolicy(PACKAGED_URL);
    const serialized = serializeShellDocumentPolicy(policy);
    const argument = shellDocumentPolicyAdditionalArgument(policy);

    assert.deepEqual(deserializeShellDocumentPolicy(serialized), policy);
    assert.equal(argument.startsWith(SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX), true);
    assert.deepEqual(
      shellDocumentPolicyFromArgv(["electron", "main.mjs", argument]),
      policy,
    );
    assert.doesNotThrow(() => JSON.stringify(policy));
  });

  it("rejects missing, duplicated, malformed, and tampered arguments", () => {
    const policy = createPackagedShellDocumentPolicy(PACKAGED_URL);
    const argument = shellDocumentPolicyAdditionalArgument(policy);

    assert.equal(shellDocumentPolicyFromArgv([]), null);
    assert.equal(shellDocumentPolicyFromArgv([argument, argument]), null);
    assert.equal(
      shellDocumentPolicyFromArgv([
        `${SHELL_DOCUMENT_POLICY_ARGUMENT_PREFIX}%not-json`,
      ]),
      null,
    );
    assert.equal(
      deserializeShellDocumentPolicy(
        encodeURIComponent(
          JSON.stringify({
            version: 1,
            mode: "packaged",
            documentUrl: "file:///C:/tmp/index.html",
          }),
        ),
      ),
      null,
    );
  });
});
