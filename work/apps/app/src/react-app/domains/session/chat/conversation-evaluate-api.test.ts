import { describe, expect, test } from "bun:test";

import {
  buildDislikeParams,
  buildLikeParam,
  UNSATISFIED_OTHER_CODE,
} from "./conversation-evaluate-api";

describe("conversation-evaluate-api builders", () => {
  test("buildLikeParam：type=1，无 unsatisfiedCodeList / remark", () => {
    const param = buildLikeParam("msg-001", 1760438400000);
    expect(param).toEqual({
      msgId: "msg-001",
      type: 1,
      operateTime: 1760438400000,
    });
  });

  test("buildDislikeParams：多选合成一条 unsatisfiedCodeList", () => {
    const params = buildDislikeParams({
      msgId: "msg-002",
      codes: ["wrong_result", "too_slow"],
      remark: "回答错误且响应太慢",
      operateTime: 1760438460000,
    });
    expect(params).toEqual([
      {
        msgId: "msg-002",
        type: 2,
        unsatisfiedCodeList: ["wrong_result", "too_slow"],
        operateTime: 1760438460000,
      },
    ]);
  });

  test("buildDislikeParams：含 other 时 remark 写在同一条上", () => {
    const params = buildDislikeParams({
      msgId: "msg-002",
      codes: ["wrong_result", UNSATISFIED_OTHER_CODE],
      remark: "答非所问",
      operateTime: 1760438460000,
    });
    expect(params).toEqual([
      {
        msgId: "msg-002",
        type: 2,
        unsatisfiedCodeList: ["wrong_result", "other"],
        operateTime: 1760438460000,
        remark: "答非所问",
      },
    ]);
  });

  test("buildDislikeParams：非 other 不带空 remark", () => {
    const params = buildDislikeParams({
      msgId: "msg-003",
      codes: ["too_slow"],
      remark: "   ",
      operateTime: 1,
    });
    expect(params).toEqual([
      {
        msgId: "msg-003",
        type: 2,
        unsatisfiedCodeList: ["too_slow"],
        operateTime: 1,
      },
    ]);
  });
});
