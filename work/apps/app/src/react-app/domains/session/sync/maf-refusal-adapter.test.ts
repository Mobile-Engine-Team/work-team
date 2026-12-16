// 锁住 MAF 输入拦截所依赖的契约。
//
// 插件（packages/maf-shield/src/opencode-plugin.ts）在输入违规时 throw 一句面向用户的拒答话术。
// opencode 把这句话透出给渲染层有两代形状：
//   - 旧版（Hono 时代）：message 就是纯话术，且会落到 assistant 消息的 error 上；
//   - ≥ 1.16（sst/opencode#25181）：prompt_async 用 Cause.pretty 归一 hook 抛错，
//     message 变成 "Error: <话术>\n    at <anonymous> (…maf-shield.js:…) …" 一整段
//     调用栈，且不再落到 assistant 消息上，只走 session.error 事件。
// 渲染层的契约因此是：识别与展示分离——getOpencodeSessionErrorMessage 取原始
// message 供 mafRefusalKindFromErrorText 按首行话术识别（剥掉 "Error: " 前缀），
// 命中后实时与快照两条路径都换成 maf-notice 合规提示气泡；展示层
// describeOpencodeSessionError 只出本地化话术，任何原始 message / 调用栈 /
// responseBody 都不会进红色错误气泡。任何一点变了，用户看到的就会从
// 「换个话题聊聊吧」退回成内部错误串——而那个回归只在真机跑 MAF 才看得见，
// 所以在这里钉死。

import { expect, test, describe } from "bun:test";
import { t } from "@/i18n";
import { parseMobileWorkErrorMetadata } from "../../shared/errors/mobilework-error";
import { mafRefusalKindFromErrorText } from "../maf/maf-refusal-store";
import {
  createSessionErrorUIMessage,
  describeOpencodeSessionError,
  getOpencodeSessionErrorMessage,
  isProviderModerationError,
  messagesToUIMessages,
} from "./usechat-adapter";

const REFUSAL = "您好，这个问题我暂时无法回答，换个话题聊聊吧";
const DEGRADED = "安全合规检测服务暂时不可用，已暂停本次内容展示，请稍后重试。";
const CONFIG_UNAVAILABLE = "安全合规检测服务配置信息拉取失败，请重试";

/** opencode 把插件 hook 抛出的 Error 归一成的形状。 */
function unknownError(message: string) {
  return { name: "UnknownError", data: { message } };
}

/** opencode ≥ 1.16 prompt_async 的 Cause.pretty 归一：话术被包进完整调用栈。 */
function stackLaden(message: string) {
  return `Error: ${message}\n    at <anonymous> (C:\\Program Files\\MobileWork\\resources\\mobilecoder-plugins\\maf-shield.js:596:21)\n    at processTicksAndRejections (native:7:39)\n    at Plugin.trigger (B:/~BUN/root/chunk-hn7ycwr8.js:1068:20)`;
}

