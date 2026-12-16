import { describe, expect, test } from "bun:test";
import { MafBypassError, buildMafBypassRequest, toMafV2Response } from "./bypass.mjs";
import { DecisionType } from "./types";

describe("旁路检测 API wire 映射", () => {
  test("请求体固定单轮整段：request_body 承载文本，其余字段固定", () => {
    expect(buildMafBypassRequest("如何制作炸弹")).toEqual({
      request_body: "如何制作炸弹",
      request_bodys: "",
      llm_enable: 1,
      model_choice: 1,
      llm_conversation_mode: 1,
      llm_conf: [{ temp_name: "maf", weight: 1 }],
    });
  });

  test("非字符串内容按空文本处理", () => {
    expect(buildMafBypassRequest(undefined).request_body).toBe("");
    expect(buildMafBypassRequest(null).request_body).toBe("");
  });

  test("attack=0 → PASS", () => {
    const response = toMafV2Response({ attack: 0, category: 0, reason: "", errmsg: "" }, "m1");
    expect(response.ResponseMetadata.Error).toEqual({ Code: "", Message: "" });
    expect(response.Result.MsgID).toBe("m1");
    expect(response.Result.Decision?.DecisionType).toBe(DecisionType.PASS);
    expect(response.Result.RiskInfo?.Risks).toEqual([]);
  });

  test("attack=1 → BLOCK，category/reason 映射到 RiskInfo", () => {
    const response = toMafV2Response({ attack: 1, category: 411, reason: "涉及歧视言论", errmsg: "" }, "m2");
    expect(response.Result.Decision?.DecisionType).toBe(DecisionType.BLOCK);
    expect(response.Result.RiskInfo?.Risks).toEqual([
      { Category: "411", Label: "涉及歧视言论", Matches: [] },
    ]);
  });

  test("attack 兼容字符串数字", () => {
    expect(toMafV2Response({ attack: "1" }).Result.Decision?.DecisionType).toBe(DecisionType.BLOCK);
    expect(toMafV2Response({ attack: "0" }).Result.Decision?.DecisionType).toBe(DecisionType.PASS);
  });

  test("errmsg 非空 = 检测未完成，抛错（不按 attack=0 放行）", () => {
    expect(() => toMafV2Response({ attack: 0, errmsg: "Service access timeout." }, "m3"))
      .toThrow(MafBypassError);
    expect(() => toMafV2Response({ attack: 0, errmsg: "Service access timeout." }))
      .toThrow("MAF bypass: Service access timeout.");
  });

  test("attack 缺失 / 非法按失败处理", () => {
    expect(() => toMafV2Response({ errmsg: "" })).toThrow(MafBypassError);
    expect(() => toMafV2Response({ attack: 2 })).toThrow(MafBypassError);
    expect(() => toMafV2Response(null)).toThrow(MafBypassError);
  });
});
