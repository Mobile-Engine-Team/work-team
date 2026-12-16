import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { SessionSubdirMapError, SessionSubdirStore, SESSION_SUBDIR_MAP_FILE, formatTaskDirTimestamp, isTimestampDirId, resolveTimestampChildDir, TASK_ARTIFACT_DIR_NAME_PATTERN } from "./session-subdir-map.js";
import { mobileworkWorkspaceMarkerPath } from "@openwork/mobilework-paths";

const dirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mw-subdir-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** 历史会话夹具：老版本代码分配的随机 dirId / 复合路径只存在于既有映射文件里，直接写文件模拟。 */
function seedMapping(root: string, sessions: Record<string, string>, pending: string[] = []): void {
  writeFileSync(join(root, SESSION_SUBDIR_MAP_FILE), JSON.stringify({ version: 1, sessions, pending }), "utf8");
}

describe("SessionSubdirStore", () => {
  test("恢复目录时同名普通文件不能冒充目录", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    writeFileSync(join(root, dir), "保留用户文件");
    expect(() => store.ensureBoundDir("ses_source")).toThrow();
    expect(readFileSync(join(root, dir), "utf8")).toBe("保留用户文件");
  });

  test("只收起空子目录树，任意文件都保留", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const dir = store.allocateTimestampDir();
    store.bind("ses_source", dir);
    mkdirSync(join(root, dir, "a", "b"), { recursive: true });
    writeFileSync(join(root, dir, "a", "用户文件"), "保留");
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(false);
    expect(readFileSync(join(root, dir, "a", "用户文件"), "utf8")).toBe("保留");
    rmSync(join(root, dir, "a", "用户文件"));
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    expect(store.resolveDir("ses_source")).toBe(dir);
  });

  test("整理占用恢复原目录、后续执行再次恢复，绑定与票据不变", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const name = store.allocateTimestampDir();
    store.bind("ses_source", name);
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    const before = readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8");
    const claim = store.claimReusedDirectory("ses_source");
    if (!claim) throw new Error("有效来源必须可占用");
    try {
      claim.attach("ses_memory");
      expect(claim.directory).toBe(join(root, name));
      expect(existsSync(claim.directory)).toBe(true);
      expect(new SessionSubdirStore(root).releaseEmptyBoundDir("ses_source")).toBe(false);
      rmSync(claim.directory, { recursive: true });
      expect(new SessionSubdirStore(root).ensureBoundDir("ses_memory")).toBe(claim.directory);
      expect(existsSync(claim.directory)).toBe(true);
      expect(readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8")).toBe(before);
    } finally { claim.release(); }
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
  });

  test("收起已拿到目录后到达整理占用，真实删除复核阻止移除；删除整理后可收起", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const name = store.allocateTimestampDir();
    store.bind("ses_source", name);
    const scheduledTarget = store.emptyFlatBoundDirectory("ses_source");
    expect(scheduledTarget).toBe(join(root, name));
    const claim = store.claimReusedDirectory("ses_source");
    if (!claim) throw new Error("有效来源必须可占用");
    claim.attach("ses_memory");
    expect(new SessionSubdirStore(root).releaseEmptyBoundDir("ses_source")).toBe(false);
    if (!scheduledTarget) throw new Error("来源目录必须曾被真实收起路径选中");
    expect(existsSync(scheduledTarget)).toBe(true);
    expect(new SessionSubdirStore(root).unbindSession("ses_memory")).toBeNull();
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    expect(store.resolveDir("ses_source")).toBe(name);
  });

  test("来源解绑与跨工作区不会让整理重建旧目录，未建立占用也不产生票据", () => {
    const root = tempRoot();
    const otherRoot = tempRoot();
    const store = new SessionSubdirStore(root);
    const name = store.allocateTimestampDir();
    store.bind("ses_source", name);
    const claim = store.claimReusedDirectory("ses_source");
    if (!claim) throw new Error("有效来源必须可占用");
    try {
      claim.attach("ses_memory");
      expect(new SessionSubdirStore(otherRoot).ensureBoundDir("ses_memory")).toBeNull();
      expect(new SessionSubdirStore(otherRoot).claimReusedDirectory("ses_source")).toBeNull();
      expect(store.unbindSession("ses_source")).toBe(name);
      rmSync(join(root, name), { recursive: true });
      expect(store.ensureBoundDir("ses_memory")).toBeNull();
      expect(store.claimReusedDirectory("ses_source")).toBeNull();
      expect(existsSync(join(root, name))).toBe(false);
      expect(store.listPendingDirs()).toEqual([]);
    } finally { claim.release(); }
  });

  test("服务退出只释放自己的整理占用，不清掉其它所有者的保护", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const name = store.allocateTimestampDir();
    store.bind("ses_source", name);
    const ownerA = {};
    const ownerB = {};
    const a = store.claimReusedDirectory("ses_source", ownerA);
    const b = store.claimReusedDirectory("ses_source", ownerB);
    if (!a || !b) throw new Error("有效来源必须可占用");
    try {
      a.attach("ses_memory_a");
      b.attach("ses_memory_b");
      SessionSubdirStore.releaseOwnedReusedDirectories(ownerA);
      expect(store.resolveDir("ses_memory_a")).toBeNull();
      expect(store.resolveDir("ses_memory_b")).toBe(name);
      expect(store.releaseEmptyBoundDir("ses_source")).toBe(false);
      SessionSubdirStore.releaseOwnedReusedDirectories(ownerB);
      expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    } finally { a.release(); b.release(); }
  });

  test("不确定创建的无ID保护在来源解绑或所有者退出后回收，旧handle不清除后来占用", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const name = store.allocateTimestampDir();
    store.bind("ses_source", name);
    const owner = {};
    const unknown = store.claimReusedDirectory("ses_source", owner);
    if (!unknown) throw new Error("有效来源必须可占用");
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(false);
    expect(store.unbindSession("ses_source")).toBe(name);
    store.bind("ses_source", name);
    const later = store.claimReusedDirectory("ses_source", {});
    if (!later) throw new Error("有效来源必须可占用");
    try {
      later.attach("ses_later");
      unknown.release();
      expect(store.releaseEmptyBoundDir("ses_source")).toBe(false);
    } finally { later.release(); }
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    const pending = store.claimReusedDirectory("ses_source", owner);
    if (!pending) throw new Error("有效来源必须可占用");
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(false);
    SessionSubdirStore.releaseOwnedReusedDirectories(owner);
    expect(store.releaseEmptyBoundDir("ses_source")).toBe(true);
    pending.release();
  });

  test("bind persists the mapping and resolveDir round-trips via a fresh store", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    mkdirSync(join(root, "d1"));
    store.bind("ses_abc", "d1");

    // A brand-new instance must read the persisted mapping from disk.
    const reopened = new SessionSubdirStore(root);
    expect(reopened.resolveDir("ses_abc")).toBe("d1");
    const parsed = JSON.parse(readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8"));
    expect(parsed.pending).toEqual([]);
  });

  test("resolveDir returns null for an unknown session", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    expect(store.resolveDir("nope")).toBeNull();
  });

  test("the mapping is written to the documented JSON file", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    mkdirSync(join(root, "d9"));
    store.bind("ses_1", "d9");

    const raw = readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8");
    const parsed = JSON.parse(raw);
    expect(parsed.sessions.ses_1).toBe("d9");
  });

  test("listDirs unions persisted values with on-disk subdirs (self-heal)", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    seedMapping(root, { ses_1: "mapped" });
    mkdirSync(join(root, "mapped"));

    // A subdir created out-of-band (e.g. mapping file lost) is still discovered.
    mkdirSync(join(root, "orphan"));

    const listed = store.listDirs().sort();
    expect(listed).toEqual(["mapped", "orphan"]);
  });

  test("listDirs excludes on-disk subdirs carrying the workspace marker (nested workspace), keeps mapped dirs", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    seedMapping(root, { ses_1: "mapped" });
    mkdirSync(join(root, "mapped"));
    // Expert workflows write .opencode/scripts inside session dirs — bare .opencode
    // must NOT exclude the dir from discovery (2026-09-22 session-vanish regression).
    mkdirSync(join(root, "mapped", ".opencode"));

    // A nested workspace root carries the explicit marker file -> must be excluded.
    mkdirSync(join(root, "项目A"), { recursive: true });
    writeFileSync(mobileworkWorkspaceMarkerPath(join(root, "项目A")), "{}\n", "utf8");
    // A plain on-disk dir (no marker) must stay discoverable (self-heal).
    mkdirSync(join(root, "orphan"));

    const listed = store.listDirs().sort();
    expect(listed).toEqual(["mapped", "orphan"]);
  });

  test("listDirs ignores the mapping file and non-directories", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "loose.txt"), "x");

    expect(store.listDirs()).toEqual(["real"]);
  });

  test("pruneMissingDirs drops entries whose subdir was deleted and rewrites the file", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    seedMapping(root, { ses_keep: "dir0", ses_gone: "dir1" }, ["dir2"]);
    mkdirSync(join(root, "dir0"));
    mkdirSync(join(root, "dir1"));
    mkdirSync(join(root, "dir2"));
    rmSync(join(root, "dir1"), { recursive: true, force: true });
    rmSync(join(root, "dir2"), { recursive: true, force: true });

    const pruned = store.pruneMissingDirs().sort();
    expect(pruned).toEqual(["dir1", "dir2"]);

    // A fresh store reads the pruned file: stale entries are gone for good.
    const reopened = new SessionSubdirStore(root);
    expect(reopened.resolveDir("ses_gone")).toBeNull();
    expect(reopened.resolveDir("ses_keep")).toBe("dir0");
    const parsed = JSON.parse(readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8"));
    expect(parsed.sessions).toEqual({ ses_keep: "dir0" });
    expect(parsed.pending).toEqual([]);
  });

  test("pruneMissingDirs keeps pending entries for existing dirs and is a no-op when nothing is missing", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    seedMapping(root, {}, ["p1"]);
    mkdirSync(join(root, "p1"));

    const before = readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8");
    expect(store.pruneMissingDirs()).toEqual([]);
    expect(readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8")).toBe(before);
  });
});

