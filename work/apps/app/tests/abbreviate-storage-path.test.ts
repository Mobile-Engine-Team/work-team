import { describe, expect, test } from "bun:test";

import {
  STORAGE_PATH_TOOLTIP_MAX_CHARS,
  abbreviateStoragePath,
  collectDirTargetValues,
  resolveStorageTooltipPath,
} from "../src/components/chat/artifact-storage-path";
import {
  resetWorkspaceAbsolutePathCache,
  resolveWorkspaceFileAbsolutePathCached,
} from "../src/react-app/domains/session/artifacts/workspace-file-path";
import type { OpenworkWorkspaceFileAbsolutePath } from "../src/app/lib/openwork-server";
import type { OpenTarget } from "../src/react-app/domains/session/artifacts/open-target";

/**
 * 产物存储路径的 Tooltip 缩略：默认上限 100 字符（STORAGE_PATH_TOOLTIP_MAX_CHARS），
 * 超长时保留「根 + 文件名」，从文件的直接父目录开始逐级向上并入中部「…」直到达标。
 * 算法场景用例显式传 max=50，避免随默认值变化而漂移。
 */
describe("abbreviateStoragePath", () => {
  test("未超长时原样返回（含默认上限边界值 100）", () => {
    expect(abbreviateStoragePath("/mobileworkspace/修改摘要.md")).toBe(
      "/mobileworkspace/修改摘要.md",
    );
    expect(abbreviateStoragePath("a".repeat(STORAGE_PATH_TOOLTIP_MAX_CHARS))).toBe(
      "a".repeat(STORAGE_PATH_TOOLTIP_MAX_CHARS),
    );
  });

  test("超过默认上限 100 时缩略且结果恒 ≤ 上限", () => {
    const path = `C:\\ws\\${"a".repeat(100)}`;
    expect(path.length).toBeGreaterThan(STORAGE_PATH_TOOLTIP_MAX_CHARS);
    const result = abbreviateStoragePath(path);
    expect(result.length).toBeLessThanOrEqual(STORAGE_PATH_TOOLTIP_MAX_CHARS);
  });

  test("Windows 路径：从最内层父目录开始逐级省略", () => {
    // 66 字符 → 省略 sessions\xxx 仍超（55）→ 再省略 mobilework 得 44
    expect(
      abbreviateStoragePath(
        "C:\\Users\\ysg\\AppData\\Local\\Temp\\mobilework\\sessions\\xxx\\年度总结报告.pdf",
        50,
      ),
    ).toBe("C:\\Users\\ysg\\AppData\\Local\\Temp\\…\\年度总结报告.pdf");
  });

  test("POSIX 路径：保留根与文件名，逐级并入中部「…」", () => {
    expect(
      abbreviateStoragePath(
        "/home/ysg/workspaces/client2/outputs/eval-shards/report-final.pdf",
        50,
      ),
    ).toBe("/home/ysg/workspaces/client2/…/report-final.pdf");
  });

  test("http(s) URL 同样适用且保持协议分隔符", () => {
    expect(
      abbreviateStoragePath(
        "https://example.com/reports/2026/q3/very-long-report-name-final.pdf",
        50,
      ),
    ).toBe("https://…/very-long-report-name-final.pdf");
  });

  test("根 + … + 文件名仍超长时去掉根", () => {
    // C:\…\文件名 = 51 > 50，但 …\文件名 = 48 ≤ 50 → 保留去掉根的形式
    const fileName = `${"a".repeat(42)}.pdf`;
    expect(abbreviateStoragePath(`C:\\Downloads\\${fileName}`, 50)).toBe(`…\\${fileName}`);
  });

  test("极端超长文件名最终截断文件名本身，结果恒 ≤ 上限", () => {
    const fileName = `${"a".repeat(48)}.pdf`;
    const result = abbreviateStoragePath(`C:\\ws\\${fileName}`, 50);
    expect(result).toBe(`${"a".repeat(48)}.…`);
    expect(result.length).toBe(50);
  });

  test("无父目录可省略（根下直接放文件）时尾部截断", () => {
    expect(abbreviateStoragePath(`C:\\${"b".repeat(55)}`, 50)).toBe(
      `C:\\${"b".repeat(46)}…`,
    );
  });

  test("支持自定义上限", () => {
    expect(abbreviateStoragePath("/a/b/c/file.txt", 12)).toBe("/…/file.txt");
  });
});

