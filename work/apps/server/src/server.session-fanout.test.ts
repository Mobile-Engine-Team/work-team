import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import {
  filterExistingSubdirDirectories,
  filterHiddenSessions,
  isTransientOpencodeInstanceError,
  throwIfTransientOpencodeInstanceError,
  unwrapOpencodeResult,
} from "./server.js";
import { ApiError } from "./errors.js";

const dirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mw-fanout-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("filterExistingSubdirDirectories", () => {
  test("drops a deleted subdir and keeps existing ones (absolute paths, order preserved)", () => {
    const root = tempRoot();
    mkdirSync(join(root, "alive"));

    const result = filterExistingSubdirDirectories(root, ["alive", "gone"]);

    expect(result).toEqual([join(root, "alive")]);
  });

  test("returns an empty list when no subdirs are given (root-only fan-out still works)", () => {
    const root = tempRoot();
    expect(filterExistingSubdirDirectories(root, [])).toEqual([]);
  });

  test("keeps empty existing directories (existence-only filter)", () => {
    const root = tempRoot();
    mkdirSync(join(root, "empty-dir"));

    expect(filterExistingSubdirDirectories(root, ["empty-dir"])).toEqual([join(root, "empty-dir")]);
  });

  test("passes any existing path through (existence-only; listDirs never yields files)", () => {
    const root = tempRoot();
    writeFileSync(join(root, "loose.txt"), "x");

    // The helper is an existence filter only — it does not stat for dir-ness.
    // Real inputs come from SessionSubdirStore.listDirs(), which yields
    // directory names only.
    expect(filterExistingSubdirDirectories(root, ["loose.txt"])).toEqual([join(root, "loose.txt")]);
  });
});

describe("filterHiddenSessions", () => {
  const items = [{ id: "ses_a" }, { id: "ses_b" }, { id: "ses_c" }];

  test("未注入回调时原样返回（独立/远程 server 零行为变化）", () => {
    expect(filterHiddenSessions({}, items)).toEqual(items);
  });

  test("注入回调后按 id 过滤，保持顺序", () => {
    const config = { isSessionHiddenFromClients: (id: string) => id === "ses_b" };
    expect(filterHiddenSessions(config, items)).toEqual([{ id: "ses_a" }, { id: "ses_c" }]);
  });

  test("全部命中 / 空列表 / 全不命中的边界", () => {
    const hideAll = { isSessionHiddenFromClients: () => true };
    expect(filterHiddenSessions(hideAll, items)).toEqual([]);
    expect(filterHiddenSessions(hideAll, [])).toEqual([]);
    const hideNone = { isSessionHiddenFromClients: () => false };
    expect(filterHiddenSessions(hideNone, items)).toEqual(items);
  });
});

describe("isTransientOpencodeInstanceError", () => {
  test("SDK transport failures are transient (engine unreachable / instance disposed)", () => {
    expect(isTransientOpencodeInstanceError(new TypeError("fetch failed"))).toBe(true);
  });

  test("abort/timeout names are transient", () => {
    const abort = new Error("The operation was aborted");
    abort.name = "AbortError";
    const timeout = new Error("The operation timed out");
    timeout.name = "TimeoutError";
    expect(isTransientOpencodeInstanceError(abort)).toBe(true);
    expect(isTransientOpencodeInstanceError(timeout)).toBe(true);
  });

  test("upstream 5xx is transient (instance boot defect)", () => {
    const error = new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
      status: 500,
      path: "/session",
    });
    expect(isTransientOpencodeInstanceError(error)).toBe(true);
  });

  test("missing upstream status is transient (incomplete answer)", () => {
    const error = new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
      path: "/session",
    });
    expect(isTransientOpencodeInstanceError(error)).toBe(true);
  });

  test("upstream 4xx is a definite answer, not transient (directory-level fallback allowed)", () => {
    for (const status of [400, 404]) {
      const error = new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
        status,
        path: "/session",
      });
      expect(isTransientOpencodeInstanceError(error)).toBe(false);
    }
  });

  test("other ApiError codes are not transient", () => {
    expect(
      isTransientOpencodeInstanceError(new ApiError(502, "opencode_empty_response", "empty", {})),
    ).toBe(false);
    expect(isTransientOpencodeInstanceError(new ApiError(404, "session_not_found", "nf"))).toBe(
      false,
    );
  });

  test("plain errors (programming errors) are not transient", () => {
    expect(isTransientOpencodeInstanceError(new Error("boom"))).toBe(false);
    expect(isTransientOpencodeInstanceError("boom")).toBe(false);
  });
});

