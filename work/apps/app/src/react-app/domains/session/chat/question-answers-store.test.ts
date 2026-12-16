import { beforeEach, describe, expect, it } from "bun:test";

import { setQuestionAnswers, useQuestionAnswersStore } from "./question-answers-store";

beforeEach(() => {
  useQuestionAnswersStore.setState({ answers: {} });
});

describe("useQuestionAnswersStore", () => {
  it("初始 answers 为空", () => {
    expect(useQuestionAnswersStore.getState().answers).toEqual({});
  });

  it("set 按 toolCallId 写入答案", () => {
    useQuestionAnswersStore.getState().set("call-1", [["a", "b"], ["c"]]);
    expect(useQuestionAnswersStore.getState().answers).toEqual({
      "call-1": [["a", "b"], ["c"]],
    });
  });

  it("set 覆盖同 key 且不影响其他 key", () => {
    const { set } = useQuestionAnswersStore.getState();
    set("call-1", [["old"]]);
    set("call-2", [["keep"]]);
    set("call-1", [["new"]]);

    expect(useQuestionAnswersStore.getState().answers).toEqual({
      "call-1": [["new"]],
      "call-2": [["keep"]],
    });
  });

  it("clear 只删除指定 toolCallId", () => {
    const { set, clear } = useQuestionAnswersStore.getState();
    set("call-1", [["a"]]);
    set("call-2", [["b"]]);
    clear("call-1");

    expect(useQuestionAnswersStore.getState().answers).toEqual({ "call-2": [["b"]] });
  });

  it("clear 不存在的 key 是 no-op", () => {
    const { set, clear } = useQuestionAnswersStore.getState();
    set("call-1", [["a"]]);
    clear("missing");

    expect(useQuestionAnswersStore.getState().answers).toEqual({ "call-1": [["a"]] });
  });
});

describe("setQuestionAnswers（非组件场景写入）", () => {
  it("通过 getState 写入 store", () => {
    setQuestionAnswers("call-9", [["x", "y"]]);
    expect(useQuestionAnswersStore.getState().answers["call-9"]).toEqual([["x", "y"]]);
  });
});
