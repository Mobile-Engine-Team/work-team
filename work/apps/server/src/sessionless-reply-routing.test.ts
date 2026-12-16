import { describe, expect, test } from "bun:test";

import {
  isReplyNotFoundBody,
  isSessionlessReplyRequest,
  resolveSessionlessReplyDirectories,
  withPreferredReplyDirectory,
} from "./sessionless-reply-routing.js";

const touchAll = () => true;

describe("withPreferredReplyDirectory", () => {
  test("客户端定向目录排最前，扇出候选原样跟在后面", () => {
    expect(
      withPreferredReplyDirectory("/ws/ses-dir", ["/ws/other", "/ws"]),
    ).toEqual(["/ws/ses-dir", "/ws/other", "/ws"]);
  });

  test("定向目录已在候选里：提到最前且不重复发一次（归一化去重）", () => {
    expect(
      withPreferredReplyDirectory("/ws/ses-dir/", ["/ws/ses-dir", "/ws"]),
    ).toEqual(["/ws/ses-dir/", "/ws"]);
  });

  test("没有定向目录（渲染层解析不出会话目录）：候选逐字不变", () => {
    const directories = ["/ws/other", "/ws"];
    expect(withPreferredReplyDirectory(null, directories)).toEqual(directories);
    expect(withPreferredReplyDirectory(undefined, directories)).toEqual(directories);
    expect(withPreferredReplyDirectory("   ", directories)).toEqual(directories);
  });
});

describe("isSessionlessReplyRequest", () => {
  test("matches permission and question replies", () => {
    expect(isSessionlessReplyRequest("POST", "/permission/prm_123/reply")).toBe(true);
    expect(isSessionlessReplyRequest("POST", "/question/qst_123/reply")).toBe(true);
    expect(isSessionlessReplyRequest("post", "/permission/prm_123/reply")).toBe(true);
  });

  test("matches question rejection — it is just as sessionless as a reply", () => {
    expect(isSessionlessReplyRequest("POST", "/question/qst_123/reject")).toBe(true);
    expect(isSessionlessReplyRequest("POST", "/question/qst_123/reject?directory=%2Fws")).toBe(true);
    expect(isSessionlessReplyRequest("POST", "/question/qst_123/reject/")).toBe(true);
  });

  test("tolerates a query string and a trailing slash", () => {
    expect(isSessionlessReplyRequest("POST", "/permission/prm_1/reply?directory=%2Fws")).toBe(true);
    expect(isSessionlessReplyRequest("POST", "/permission/prm_1/reply/")).toBe(true);
  });

  test("ignores reads and session-scoped routes that already route correctly", () => {
    expect(isSessionlessReplyRequest("GET", "/permission")).toBe(false);
    expect(isSessionlessReplyRequest("POST", "/permission")).toBe(false);
    expect(isSessionlessReplyRequest("POST", "/session/ses_1/permission/prm_1/reply")).toBe(false);
    expect(isSessionlessReplyRequest("POST", "/session/ses_1/prompt_async")).toBe(false);
  });

  test("does not invent routes the engine lacks", () => {
    // Permission rejection is `permission.reply` with decision=reject — there is
    // no `/permission/:id/reject` engine route, so matching it would only fan out
    // 404s.
    expect(isSessionlessReplyRequest("POST", "/permission/prm_1/reject")).toBe(false);
    expect(isSessionlessReplyRequest("POST", "/question/qst_1/replies")).toBe(false);
    expect(isSessionlessReplyRequest("POST", "/question/qst_1/reject/extra")).toBe(false);
  });
});

describe("isReplyNotFoundBody", () => {
  test("detects the tagged 404 errors for both reply kinds", () => {
    expect(isReplyNotFoundBody(404, '{"_tag":"PermissionNotFoundError","requestID":"prm_1"}')).toBe(true);
    expect(isReplyNotFoundBody(404, '{"_tag":"QuestionNotFoundError"}')).toBe(true);
    expect(isReplyNotFoundBody(404, "Permission request not found: prm_1")).toBe(true);
  });

  test("never retries on a non-404, however the body reads", () => {
    // A success or auth failure is a real answer — re-sending it to other
    // instances could double-apply the reply.
    expect(isReplyNotFoundBody(200, "true")).toBe(false);
    expect(isReplyNotFoundBody(403, "PermissionNotFoundError")).toBe(false);
    expect(isReplyNotFoundBody(500, "PermissionNotFoundError")).toBe(false);
  });

  test("a 404 for some other reason does not trigger the fan-out", () => {
    expect(isReplyNotFoundBody(404, '{"_tag":"SessionNotFoundError"}')).toBe(false);
    expect(isReplyNotFoundBody(404, "")).toBe(false);
  });
});

describe("resolveSessionlessReplyDirectories", () => {
  test("tries the root first, then live session subdirectories", () => {
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/aaa", "/ws/bbb"],
        isTouched: touchAll,
      }),
    ).toEqual(["/ws", "/ws/aaa", "/ws/bbb"]);
  });

  test("skips cold subdirectories — they hold no pending request", () => {
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/live", "/ws/cold"],
        isTouched: (dir) => dir !== "/ws/cold",
      }),
    ).toEqual(["/ws", "/ws/live"]);
  });

  test("non-default workspaces keep the single root target", () => {
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/repo",
        sessionSubdirectories: [],
        isTouched: touchAll,
      }),
    ).toEqual(["/repo"]);
  });

  test("keeps the root even when it is never reported as touched", () => {
    // The root must stay reachable: a legacy default-workspace session that
    // predates subdir isolation really does live there. With `rootOrder: "last"`
    // the contract is unchanged — root is still in the list — but its position
    // moves to the end, so it is probed only after live session subdirectories
    // have all answered "not found" (see sessionless-reply-routing.ts: a
    // root-first guess cold-boots the root on every reply).
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/aaa"],
        isTouched: () => false,
      }),
    ).toEqual(["/ws"]);
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/aaa"],
        isTouched: () => false,
        rootOrder: "last",
      }),
    ).toEqual(["/ws"]);
  });

  test("rootOrder: \"last\" 把 root 移到已就绪子目录之后（reply 扇出用）", () => {
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/aaa", "/ws/bbb"],
        isTouched: touchAll,
        rootOrder: "last",
      }),
    ).toEqual(["/ws/aaa", "/ws/bbb", "/ws"]);
  });

  test("rootOrder 缺省仍是 \"first\"（状态聚合共用的契约逐字不变）", () => {
    // session-status-aggregate.ts re-exports this function as
    // resolveSessionStatusDirectories; its 非默认工作区单查 root contract
    // depends on the default staying root-first.
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws/aaa"],
        isTouched: touchAll,
        rootOrder: "first",
      }),
    ).toEqual(["/ws", "/ws/aaa"]);
  });

  test("collapses a subdirectory that repeats the root", () => {
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["/ws", "/ws/aaa"],
        isTouched: touchAll,
      }),
    ).toEqual(["/ws", "/ws/aaa"]);
  });

  test("ignores blank candidates", () => {
    expect(
      resolveSessionlessReplyDirectories({
        rootDirectory: "/ws",
        sessionSubdirectories: ["", "   ", "/ws/aaa"],
        isTouched: touchAll,
      }),
    ).toEqual(["/ws", "/ws/aaa"]);
  });
});
