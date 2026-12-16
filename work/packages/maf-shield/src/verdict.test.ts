import { expect, test, describe } from "bun:test";
import { degradedVerdict, maskWords, resolveDisposition, toVerdict } from "./verdict";
import { ContentType, DecisionType, type ModerateV2Response } from "./types";

function resp(partial: Partial<ModerateV2Response["Result"]>): ModerateV2Response {
  return {
    ResponseMetadata: { Error: { Code: "", Message: "" }, RequestId: "t" },
    Result: { MsgID: "m1", ...partial },
  };
}

describe("toVerdict", () => {
  test("PASS 放行、无原因", () => {
    const v = toVerdict(resp({ Decision: { DecisionType: DecisionType.PASS } }));
    expect(v.allowed).toBe(true);
    expect(v.reason).toBeUndefined();
    expect(v.decisionType).toBe(DecisionType.PASS);
  });

  test("BLOCK 不放行、原因 violation、抽取命中词与标签", () => {
    const v = toVerdict(
      resp({
        Decision: { DecisionType: DecisionType.BLOCK },
        RiskInfo: { Risks: [{ Category: "辱骂", Label: "insult", Matches: [{ Word: "废物" }, { Word: "废物" }] }] },
      }),
    );
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("violation");
    expect(v.hitWords).toEqual(["废物"]);
    expect(v.labels).toEqual(["insult", "辱骂"]);
  });

  test("REPLACE 抽取 Replacement 文本", () => {
    const v = toVerdict(
      resp({
        Decision: {
          DecisionType: DecisionType.REPLACE,
          DecisionDetail: { ReplaceDetail: { Replacement: { Role: "assistant", Content: "已替换", ContentType: ContentType.TEXT } } },
        },
      }),
    );
    expect(v.allowed).toBe(true);
    expect(v.replacement).toBe("已替换");
  });

  test("Degraded=true 标记降级", () => {
    const v = toVerdict(resp({ Decision: { DecisionType: DecisionType.PASS }, Degraded: true }));
    expect(v.degraded).toBe(true);
  });
});

describe("degradedVerdict", () => {
  test("fail-close 拦截", () => {
    const v = degradedVerdict("close");
    expect(v.allowed).toBe(false);
    expect(v.reason).toBe("degraded");
  });
  test("fail-open 放行", () => {
    const v = degradedVerdict("open");
    expect(v.allowed).toBe(true);
    expect(v.reason).toBe("degraded");
  });
});

describe("maskWords", () => {
  test("命中词替换为等长星号（Unicode 计长）", () => {
    expect(maskWords("你这个废物", ["废物"])).toBe("你这个**");
    expect(maskWords("aa废物bb废物", ["废物"])).toBe("aa**bb**");
  });
  test("空词与未命中不影响", () => {
    expect(maskWords("hello", ["", "xyz"])).toBe("hello");
  });
});

describe("resolveDisposition", () => {
  const block = toVerdict(
    resp({ Decision: { DecisionType: DecisionType.BLOCK }, RiskInfo: { Risks: [{ Category: "c", Label: "l", Matches: [{ Word: "废物" }] }] } }),
  );

  test("PASS 原文不变", () => {
    const pass = toVerdict(resp({ Decision: { DecisionType: DecisionType.PASS } }));
    expect(resolveDisposition("原文", pass, "block")).toEqual({ text: "原文", masked: false });
  });

  test("BLOCK + action=block 返回 null", () => {
    expect(resolveDisposition("你这个废物", block, "block").text).toBeNull();
  });

  test("BLOCK + action=mask 打码原文", () => {
    const d = resolveDisposition("你这个废物", block, "mask");
    expect(d.text).toBe("你这个**");
    expect(d.masked).toBe(true);
  });

  test("BLOCK + action=replace 无 Replacement 时回退 mask", () => {
    const d = resolveDisposition("你这个废物", block, "replace");
    expect(d.text).toBe("你这个**");
    expect(d.masked).toBe(true);
  });

  // 回归：降级判定没有命中词也没有 Replacement，mask/replace 的 maskWords 兜底会
  // 原样返回原文 —— fail-close 在输出面（默认 action=replace）曾因此整个失效。
  test("降级判定在任何 action 下都整段拦截（fail-close 不得被 mask/replace 绕过）", () => {
    const degraded = degradedVerdict("close");
    for (const action of ["block", "mask", "replace"] as const) {
      expect(resolveDisposition("模型原文", degraded, action).text).toBeNull();
    }
  });

  test("BLOCK 但无命中词时整段拦截（打不出码就不能放行）", () => {
    const bare = toVerdict(resp({ Decision: { DecisionType: DecisionType.BLOCK } }));
    expect(resolveDisposition("模型原文", bare, "mask").text).toBeNull();
    expect(resolveDisposition("模型原文", bare, "replace").text).toBeNull();
  });

  test("fail-open 的降级判定仍然放行（PASS 分支，不受上面拦截影响）", () => {
    expect(resolveDisposition("模型原文", degradedVerdict("open"), "replace").text).toBe("模型原文");
  });

  test("REPLACE 优先用 MAF Replacement", () => {
    const rep = toVerdict(
      resp({
        Decision: {
          DecisionType: DecisionType.REPLACE,
          DecisionDetail: { ReplaceDetail: { Replacement: { Role: "assistant", Content: "文明用语", ContentType: ContentType.TEXT } } },
        },
        RiskInfo: { Risks: [{ Category: "c", Label: "l", Matches: [{ Word: "废物" }] }] },
      }),
    );
    expect(resolveDisposition("你这个废物", rep, "replace").text).toBe("文明用语");
  });
});