describe("任务产物时间目录", () => {
  // Date 构造器本身按本地时区取值 → formatTaskDirTimestamp 的本地时区口径在
  // 任何 TZ 环境下都可确定性断言。
  test("formatTaskDirTimestamp 生成 YYYY-MM-DD-HH-mm-ss（补零）", () => {
    expect(formatTaskDirTimestamp(new Date(2026, 7, 31, 18, 5, 33))).toBe("2026-08-31-18-05-33");
    expect(formatTaskDirTimestamp(new Date(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02-03-04-05");
  });

  // 能力响应下发的命名模式常量必须与实际生成的目录名形状一致，否则客户端拿到的
  // 提示会误导。逐段位数锁死两个事实源。
  test("TASK_ARTIFACT_DIR_NAME_PATTERN 与实际目录名形状一致（能力响应契约）", () => {
    expect(TASK_ARTIFACT_DIR_NAME_PATTERN).toBe("YYYY-MM-DD-HH-mm-ss");
    const sample = formatTaskDirTimestamp(new Date(2026, 7, 31, 18, 5, 33)).split("-");
    const pattern = TASK_ARTIFACT_DIR_NAME_PATTERN.split("-");
    expect(sample).toHaveLength(pattern.length);
    sample.forEach((segment, index) => {
      expect(segment).toHaveLength(pattern[index]!.length);
    });
  });

  test("isTimestampDirId 匹配时间名（含同秒碰撞的 -N 后缀），拒绝随机名与变体", () => {
    expect(isTimestampDirId("2026-08-31-18-05-33")).toBe(true);
    expect(isTimestampDirId("2026-08-31-18-05-33-2")).toBe(true);
    expect(isTimestampDirId("2g9586y2")).toBe(false);
    expect(isTimestampDirId("2026-08-31")).toBe(false);
    expect(isTimestampDirId("2026-8-31-18-05-33")).toBe(false);
    expect(isTimestampDirId("2026-08-31T18-05-33")).toBe(false);
  });

  test("allocateTimestampDir 在工作区根创建（扁平形态，无容器层）且不进映射", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);

    const tsName = store.allocateTimestampDir(now);

    expect(tsName).toBe("2026-08-31-18-05-33");
    expect(existsSync(join(root, "2026-08-31-18-05-33"))).toBe(true);
    // 分配原语不写映射：票据由 reserveTimestampDir 落盘，sessionId → 目录名由调用方
    // （proxyOpencodeRequest）在 opencode 响应后 bind。映射文件里不应有残留。
    expect(store.listMappedDirs()).toEqual([]);
    expect(store.listPendingDirs()).toEqual([]);
  });

  test("reserveTimestampDir 分配目录并落盘创建票据（pending）；bind 与 discardReservedDir 都清票据", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);

    const reserved = store.reserveTimestampDir(now);
    expect(reserved).toBe("2026-08-31-18-05-33");
    expect(store.listPendingDirs()).toEqual([reserved]);
    // 票据跨进程可见：新 store 实例（等价于重启后重新读盘）也看得到。
    expect(new SessionSubdirStore(root).listPendingDirs()).toEqual([reserved]);

    // 结算成功：bind 清票据，目录与会话映射保留。
    store.bind("ses_1", reserved);
    expect(store.listPendingDirs()).toEqual([]);
    expect(existsSync(join(root, reserved))).toBe(true);

    // 结算失败（引擎明确拒绝 / 补结算判定零行）：清票据 + 删仍为空的目录。
    const second = store.reserveTimestampDir(now);
    expect(store.listPendingDirs()).toEqual([second]);
    expect(store.discardReservedDir(second)).toEqual({ ticketCleared: true, dirRemoved: true });
    expect(store.listPendingDirs()).toEqual([]);
    expect(existsSync(join(root, second))).toBe(false);
  });

  test("allocateTimestampDir 同秒碰撞追加 -2、-3 序号（不得静默共享目录）", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);

    const first = store.allocateTimestampDir(now);
    const second = store.allocateTimestampDir(now);
    const third = store.allocateTimestampDir(now);

    expect(first).toBe("2026-08-31-18-05-33");
    expect(second).toBe("2026-08-31-18-05-33-2");
    expect(third).toBe("2026-08-31-18-05-33-3");
    // 三个目录都实际存在且互不重合。
    expect(existsSync(join(root, first))).toBe(true);
    expect(existsSync(join(root, second))).toBe(true);
    expect(existsSync(join(root, third))).toBe(true);
  });

  test("已绑定或仍在票据里的时间名，目录收起后也不会被新任务抢走", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);
    const bound = store.allocateTimestampDir(now);
    store.bind("ses_kept", bound);
    rmSync(join(root, bound), { recursive: true, force: true });

    const pending = store.reserveTimestampDir(now);
    expect(pending).toBe("2026-08-31-18-05-33-2");
    rmSync(join(root, pending), { recursive: true, force: true });

    const next = store.allocateTimestampDir(now);
    expect(next).toBe("2026-08-31-18-05-33-3");
    expect(store.resolveDir("ses_kept")).toBe(bound);
    expect(store.listPendingDirs()).toEqual([pending]);
  });

  test("没有文件的扁平时间目录会收起并按原名重建；有文件、历史目录不动", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);
    const emptyName = store.allocateTimestampDir(now);
    store.bind("ses_empty", emptyName);
    mkdirSync(join(root, emptyName, "空壳"));

    const filledName = store.allocateTimestampDir(now);
    store.bind("ses_filled", filledName);
    writeFileSync(join(root, filledName, "报告.md"), "内容");

    mkdirSync(join(root, "dir_legacy"));
    store.bind("ses_legacy", "dir_legacy");
    store.bind("ses_composite", "box/2026-08-31-18-05-33");
    mkdirSync(join(root, "box", "2026-08-31-18-05-33"), { recursive: true });

    expect(store.emptyFlatBoundDirectory("ses_empty")).toBe(join(root, emptyName));
    expect(store.listEmptyFlatBoundDirectories()).toEqual([{ sessionId: "ses_empty", directory: join(root, emptyName) }]);
    expect(store.emptyFlatBoundDirectory("ses_filled")).toBeNull();
    expect(store.emptyFlatBoundDirectory("ses_legacy")).toBeNull();

    expect(store.releaseEmptyBoundDir("ses_empty")).toBe(true);
    expect(existsSync(join(root, emptyName))).toBe(false);
    expect(store.resolveDir("ses_empty")).toBe(emptyName);
    expect(store.releaseEmptyBoundDir("ses_filled")).toBe(false);
    expect(existsSync(join(root, filledName, "报告.md"))).toBe(true);
    expect(store.releaseEmptyBoundDir("ses_legacy")).toBe(false);
    expect(existsSync(join(root, "dir_legacy"))).toBe(true);
    expect(store.releaseEmptyBoundDir("ses_composite")).toBe(false);
    expect(existsSync(join(root, "box", "2026-08-31-18-05-33"))).toBe(true);

    expect(store.ensureBoundDir("ses_empty")).toBe(join(root, emptyName));
    expect(existsSync(join(root, emptyName))).toBe(true);
    expect(store.resolveDir("ses_empty")).toBe(emptyName);
    expect(store.ensureBoundDir("ses_legacy")).toBeNull();

    expect(store.pruneMissingDirs()).toEqual([]);
    rmSync(join(root, emptyName), { recursive: true, force: true });
    expect(store.pruneMissingDirs()).toEqual([]);
    expect(store.resolveDir("ses_empty")).toBe(emptyName);

    rmSync(join(root, "dir_legacy"), { recursive: true, force: true });
    expect(store.pruneMissingDirs()).toEqual(["dir_legacy"]);
    expect(store.resolveDir("ses_legacy")).toBeNull();
    expect(store.resolveDir("ses_empty")).toBe(emptyName);
  });

  test("收起只认明确工作区的映射，不猜测实例目录的任意父级", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);
    const name = store.allocateTimestampDir(now);
    store.bind("ses_1", name);

    expect(new SessionSubdirStore(root).releaseEmptyBoundDir("ses_1")).toBe(true);
    expect(existsSync(join(root, name))).toBe(false);
    expect(store.resolveDir("ses_1")).toBe(name);
    expect(new SessionSubdirStore(join(root, "box")).releaseEmptyBoundDir("ses_1")).toBe(false);
  });

  test("allocateTimestampDir 原子分配：重名目录（并发抢先 mkdir）触发 EEXIST 递增序号，不共享、不覆盖", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const now = new Date(2026, 7, 31, 18, 5, 33);
    // 模拟并发同秒 create 的「先到者」：目录已存在且内含产物。
    const base = "2026-08-31-18-05-33";
    mkdirSync(join(root, base));
    writeFileSync(join(root, base, "别人的产物.txt"), "data");

    const allocated = store.allocateTimestampDir(now);

    // EEXIST → -2 序号，绝不静默复用已存在目录（recursive mkdir 时代会串扰）。
    expect(allocated).toBe(`${base}-2`);
    expect(existsSync(join(root, allocated))).toBe(true);
    // 先到者的目录与其内容原样保留。
    expect(readFileSync(join(root, base, "别人的产物.txt"), "utf8")).toBe("data");
  });

  test("resolveTimestampChildDir 返回最旧的时间目录，忽略普通/随机目录；父目录缺失 → null", () => {
    const root = tempRoot();
    const container = join(root, "c0");
    mkdirSync(join(container, "2026-08-31-10-00-00"), { recursive: true });
    mkdirSync(join(container, "notes"));
    mkdirSync(join(container, "2g9586y2"));

    expect(resolveTimestampChildDir(container)).toBe("2026-08-31-10-00-00");

    // 理论上不该出现第二个时间目录；出现时取最旧（创建时分配的那个）。
    mkdirSync(join(container, "2026-08-31-11-00-00"));
    expect(resolveTimestampChildDir(container)).toBe("2026-08-31-10-00-00");

    expect(resolveTimestampChildDir(join(root, "missing"))).toBeNull();
  });

  test("listDirs 三态混存：扁平时间目录、历史随机目录按自身扫，历史复合容器只扫复合路径", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    // 新扁平会话：映射值 = 时间目录名，目录在根下。
    const flat = "2026-08-31-18-05-33";
    // 历史复合会话：随机容器承载嵌套时间目录，映射值 = 复合路径。
    const composite = "c0/2026-08-30-09-00-00";
    // 更早的历史会话：随机目录，无时间子目录。
    const legacy = "legacy1";
    seedMapping(root, { ses_flat: flat, ses_composite: composite, ses_legacy: legacy });
    mkdirSync(join(root, flat));
    mkdirSync(join(root, composite), { recursive: true });
    mkdirSync(join(root, legacy));

    const listed = store.listDirs().sort();
    expect(listed).toContain(flat);
    expect(listed).toContain(composite);
    expect(listed).toContain(legacy);
    // 容器本身不得作为会话目录出现（扇出会白启一个空实例）。
    expect(listed).not.toContain("c0");
  });
});

