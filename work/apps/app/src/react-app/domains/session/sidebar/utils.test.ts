import { describe, expect, test } from "bun:test";

import type { SessionListItem } from "./session-list";
import { buildSessionTreeState, flattenSessionRows, orderRootSessions } from "./utils";

const makeRoot = (id: string, updated: number): SessionListItem => ({
  id,
  title: `会话 ${id}`,
  time: { created: updated, updated },
});

const idsOf = (sessions: SessionListItem[]) => sessions.map((session) => session.id);

describe("orderRootSessions —— 三段分区", () => {
  test("不传 updatedSessionIds 时：置顶优先，其余保留手动顺序", () => {
    const roots = [makeRoot("a", 100), makeRoot("b", 200), makeRoot("c", 300)];
    const ordered = orderRootSessions(roots, new Set(["c"]), ["b", "a", "c"]);
    expect(idsOf(ordered)).toEqual(["c", "b", "a"]);
  });

  test("置顶 → 有更新(按 updatedTime 倒序) → 其余(手动顺序)", () => {
    const roots = [makeRoot("a", 100), makeRoot("b", 200), makeRoot("c", 300), makeRoot("d", 400)];
    // 手动顺序 c,b,a,d;d 置顶;c/a 有更新且 c 更新更近。
    const ordered = orderRootSessions(
      roots,
      new Set(["d"]),
      ["c", "b", "a", "d"],
      new Set(["a", "c"]),
    );
    expect(idsOf(ordered)).toEqual(["d", "c", "a", "b"]);
  });

  test("置顶的会话即使在有更新集合里也不重复出现", () => {
    const roots = [makeRoot("a", 100), makeRoot("b", 200)];
    const ordered = orderRootSessions(
      roots,
      new Set(["a"]),
      ["a", "b"],
      new Set(["a", "b"]),
    );
    expect(idsOf(ordered)).toEqual(["a", "b"]);
  });
});

describe("flattenSessionRows —— updatedSessionIds 透传", () => {
  test("有更新的 root 经 orderRootSessions 排到手动顺序之前", () => {
    const sessions = [makeRoot("fresh", 300), makeRoot("stale", 100)];
    const tree = buildSessionTreeState(sessions);
    const rows = flattenSessionRows(
      sessions,
      10,
      tree,
      new Set(),
      new Set(),
      new Set(),
      ["fresh", "stale"],
      new Set(["stale"]),
    );
    expect(rows.map((row) => row.session.id)).toEqual(["stale", "fresh"]);
    expect(rows.every((row) => row.depth === 0)).toBe(true);
  });

  test("不传 updatedSessionIds 时保持手动顺序，rootLimit 生效", () => {
    const sessions = [makeRoot("fresh", 300), makeRoot("stale", 100)];
    const tree = buildSessionTreeState(sessions);
    const rows = flattenSessionRows(
      sessions,
      1,
      tree,
      new Set(),
      new Set(),
      new Set(),
      ["fresh", "stale"],
    );
    expect(rows.map((row) => row.session.id)).toEqual(["fresh"]);
  });
});
