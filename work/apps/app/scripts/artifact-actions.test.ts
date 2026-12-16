import { describe, expect, it } from "bun:test";

import type { OpenworkServerClient } from "../src/app/lib/openwork-server";
import { installWindowMock } from "../src/test/helpers/mock-window";
import {
  getComposerDraft,
  getComposerMentions,
  useComposerStateStore,
} from "../src/react-app/domains/session/surface/composer-state-store";
import {
  deriveArtifactMenuState,
  describeSaveFailureReason,
  quoteArtifactFileMatched,
  revealArtifactInFolder,
} from "../src/react-app/domains/session/artifacts/artifact-actions";
import { matchPathByCandidates } from "../src/react-app/domains/session/artifacts/open-target";

// bun test 没有 window：quoteArtifactFileMatched → quoteFileToComposer 末尾
// dispatchEvent 聚焦输入框，先补桩。统一走 mock-window SSOT（§8 测试纪律：
// 禁止裸赋值 globalThis.window——writable 描述符问题会让同进程后续测试炸掉）。
installWindowMock({ dispatchEvent: () => {} });

/**
 * 产物右键菜单四项操作的可用性口径（deriveArtifactMenuState）与
 * 「打开所在文件夹」的环境守卫。置灰规则由消息列表与工作台两处菜单共用，
 * 这里锁定矩阵防止两处口径漂移。
 */
describe("deriveArtifactMenuState", () => {
  it("本地工作区文件：四项全可用（canPreview 前提下）", () => {
    expect(
      deriveArtifactMenuState({ kind: "file", canPreview: true, canReveal: true, canSaveAs: true, canQuote: true }),
    ).toEqual({ open: true, reveal: true, saveAs: true, quote: true });
  });

  it("远端工作区/Web 端：reveal 置灰，其余不受影响", () => {
    expect(
      deriveArtifactMenuState({ kind: "file", canPreview: true, canReveal: false, canSaveAs: true, canQuote: true }),
    ).toEqual({ open: true, reveal: false, saveAs: true, quote: true });
  });

  it("URL 直链产物：reveal 一律置灰（无本机路径，FILE-27）", () => {
    expect(
      deriveArtifactMenuState({ kind: "url", canPreview: true, canReveal: true, canSaveAs: true, canQuote: true }),
    ).toEqual({ open: true, reveal: false, saveAs: true, quote: true });
  });

  it("不可预览（消息列表未命中任何预览通道）：open 置灰，其余照常", () => {
    expect(
      deriveArtifactMenuState({ kind: "file", canPreview: false, canReveal: true, canSaveAs: true, canQuote: true }),
    ).toEqual({ open: false, reveal: true, saveAs: true, quote: true });
  });

  it("桥缺失（回放等场景）：saveAs/quote 随能力位置灰", () => {
    expect(
      deriveArtifactMenuState({ kind: "file", canPreview: true, canReveal: false, canSaveAs: false, canQuote: false }),
    ).toEqual({ open: true, reveal: false, saveAs: false, quote: false });
  });
});

describe("revealArtifactInFolder", () => {
  it("远端工作区：直接 no-op，不触达服务端与桌面壳", async () => {
    const client = {
      resolveWorkspaceFileAbsolutePath: async () => {
        throw new Error("must not be called");
      },
    } as unknown as OpenworkServerClient;
    await expect(
      revealArtifactInFolder({
        client,
        workspaceId: "ws1",
        sessionId: "ses1",
        path: "out/report.md",
        remoteWorkspace: true,
      }),
    ).resolves.toBeUndefined();
  });
});

/**
 * 「另存为」落盘失败的自报原因（describeSaveFailureReason）：主进程 reason
 * 带诊断后缀，按前缀映射本地化文案并保留原始值，防止失败只剩一句「另存为失败」。
 */