describe("会话目录绑定的护栏", () => {
  test("拒绝不安全目录名：绝对路径、路径穿越、反斜杠/冒号、空串", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    for (const dirId of ["/etc", "../escape", "a/../b", "a\\b", "C:evil", "", "."]) {
      expect(() => store.bind("ses_1", dirId)).toThrow(SessionSubdirMapError);
    }
    expect(() => store.bind("", "2026-01-01-00-00-00")).toThrow(SessionSubdirMapError);
  });

  test("一个目录只能属于一个会话：第二个会话认领同一目录即冲突", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const dirId = store.allocateTimestampDir();
    store.bind("ses_1", dirId);
    expect(() => store.bind("ses_2", dirId)).toThrow(SessionSubdirMapError);
    // 失败的绑定不得写入映射。
    expect(JSON.parse(readFileSync(join(root, SESSION_SUBDIR_MAP_FILE), "utf8")).sessions).toEqual({ ses_1: dirId });
  });

  test("一个会话只能绑一个目录：换绑即冲突；同一对重复绑是幂等的", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const first = store.allocateTimestampDir();
    const second = store.allocateTimestampDir();
    store.bind("ses_1", first);
    store.bind("ses_1", first);
    expect(() => store.bind("ses_1", second)).toThrow(SessionSubdirMapError);
    const fresh = new SessionSubdirStore(root);
    expect(fresh.resolveDir("ses_1")).toBe(first);
  });
});