describe("resolveStorageTooltipPath", () => {
  test("上报路径带目录段时原样返回", () => {
    expect(
      resolveStorageTooltipPath({
        path: "C:\\ws\\报告.pdf",
        dirTargetValues: [".mobilework/outbox/ses_1/报告.pdf"],
        sessionDirectory: "D:\\ws\\ses_dir",
      }),
    ).toBe("C:\\ws\\报告.pdf");
  });

  test("只报文件名时优先取带目录段的已解析目标（outbox 路径）", () => {
    expect(
      resolveStorageTooltipPath({
        path: "报告.pdf",
        dirTargetValues: [".mobilework/outbox/ses_1/报告.pdf"],
        sessionDirectory: "D:\\ws\\ses_dir",
      }),
    ).toBe(".mobilework/outbox/ses_1/报告.pdf");
  });

  test("无带目录目标时用会话真实目录拼接（Windows 反斜杠）", () => {
    expect(
      resolveStorageTooltipPath({
        path: "秋天作文.md",
        dirTargetValues: [],
        sessionDirectory: "D:\\workspaces\\ws\\20260101_sub",
      }),
    ).toBe("D:\\workspaces\\ws\\20260101_sub\\秋天作文.md");
  });

  test("会话目录带尾分隔符时不重复拼接（POSIX 正斜杠）", () => {
    expect(
      resolveStorageTooltipPath({
        path: "report.md",
        dirTargetValues: [],
        sessionDirectory: "/home/u/ws/sub/",
      }),
    ).toBe("/home/u/ws/sub/report.md");
  });

  test("全部缺失时原样返回（含空路径）", () => {
    expect(
      resolveStorageTooltipPath({ path: "报告.pdf", dirTargetValues: [], sessionDirectory: null }),
    ).toBe("报告.pdf");
    expect(
      resolveStorageTooltipPath({ path: "", dirTargetValues: [], sessionDirectory: "D:\\ws" }),
    ).toBe("");
  });
});

/** 构造最小合法的文件型 OpenTarget（仅 collectDirTargetValues 测试用）。 */
function fileTarget(value: string): OpenTarget {
  return {
    id: `t-${value}`,
    kind: "file",
    value,
    name: value.split(/[\\/]/).pop() ?? value,
    preview: "text",
    confidence: 1,
    reason: "test",
  };
}

/**
 * 带目录段的已解析目标收集：只保留 kind=file、带目录段且能对回 path 的候选，
 * 按原顺序输出 value —— 保证裸文件名的刮取目标不会混入 dirTargetValues、
 * outbox 路径永远优先。
 */
describe("collectDirTargetValues", () => {
  test("保留带目录段且命中的 file 目标，过滤裸文件名目标并保持原顺序", () => {
    const openTargets = [
      fileTarget("报告.pdf"),
      fileTarget(".mobilework/outbox/ses_1/报告.pdf"),
      fileTarget("其他.md"),
    ];
    expect(collectDirTargetValues(openTargets, "报告.pdf")).toEqual([
      ".mobilework/outbox/ses_1/报告.pdf",
    ]);
  });

  test("url 目标与不命中的文件目标均被过滤", () => {
    const urlTarget: OpenTarget = {
      id: "u1",
      kind: "url",
      value: "https://example.com/报告.pdf",
      name: "报告.pdf",
      preview: "browser",
      confidence: 1,
      reason: "test",
    };
    expect(collectDirTargetValues([urlTarget, fileTarget("别的.md")], "报告.pdf")).toEqual([]);
  });

  test("Windows 反斜杠绝对路径经 basename 兜底命中正斜杠目录目标", () => {
    const openTargets = [fileTarget(".mobilework/outbox/ses_1/report.md")];
    expect(collectDirTargetValues(openTargets, "D:\\ws\\sub\\report.md")).toEqual([
      ".mobilework/outbox/ses_1/report.md",
    ]);
  });

  test("目录目标不带分隔符（纯文件名形态）时不算带目录段", () => {
    const openTargets = [fileTarget("报告.pdf"), fileTarget("报告.md")];
    expect(collectDirTargetValues(openTargets, "报告.pdf")).toEqual([]);
  });
});