describe("describeSaveFailureReason", () => {
  it("invalid_input：映射为内容无效并保留收到的实际类型", () => {
    expect(describeSaveFailureReason("invalid_input:Object")).toBe("保存内容无效（invalid_input:Object）");
  });

  it("permission_denied：映射为无写入权限并保留 OS 错误码", () => {
    expect(describeSaveFailureReason("permission_denied:EACCES")).toBe(
      "没有写入该位置的权限（permission_denied:EACCES）",
    );
  });

  it("write_failed：映射为写入失败并保留错误码与消息", () => {
    expect(describeSaveFailureReason("write_failed:unknown:EPERM: operation not permitted")).toBe(
      "写入文件失败（write_failed:unknown:EPERM: operation not permitted）",
    );
  });

  it("未知前缀：回落到通用文案", () => {
    expect(describeSaveFailureReason("weird_reason")).toBe("另存为失败（weird_reason）");
  });
});

/**
 * 路径口径匹配核心（matchPathByCandidates）：精确 → 后缀 → basename 的唯一
 * 顺序。matchFileTargetByPath（OpenTarget）与产物引用列表匹配（字符串）共用，
 * 锁定顺序防止两处漂移。
 */
describe("matchPathByCandidates", () => {
  const paths = ["2026-10-09-14-44-45/秋天作文5-秋天的校园.md", "out/report.md"];

  it("精确命中优先于后缀", () => {
    expect(matchPathByCandidates("out/report.md", paths, (p) => p)).toBe("out/report.md");
  });

  it("agent 上报的绝对路径按后缀命中列表形态（反斜杠归一）", () => {
    expect(
      matchPathByCandidates("D:\\ws\\2026-10-09-14-44-45\\秋天作文5-秋天的校园.md", paths, (p) => p),
    ).toBe("2026-10-09-14-44-45/秋天作文5-秋天的校园.md");
  });

  it("裸文件名按 basename 兜底（刮取形态 → 带会话目录前缀的列表形态）", () => {
    expect(matchPathByCandidates("秋天作文5-秋天的校园.md", paths, (p) => p)).toBe(
      "2026-10-09-14-44-45/秋天作文5-秋天的校园.md",
    );
  });

  it("列表里不存在：返回 undefined", () => {
    expect(matchPathByCandidates("missing.md", paths, (p) => p)).toBeUndefined();
  });
});

/**
 * 「添加到对话框」引用值同源（quoteArtifactFileMatched）：产物行统一经引擎
 * file.list 列表匹配取 @ 同形态的工作区相对路径再插入（不区分是否命中归一
 * 目标），未命中 toast 且**不插入**，杜绝把裸文件名刮取形态/无效绝对路径塞进
 * 对话框后在发送时暴雷 sessionFailed(File not found)。
 */