describe("创建预留的结算（清票据 + 回收仍为空的自建目录）", () => {
  test("空的自建目录被回收；有产物的目录保留但票据照旧清掉", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const empty = store.reserveTimestampDir();
    expect(store.discardReservedDir(empty)).toEqual({ ticketCleared: true, dirRemoved: true });
    expect(existsSync(join(root, empty))).toBe(false);

    const withArtifact = store.reserveTimestampDir();
    writeFileSync(join(root, withArtifact, "outbox.txt"), "产物", "utf8");
    expect(store.discardReservedDir(withArtifact)).toEqual({ ticketCleared: true, dirRemoved: false });
    expect(existsSync(join(root, withArtifact, "outbox.txt"))).toBe(true);
    // 票据必须清掉：留着它会让 hasMappings() 恒为真、并让该目录永久进入扇出。
    expect(store.listPendingDirs()).toEqual([]);
    expect(store.hasMappings()).toBe(false);
  });

  test("目录不存在或目录名不安全：不回收也不抛错", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    expect(store.discardReservedDir("2026-01-01-00-00-00")).toEqual({ ticketCleared: false, dirRemoved: false });
    for (const dirId of ["../escape", "/etc", "", "a\\b"]) {
      expect(store.discardReservedDir(dirId)).toEqual({ ticketCleared: false, dirRemoved: false });
    }
    expect(existsSync(join(root, ".."))).toBe(true);
  });
});

describe("会话删除后的映射解绑", () => {
  test("只解绑映射：目录与产物保留；pending 同步清理", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const dirId = store.allocateTimestampDir();
    store.bind("ses_del", dirId);
    writeFileSync(join(root, dirId, "outbox.txt"), "产物", "utf8");

    expect(store.unbindSession("ses_del")).toBe(dirId);
    expect(new SessionSubdirStore(root).resolveDir("ses_del")).toBeNull();
    // 产物与目录都还在（是否随会话删除属产品决策，这里只解绑）。
    expect(existsSync(join(root, dirId, "outbox.txt"))).toBe(true);
    expect(store.listDirs()).toContain(dirId);
  });

  test("无映射、空 ID 都是空操作（幂等，不写坏映射）", () => {
    const root = tempRoot();
    const store = new SessionSubdirStore(root);
    const dirId = store.allocateTimestampDir();
    store.bind("ses_keep", dirId);
    expect(store.unbindSession("ses_missing")).toBeNull();
    expect(store.unbindSession("")).toBeNull();
    // 其他会话的映射不受影响。
    expect(new SessionSubdirStore(root).resolveDir("ses_keep")).toBe(dirId);
  });
});