/** 构造最小 stub：只实现 resolveWorkspaceFileAbsolutePath，计数调用次数。 */
function stubClient(result: Partial<OpenworkWorkspaceFileAbsolutePath> | Error) {
  let calls = 0;
  return {
    calls: () => calls,
    client: {
      resolveWorkspaceFileAbsolutePath: async (): Promise<OpenworkWorkspaceFileAbsolutePath> => {
        calls += 1;
        if (result instanceof Error) throw result;
        return { ok: true, path: "p", absolutePath: "", ...result };
      },
    },
  };
}

/**
 * 产物绝对路径解析的进程内缓存：同一 (workspace, session, path) 只发一次
 * 服务端请求；失败不缓存，下次重试；重启语义由模块级 Map 天然保证（本套内
 * 验证重置入口即可）。
 */
describe("resolveWorkspaceFileAbsolutePathCached", () => {
  test("命中缓存：同 key 只发一次请求，不同 key 各自解析", async () => {
    resetWorkspaceAbsolutePathCache();
    const first = stubClient({ absolutePath: "C:\\ws\\a.pdf" });
    expect(
      await resolveWorkspaceFileAbsolutePathCached({
        client: first.client,
        workspaceId: "ws1",
        sessionId: "s1",
        path: "a.pdf",
      }),
    ).toBe("C:\\ws\\a.pdf");
    expect(
      await resolveWorkspaceFileAbsolutePathCached({
        client: first.client,
        workspaceId: "ws1",
        sessionId: "s1",
        path: "a.pdf",
      }),
    ).toBe("C:\\ws\\a.pdf");
    expect(first.calls()).toBe(1);

    expect(
      await resolveWorkspaceFileAbsolutePathCached({
        client: first.client,
        workspaceId: "ws1",
        sessionId: "s1",
        path: "b.pdf",
      }),
    ).toBe("C:\\ws\\a.pdf");
    expect(first.calls()).toBe(2);
  });

  test("会话/工作区不同的同路径不共享缓存", async () => {
    resetWorkspaceAbsolutePathCache();
    const stub = stubClient({ absolutePath: "C:\\ws\\x.md" });
    await resolveWorkspaceFileAbsolutePathCached({ client: stub.client, workspaceId: "ws1", sessionId: "s1", path: "x.md" });
    await resolveWorkspaceFileAbsolutePathCached({ client: stub.client, workspaceId: "ws1", sessionId: "s2", path: "x.md" });
    expect(stub.calls()).toBe(2);
  });

  test("失败不缓存：返回 null 且下次重试", async () => {
    resetWorkspaceAbsolutePathCache();
    const stub = stubClient(new Error("网络不可用"));
    expect(
      await resolveWorkspaceFileAbsolutePathCached({ client: stub.client, workspaceId: "ws1", sessionId: "s1", path: "a.pdf" }),
    ).toBeNull();
    expect(
      await resolveWorkspaceFileAbsolutePathCached({ client: stub.client, workspaceId: "ws1", sessionId: "s1", path: "a.pdf" }),
    ).toBeNull();
    expect(stub.calls()).toBe(2);
  });
});
