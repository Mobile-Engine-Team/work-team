// 会话级降级日志（跨进程事实源）的单测：追加、幂等、跨进程可见、写者清空语义、坏行容忍。
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createMafSessionDegradeJournal } from "./session-degrade-journal";

let dir = "";
let filePath = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "maf-degrade-journal-"));
  filePath = path.join(dir, "maf-session-degrade.ndjson");
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function clock(start = 1_000) {
  const state = { t: start };
  return {
    now: () => state.t,
    advance(ms: number) {
      state.t += ms;
    },
  };
}

describe("createMafSessionDegradeJournal", () => {
  test("没有共享文件路径 = 不启用跨进程同步", () => {
    expect(createMafSessionDegradeJournal({ filePath: "" })).toBeNull();
    expect(createMafSessionDegradeJournal({ filePath: "   " })).toBeNull();
  });

  test("mark 后本进程立即判定为降级，并追加一行 NDJSON", async () => {
    const time = clock();
    const journal = createMafSessionDegradeJournal({ filePath, now: time.now });
    expect(journal).not.toBeNull();

    journal?.mark("ses-1");
    expect(journal?.degraded("ses-1")).toBe(true);
    expect(journal?.degraded("ses-2")).toBe(false);

    const raw = await readFile(filePath, "utf8");
    const lines = raw.split("\n").filter((line) => line.length > 0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toEqual({ s: "ses-1", at: 1_000 });
  });

  test("mark 幂等：同一会话只追加一次", async () => {
    const journal = createMafSessionDegradeJournal({ filePath });
    journal?.mark("ses-1");
    journal?.mark("ses-1");
    const raw = await readFile(filePath, "utf8");
    expect(raw.trim().split("\n")).toHaveLength(1);
  });

  test("跨进程可见：另一进程写入的条目本进程读得到（与先后顺序无关）", async () => {
    // 桌面主进程侧先起、引擎插件侧后起（真实时序），两侧指向同一份文件。
    const mainSide = createMafSessionDegradeJournal({ filePath, refreshIntervalMs: 0 });
    const pluginSide = createMafSessionDegradeJournal({ filePath, refreshIntervalMs: 0 });
    mainSide?.mark("ses-1");
    expect(pluginSide?.degraded("ses-1")).toBe(true);
  });

  test("唯一写者（独立 server）：创建时清空上一次运行的条目 = 本进程重启即恢复校验", async () => {
    await writeFile(filePath, `${JSON.stringify({ s: "ses-old", at: 500 })}\n`, "utf8");
    const journal = createMafSessionDegradeJournal({ filePath, truncateOnCreate: true, refreshIntervalMs: 0 });
    expect(journal?.degraded("ses-old")).toBe(false);
    expect(await readFile(filePath, "utf8")).toBe("");
  });

  test("非唯一写者（桌面主进程持有）：绝不清空——旧条目只是本轮运行内留下的状态", async () => {
    await writeFile(filePath, `${JSON.stringify({ s: "ses-run", at: 500 })}\n`, "utf8");
    const journal = createMafSessionDegradeJournal({ filePath, refreshIntervalMs: 0 });
    // 插件只读写不清：桌面主进程决定文件何时清空（应用启动时）。
    expect(journal?.degraded("ses-run")).toBe(true);
    expect(await readFile(filePath, "utf8")).toContain("ses-run");
  });

  test("损坏行 / 缺字段行被忽略，不影响同一文件里的合法行", async () => {
    await writeFile(
      filePath,
      `{"s":"ses-a","at":2000}\nnot-json\n{"s":""}\n{"at":2000}\n{"s":"ses-b","at":2000}\n`,
      "utf8",
    );
    const journal = createMafSessionDegradeJournal({ filePath, refreshIntervalMs: 0 });
    expect(journal?.sessions().sort()).toEqual(["ses-a", "ses-b"]);
  });

  test("读盘节流：节流窗口内不重读，窗口过后能看到另一进程的新条目", async () => {
    const time = clock();
    const pluginSide = createMafSessionDegradeJournal({ filePath, refreshIntervalMs: 1_000, now: time.now });
    expect(pluginSide?.degraded("ses-1")).toBe(false); // 首次调用即读盘（lastRefresh=0）

    await writeFile(filePath, `${JSON.stringify({ s: "ses-1", at: 1_000 })}\n`, "utf8");
    time.advance(500);
    expect(pluginSide?.degraded("ses-1")).toBe(false); // 节流窗口内不重读

    time.advance(600);
    expect(pluginSide?.degraded("ses-1")).toBe(true);
  });

  test("目录不存在时 mark 自动创建", async () => {
    const nested = path.join(dir, "logs", "deep", "maf-session-degrade.ndjson");
    const journal = createMafSessionDegradeJournal({ filePath: nested });
    journal?.mark("ses-1");
    expect(await readFile(nested, "utf8")).toContain("ses-1");
  });
});
