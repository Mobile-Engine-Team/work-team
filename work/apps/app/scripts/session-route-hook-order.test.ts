import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const sessionRoute = readFileSync(
  join(import.meta.dir, "../src/react-app/shell/session-route.tsx"),
  "utf8",
);

describe("SessionRoute hook order", () => {
  test("permission mode comes from the policy store, read after the surface memo", () => {
    // SRS v1.1 起档位只存在客户端策略层（permission-policy），不再有
    // permissionModeBySessionId 这份 React state —— 重复状态会和引擎回读漂移。
    const draftModeState = sessionRoute.indexOf("const [draftPermissionMode,");
    const duplicateModeState = sessionRoute.indexOf("const [permissionModeBySessionId,");
    const surfaceMemo = sessionRoute.indexOf("const surfaceProps = useMemo(");
    const policyRead = sessionRoute.indexOf(
      "getSessionPermissionMode(selectedWorkspaceId, selectedSessionId)",
      surfaceMemo,
    );

    expect(draftModeState).toBeGreaterThan(-1);
    expect(duplicateModeState).toBe(-1);
    expect(surfaceMemo).toBeGreaterThan(-1);
    expect(policyRead).toBeGreaterThan(surfaceMemo);
    expect(draftModeState).toBeLessThan(surfaceMemo);
  });
});