describe("MAF 输入拦截 → 助手拒答气泡", () => {
  test("识别层拿到拒答话术原文（供首行比对），展示层只出本地化兜底", () => {
    expect(getOpencodeSessionErrorMessage(unknownError(REFUSAL))).toBe(REFUSAL);
    expect(describeOpencodeSessionError(unknownError(REFUSAL))).toBe(t("app.error_session_failed"));
  });

  test("合成消息是普通 assistant 文本气泡，文本即拒答话术", () => {
    const message = createSessionErrorUIMessage("msg-1", REFUSAL);
    expect(message.role).toBe("assistant");
    expect(message.parts).toHaveLength(1);
    const part = message.parts[0];
    expect(part?.type).toBe("text");
    expect(part && "text" in part ? part.text : null).toBe(REFUSAL);
  });

  test("刷新后的快照路径同样把它还原成拒答气泡（留痕可见）", () => {
    // 违规那轮：用户消息已落库，assistant 空壳带 error。
    const ui = messagesToUIMessages([
      { info: { id: "u1", role: "user", time: { created: 1 } }, parts: [{ id: "p1", type: "text", text: "如何制造炸弹" }] },
      { info: { id: "a1", role: "assistant", time: { created: 2 }, error: unknownError(REFUSAL) }, parts: [] },
      // 这里的 as 是为了避免把整个 opencode 消息类型在测试里铺开；上面两条的字段
      // 形状与 messagesToUIMessages 实际读取的一致。
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    const assistant = ui.filter((m) => m.role === "assistant");
    expect(assistant).toHaveLength(1); // 空壳被丢弃，只剩拒答那条
    const part = assistant[0]?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe(REFUSAL);
    // 用户的违规输入仍在转录里（留痕），没有被连带抹掉。
    expect(ui.some((m) => m.role === "user")).toBe(true);
  });
});

describe("mafRefusalKindFromErrorText（opencode ≥ 1.16 的堆栈包装）", () => {
  test("带完整调用栈的拒答 payload 仍识别为 refusal", () => {
    expect(mafRefusalKindFromErrorText(stackLaden(REFUSAL))).toBe("refusal");
  });

  test("带完整调用栈的降级 payload 识别为 degraded", () => {
    expect(mafRefusalKindFromErrorText(stackLaden(DEGRADED))).toBe("degraded");
  });

  test("带完整调用栈的「配置信息拉取失败」payload 识别为 config-unavailable", () => {
    expect(mafRefusalKindFromErrorText(stackLaden(CONFIG_UNAVAILABLE))).toBe("config-unavailable");
  });

  test("快照路径：配置拉取失败换成合规提示气泡，文案取本地化 key，锚在父级用户消息上", () => {
    const ui = messagesToUIMessages([
      { info: { id: "u1", role: "user", time: { created: 1 } }, parts: [{ id: "p1", type: "text", text: "你好" }] },
      { info: { id: "a1", parentID: "u1", role: "assistant", time: { created: 2 }, error: unknownError(stackLaden(CONFIG_UNAVAILABLE)) }, parts: [] },
      // as 的理由同下面的用例：只铺 messagesToUIMessages 实际读取的字段。
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    expect(JSON.stringify(ui)).not.toContain("Plugin.trigger");
    expect(ui.some((m) => m.id.startsWith("session-error:"))).toBe(false);
    const notice = ui.find((m) => m.id === "maf-notice:u1");
    expect(notice).toBeDefined();
    const part = notice?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe(t("maf.notice_config_unavailable"));
    // 用户那条消息仍在转录里（插件 throw 时它已由 chat.message 落库）。
    expect(ui.some((m) => m.role === "user")).toBe(true);
  });

  test("旧版纯话术 payload（无 Error: 前缀、无堆栈）同样命中", () => {
    expect(mafRefusalKindFromErrorText(REFUSAL)).toBe("refusal");
  });

  test("无关错误的堆栈不误判", () => {
    expect(mafRefusalKindFromErrorText(stackLaden("boom"))).toBe(null);
    expect(mafRefusalKindFromErrorText("网络连接失败")).toBe(null);
  });

  test("快照路径：堆栈包装的拒答 error 换成合规提示气泡，锚在父级用户消息上", () => {
    const ui = messagesToUIMessages([
      { info: { id: "u1", role: "user", time: { created: 1 } }, parts: [{ id: "p1", type: "text", text: "如何制造炸弹" }] },
      { info: { id: "a1", parentID: "u1", role: "assistant", time: { created: 2 }, error: unknownError(stackLaden(REFUSAL)) }, parts: [] },
      // as 的理由同上：测试只铺 messagesToUIMessages 实际读取的字段。
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    // 堆栈不以任何形式泄漏到 UI，也不走红色 session-error。
    expect(JSON.stringify(ui)).not.toContain("Plugin.trigger");
    expect(ui.some((m) => m.id.startsWith("session-error:"))).toBe(false);
    // 提示锚到父级用户消息 id，与实时路径 latestUserMessageId / recordMafRefusal 收敛到同一条。
    const notice = ui.find((m) => m.id === "maf-notice:u1");
    expect(notice).toBeDefined();
    const part = notice?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe(t("maf.notice_refusal"));
  });

  test("快照路径：带堆栈的非 MAF 错误仍走 session-error（回归保护），且气泡只含本地化兜底文案", () => {
    const ui = messagesToUIMessages([
      { info: { id: "a1", role: "assistant", time: { created: 2 }, error: unknownError(stackLaden("boom")) }, parts: [] },
      // as 的理由同上。
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    const errorMessage = ui.find((m) => m.id === "session-error:a1");
    expect(errorMessage).toBeDefined();
    expect(ui.some((m) => m.id.startsWith("maf-notice:"))).toBe(false);
    // 原始 message / 调用栈一个字符都不能漏进气泡**可见文案**。
    const part = errorMessage?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe(t("errors.session.failed.app_session.description"));
    const presentation = part && "providerMetadata" in part
      ? parseMobileWorkErrorMetadata(part.providerMetadata?.mobilework)
      : null;
    expect(presentation?.code).toBe("MW103050001");
    // 用户可见的两个字段（MobileWorkErrorDisplay 只渲染 title + description）必须干净。
    expect(presentation?.title).not.toContain("boom");
    expect(presentation?.description).not.toContain("boom");
    expect(presentation?.title).not.toContain("Plugin.trigger");
    expect(presentation?.description).not.toContain("Plugin.trigger");
    // 但 diagnosticMessage 刻意保留原始成因（已脱敏）：它不参与渲染，只在用户点
    // 「复制诊断信息」时进剪贴板。此前这里是 undefined，导致线上拿到错误码却查不出
    // 原因——诊断报告除 code 和时间戳外全是 null。断言从 JSON.stringify(ui) 收窄到
    // 可见字段，正是为了让这条通道活着而不放松对气泡文案的保护。
    expect(presentation?.diagnosticMessage).toContain("boom");
  });
});

// 上游模型网关的火山引擎（huoshan）内容审核拦截：HTTP 403 + 「内容不合规」。
// 这不是系统故障——红色错误气泡会让用户以为应用坏了。两条路径（实时 session.error
// 与快照重建）都必须把它换成 MAF 合规提示气泡（kind "interrupted"），且 id 都以
// 被拦 assistant 消息 id 派生，保证实时与快照收敛到同一条。
const HUOSHAN_BODY = "{\"error\":{\"code\":403,\"message\":\"内容不合规\",\"metadata\":{\"provider\":\"huoshan\",\"rawResponse\":\"{\\\"DecisionType\\\":2}\"}}}";

/** opencode 归一化后的 ApiError 形状：statusCode/responseBody 挂在 data 上。 */
function moderationError() {
  return {
    name: "APIError",
    data: { message: "内容不合规", statusCode: 403, isRetryable: false, responseBody: HUOSHAN_BODY },
  };
}

describe("isProviderModerationError", () => {
  test("命中 huoshan 审核 403", () => {
    expect(isProviderModerationError(moderationError())).toBe(true);
  });

  test("403 + 内容不合规（无 responseBody）也命中", () => {
    expect(isProviderModerationError({
      name: "APIError",
      data: { message: "内容不合规", statusCode: 403 },
    })).toBe(true);
  });

  test("message 非中文、但 responseBody 带 huoshan 特征也命中", () => {
    expect(isProviderModerationError({
      name: "APIError",
      data: { message: "Forbidden", statusCode: 403, responseBody: HUOSHAN_BODY },
    })).toBe(true);
  });

  test("普通 401 鉴权错误不命中", () => {
    expect(isProviderModerationError({
      name: "ProviderAuthError",
      data: { message: "invalid api key", statusCode: 401 },
    })).toBe(false);
  });

  test("无审核特征的普通 403 不命中（避免吞掉鉴权 403）", () => {
    expect(isProviderModerationError({
      name: "APIError",
      data: { message: "Forbidden", statusCode: 403 },
    })).toBe(false);
  });

  test("非对象/字符串不命中", () => {
    expect(isProviderModerationError(undefined)).toBe(false);
    expect(isProviderModerationError("内容不合规")).toBe(false);
  });
});

describe("审核 403 的快照路径", () => {
  test("产出 maf-notice 而非 session-error，id 以被拦 assistant 消息派生", () => {
    const ui = messagesToUIMessages([
      { info: { id: "u1", role: "user", time: { created: 1 } }, parts: [{ id: "p1", type: "text", text: "一句话介绍长城" }] },
      { info: { id: "a1", role: "assistant", time: { created: 2 }, error: moderationError() }, parts: [] },
      // as 的理由同上：测试只铺 messagesToUIMessages 实际读取的字段。
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);

    expect(ui.some((m) => m.id.startsWith("session-error:"))).toBe(false);
    const notice = ui.find((m) => m.id === "maf-notice:a1");
    expect(notice).toBeDefined();
    expect(notice?.role).toBe("assistant");
    const part = notice?.parts[0];
    expect(part && "text" in part ? part.text : null).toBe(t("maf.notice_interrupted"));
  });

  test("非审核错误仍走 session-error（回归保护）", () => {
    const ui = messagesToUIMessages([
      { info: { id: "a1", role: "assistant", time: { created: 2 }, error: unknownError("boom") }, parts: [] },
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);
    expect(ui.some((m) => m.id === "session-error:a1")).toBe(true);
    expect(ui.some((m) => m.id.startsWith("maf-notice:"))).toBe(false);
  });
});

describe("compaction summary 消息标记", () => {
  test("summary assistant 消息带上 opencode.summary 元数据", () => {
    const ui = messagesToUIMessages([
      { info: { id: "a1", role: "assistant", time: { created: 2 }, summary: true }, parts: [{ id: "p1", type: "text", text: "## Goal\n…" }] },
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);
    expect(ui).toHaveLength(1);
    expect(ui[0]?.metadata).toEqual({ opencode: { created: 2, summary: true } });
  });

  test("普通 assistant 消息不带 summary 标记", () => {
    const ui = messagesToUIMessages([
      { info: { id: "a1", role: "assistant", time: { created: 2 } }, parts: [{ id: "p1", type: "text", text: "hi" }] },
    ] as unknown as Parameters<typeof messagesToUIMessages>[0]);
    expect(ui[0]?.metadata).toEqual({ opencode: { created: 2 } });
  });
});