describe("unwrapOpencodeResult", () => {
  test("returns data when the SDK payload is present", () => {
    expect(
      unwrapOpencodeResult(
        { data: [{ id: "ses_1" }], error: undefined, response: new Response(null, { status: 200 }) },
        "/session",
      ),
    ).toEqual([{ id: "ses_1" }]);
  });

  test("does not throw TypeError when error is set but response is missing (cold instance)", () => {
    let caught: unknown;
    try {
      unwrapOpencodeResult(
        { data: undefined, error: { message: "fetch failed" } },
        "/session",
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    if (!(caught instanceof ApiError)) {
      throw new Error("expected ApiError");
    }
    expect(caught.status).toBe(502);
    expect(caught.code).toBe("opencode_request_failed");
    expect(caught.details).toMatchObject({ path: "/session" });
    expect(
      caught.details && typeof caught.details === "object" && "status" in caught.details,
    ).toBe(false);
    expect(isTransientOpencodeInstanceError(caught)).toBe(true);
  });

  test("null/undefined SDK result is an empty response, not a crash", () => {
    for (const result of [null, undefined]) {
      let caught: unknown;
      try {
        unwrapOpencodeResult(result, "/session");
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ApiError);
      if (!(caught instanceof ApiError)) {
        throw new Error("expected ApiError");
      }
      expect(caught.code).toBe("opencode_empty_response");
    }
  });
});

describe("throwIfTransientOpencodeInstanceError", () => {
  test("TypeError becomes 503 workspace_instances_starting", () => {
    let caught: unknown;
    try {
      throwIfTransientOpencodeInstanceError(new TypeError("fetch failed"));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    if (!(caught instanceof ApiError)) {
      throw new Error("expected ApiError");
    }
    expect(caught.status).toBe(503);
    expect(caught.code).toBe("workspace_instances_starting");
  });

  test("non-default listSessions path remaps missing-response unwrap to 503", () => {
    let unwrapError: unknown;
    try {
      unwrapOpencodeResult(
        { data: undefined, error: { message: "fetch failed" } },
        "/session",
      );
    } catch (error) {
      unwrapError = error;
    }
    expect(isTransientOpencodeInstanceError(unwrapError)).toBe(true);

    let caught: unknown;
    try {
      throwIfTransientOpencodeInstanceError(unwrapError);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    if (!(caught instanceof ApiError)) {
      throw new Error("expected ApiError");
    }
    expect(caught.status).toBe(503);
    expect(caught.code).toBe("workspace_instances_starting");
  });

  test("carries directory details for fan-out callers", () => {
    let caught: unknown;
    try {
      throwIfTransientOpencodeInstanceError(new TypeError("fetch failed"), {
        directory: "/tmp/ws",
      });
    } catch (error) {
      caught = error;
    }
    if (!(caught instanceof ApiError)) {
      throw new Error("expected ApiError");
    }
    expect(caught.details).toEqual({ directory: "/tmp/ws" });
  });

  test("non-transient errors are left for the caller", () => {
    const definite = new ApiError(502, "opencode_request_failed", "OpenCode request failed", {
      status: 404,
      path: "/session",
    });
    throwIfTransientOpencodeInstanceError(definite);
    throwIfTransientOpencodeInstanceError(new Error("boom"));
  });
});
