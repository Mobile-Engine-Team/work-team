import { describe, expect, it } from "bun:test";

import { createFirstSendSessionRegistry } from "../src/react-app/domains/session/chat/first-send-session-registry";

type TestSession = {
  id: string;
  title: string;
  time: { created: number; updated: number };
};

const createdSession = (): TestSession => ({
  id: "session-1",
  title: "New session - 2026-08-04T00:00:00.000Z",
  time: { created: 1, updated: 1 },
});

describe("first send session registry", () => {
  it("preserves a session update that arrives before formal registration", () => {
    const registry = createFirstSendSessionRegistry<TestSession>();
    let releases = 0;
    registry.begin("workspace-1", createdSession(), () => {
      releases += 1;
    });

    expect(registry.merge("workspace-1", "session-1", (session) => ({
      ...session,
      title: "首发会话初始化屏障",
      time: { ...session.time, updated: 2 },
    }))).toBe(true);

    expect(registry.consume("workspace-1", "session-1")).toEqual({
      id: "session-1",
      title: "首发会话初始化屏障",
      time: { created: 1, updated: 2 },
    });
    expect(releases).toBe(1);
  });

  it("keeps one tracking lease when retry begins with the same session", () => {
    const registry = createFirstSendSessionRegistry<TestSession>();
    let firstReleases = 0;
    let duplicateReleases = 0;
    registry.begin("workspace-1", createdSession(), () => {
      firstReleases += 1;
    });
    registry.merge("workspace-1", "session-1", (session) => ({
      ...session,
      title: "服务端新标题",
    }));

    const current = registry.begin("workspace-1", createdSession(), () => {
      duplicateReleases += 1;
    });

    expect(current.title).toBe("服务端新标题");
    expect(firstReleases).toBe(0);
    expect(duplicateReleases).toBe(1);
    expect(registry.consume("workspace-1", "session-1")?.title).toBe("服务端新标题");
    expect(firstReleases).toBe(1);
  });

  it("returns the latest session when releasing back to the draft", () => {
    const registry = createFirstSendSessionRegistry<TestSession>();
    let releases = 0;
    registry.begin("workspace-1", createdSession(), () => {
      releases += 1;
    });
    registry.merge("workspace-1", "session-1", (session) => ({
      ...session,
      title: "保留到重试的标题",
    }));

    expect(registry.release("workspace-1", "session-1")?.title).toBe("保留到重试的标题");
    expect(registry.has("workspace-1", "session-1")).toBe(false);
    expect(releases).toBe(1);
  });

  it("ignores updates for sessions outside the first-send lifecycle", () => {
    const registry = createFirstSendSessionRegistry<TestSession>();
    expect(registry.merge("workspace-1", "other", (session) => session)).toBe(false);
  });

  it("releases every remaining lease exactly once", () => {
    const registry = createFirstSendSessionRegistry<TestSession>();
    let releases = 0;
    registry.begin("workspace-1", createdSession(), () => {
      releases += 1;
    });
    registry.begin("workspace-2", { ...createdSession(), id: "session-2" }, () => {
      releases += 1;
    });

    registry.releaseAll();
    registry.releaseAll();

    expect(releases).toBe(2);
  });
});