describe("quoteArtifactFileMatched", () => {
  const store = () => useComposerStateStore.getState();
  const setupDraft = (sessionId: string) => {
    store().setDraft(sessionId, "请看这个文件");
    store().setMentions(sessionId, {});
  };

  it("裸文件名命中列表：插入带会话目录前缀的 @ 同形态路径（不是原始裸名）", async () => {
    const sessionId = "quote-match-ok";
    setupDraft(sessionId);
    const searchFiles = async () => ["2026-10-09-14-44-45/秋天作文5-秋天的校园.md"];

    await expect(
      quoteArtifactFileMatched({
        searchFiles,
        sessionId,
        path: "秋天作文5-秋天的校园.md",
      }),
    ).resolves.toBe(true);

    expect(getComposerDraft(store(), sessionId)).toContain("@");
    expect(getComposerMentions(store(), sessionId)["2026-10-09-14-44-45/秋天作文5-秋天的校园.md"]).toBe(
      "file",
    );
    expect(getComposerMentions(store(), sessionId)["秋天作文5-秋天的校园.md"]).toBeUndefined();
  });

  it(".mobilework/ 落盘标记：不查列表，直接引用原路径", async () => {
    const sessionId = "quote-match-inbox";
    setupDraft(sessionId);
    const searchFiles = async () => {
      throw new Error("must not be called");
    };

    await expect(
      quoteArtifactFileMatched({
        searchFiles,
        sessionId,
        path: ".mobilework/inbox/ses1/report.md",
      }),
    ).resolves.toBe(true);

    expect(getComposerMentions(store(), sessionId)[".mobilework/inbox/ses1/report.md"]).toBe("file");
  });

  it("列表未命中（文件不在工作区/未产出）：返回 false 且不插入", async () => {
    const sessionId = "quote-match-miss";
    setupDraft(sessionId);
    const searchFiles = async () => ["2026-10-09-14-44-45/秋天作文5-秋天的校园.md"];

    await expect(
      quoteArtifactFileMatched({
        searchFiles,
        sessionId,
        path: "missing.md",
      }),
    ).resolves.toBe(false);

    expect(getComposerDraft(store(), sessionId)).toBe("请看这个文件");
    expect(getComposerMentions(store(), sessionId)).toEqual({});
  });

  it("列表查询失败：返回 false 且不插入", async () => {
    const sessionId = "quote-match-error";
    setupDraft(sessionId);
    const searchFiles = async () => {
      throw new Error("engine unreachable");
    };

    await expect(
      quoteArtifactFileMatched({ searchFiles, sessionId, path: "out/report.md" }),
    ).resolves.toBe(false);

    expect(getComposerDraft(store(), sessionId)).toBe("请看这个文件");
    expect(getComposerMentions(store(), sessionId)).toEqual({});
  });

  /**
   * 工作区外绝对路径（source 模式交付，如桌面输出目录）永远不在引擎 file.list
   * 里，列表匹配必然失败——改为经服务端 resolve-path（FILE-7 授权：路径须为当前
   * 任务成功登记的 source 交付路径且文件存在）核验后引用原始绝对路径；未登记/
   * 已删除/核验通道缺失 → toast 且不插入。
   */
  describe("工作区外绝对路径（source 交付）", () => {
    const desktopFile = "C:\\Users\\ysg\\Desktop\\冬天.md";
    const authorizedClient = {
      resolveWorkspaceFileAbsolutePath: async () => ({ absolutePath: desktopFile }),
    } as unknown as OpenworkServerClient;
    const unauthorizedClient = {
      resolveWorkspaceFileAbsolutePath: async () => {
        throw new Error("Absolute path is not a registered result_file source");
      },
    } as unknown as OpenworkServerClient;

    it("列表未命中但服务端授权核验通过：引用原始绝对路径", async () => {
      const sessionId = "quote-match-abs-ok";
      setupDraft(sessionId);
      const searchFiles = async () => ["out/report.md"];

      await expect(
        quoteArtifactFileMatched({
          searchFiles,
          sessionId,
          path: desktopFile,
          client: authorizedClient,
          workspaceId: "ws1",
        }),
      ).resolves.toBe(true);

      expect(getComposerDraft(store(), sessionId)).toContain(`@${desktopFile}`);
      expect(getComposerMentions(store(), sessionId)[desktopFile]).toBe("file");
    });

    it("服务端授权核验失败（未登记/已删除）：返回 false 且不插入", async () => {
      const sessionId = "quote-match-abs-denied";
      setupDraft(sessionId);
      const searchFiles = async () => [];

      await expect(
        quoteArtifactFileMatched({
          searchFiles,
          sessionId,
          path: desktopFile,
          client: unauthorizedClient,
          workspaceId: "ws1",
        }),
      ).resolves.toBe(false);

      expect(getComposerDraft(store(), sessionId)).toBe("请看这个文件");
      expect(getComposerMentions(store(), sessionId)).toEqual({});
    });

    it("核验通道缺失（client/workspaceId 未注入）：返回 false 且不插入", async () => {
      const sessionId = "quote-match-abs-no-client";
      setupDraft(sessionId);
      const searchFiles = async () => [];

      await expect(
        quoteArtifactFileMatched({ searchFiles, sessionId, path: desktopFile }),
      ).resolves.toBe(false);

      expect(getComposerMentions(store(), sessionId)).toEqual({});
    });

    it("列表查询失败时绝对路径仍走服务端核验兜底", async () => {
      const sessionId = "quote-match-abs-list-error";
      setupDraft(sessionId);
      const searchFiles = async () => {
        throw new Error("engine unreachable");
      };

      await expect(
        quoteArtifactFileMatched({
          searchFiles,
          sessionId,
          path: desktopFile,
          client: authorizedClient,
          workspaceId: "ws1",
        }),
      ).resolves.toBe(true);

      expect(getComposerMentions(store(), sessionId)[desktopFile]).toBe("file");
    });
  });
});
