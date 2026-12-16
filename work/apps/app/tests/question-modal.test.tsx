import { describe, expect, test } from "bun:test";
import type { QuestionInfo } from "@opencode-ai/sdk/v2/client";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { t } from "../src/i18n";
import {
  QuestionPanel,
  buildQuestionAnswer,
  derivePanelVisibility,
  questionReducer,
  singleOptionSend,
} from "../src/react-app/domains/session/modals/question-modal";
import ca from "../src/i18n/locales/ca";
import en from "../src/i18n/locales/en";
import es from "../src/i18n/locales/es";
import fr from "../src/i18n/locales/fr";
import ja from "../src/i18n/locales/ja";
import ptBR from "../src/i18n/locales/pt-BR";
import ru from "../src/i18n/locales/ru";
import th from "../src/i18n/locales/th";
import vi from "../src/i18n/locales/vi";
import zh from "../src/i18n/locales/zh";

function renderQuestion(question: QuestionInfo) {
  return renderToStaticMarkup(
    React.createElement(QuestionPanel, {
      questions: [question],
      busy: false,
      onReply: () => {},
    }),
  );
}

const emptyState = {
  currentIndex: 0,
  answers: [] as string[][],
  customInputs: [] as string[],
  currentSelection: [] as string[],
  customInput: "",
  hoveredOptionIndex: null,
};

describe("QuestionPanel", () => {
  test("shows custom answer input when custom is omitted", () => {
    const html = renderQuestion({
      header: "Choice",
      question: "Pick one",
      options: [{ label: "Yes", description: "Proceed" }],
    });

    expect(html).toContain("<input");
    expect(html).toContain(t("question_modal.custom_answer_placeholder"));
    // 单题·单选：点选项直接发送，跳过/发送按钮均不显示（自定义内容经输入框 Enter 提交）。
    expect(html).not.toContain(t("question_modal.skip"));
    expect(html).not.toContain(t("question_modal.send"));
  });

  test("hides custom answer input when custom is false", () => {
    const html = renderQuestion({
      header: "Choice",
      question: "Pick one",
      options: [{ label: "Yes", description: "Proceed" }],
      custom: false,
    });

    expect(html).not.toContain("<input");
    expect(html).not.toContain(t("question_modal.custom_answer_placeholder"));
    // 单题·单选·无自定义输入：点选项即自动提交，跳过/发送一并隐藏（见 derivePanelVisibility 矩阵）。
    expect(html).not.toContain(t("question_modal.skip"));
    expect(html).not.toContain(t("question_modal.send"));
  });

  test("send starts disabled until the user chooses an option or types a custom answer", () => {
    // 多题·多选·未完成（非末题）：发送按钮显示但禁用，直到选择或输入。
    const html = renderToStaticMarkup(
      React.createElement(QuestionPanel, {
        questions: [
          {
            header: "Choice",
            question: "Pick some",
            multiple: true,
            options: [{ label: "Yes", description: "Proceed" }],
          },
          {
            header: "Choice",
            question: "Pick another",
            multiple: true,
            options: [{ label: "No", description: "Abort" }],
          },
        ],
        busy: false,
        onReply: () => {},
      }),
    );

    expect(html).toMatch(
      new RegExp(`disabled[^>]*>${t("question_modal.send")}</button>`),
    );
    // MasterGo 326:20768：多选选项前缀为复选框，不渲染数字方块。
    expect(html).not.toContain(">1</span>");
  });

  test("options with description mount a tooltip trigger; empty description renders a plain button", () => {
    const html = renderQuestion({
      header: "Choice",
      question: "Pick one",
      options: [
        { label: "Yes", description: "Proceed with the plan" },
        { label: "No", description: "" },
      ],
      custom: false,
    });

    // 有 description 的选项经 ui/tooltip 触发器渲染（data-slot 注入）；空 description 不包 tooltip。
    const triggerCount = html.split('data-slot="tooltip-trigger"').length - 1;
    expect(triggerCount).toBe(1);
    expect(html).toContain("Yes");
  });

  test("long question title keeps full text for CSS truncation (no JS truncation)", () => {
    const longQuestion = "现在我要把之前的周报框架填成真实数据。".repeat(10);
    const html = renderQuestion({
      header: "Choice",
      question: longQuestion,
      options: [{ label: "Yes", description: "Proceed" }],
    });

    // 全文保留在 DOM 里，由 CSS truncate 单行截断 + 展开/收起交互。
    expect(html).toContain(longQuestion);
    expect(html).toContain("truncate");
  });

  test("single single-choice question without custom input hides footer buttons and pager", () => {
    const html = renderQuestion({
      header: "Choice",
      question: "Pick one",
      options: [{ label: "Yes", description: "Proceed" }],
      custom: false,
    });

    expect(html).not.toContain(t("question_modal.send"));
    expect(html).not.toContain(t("question_modal.skip"));
    expect(html).not.toContain(t("question_modal.prev"));
    expect(html).not.toContain(t("question_modal.next"));
  });

  test("expand/collapse labels exist in every locale dictionary", () => {
    const dictionaries = [
      ["zh", zh],
      ["en", en],
      ["ja", ja],
      ["ca", ca],
      ["vi", vi],
      ["fr", fr],
      ["th", th],
      ["es", es],
      ["ru", ru],
      ["pt-BR", ptBR],
    ] as const;
    for (const [name, dictionary] of dictionaries) {
      expect("question_modal.expand" in dictionary).toBe(true);
      expect("question_modal.collapse" in dictionary).toBe(true);
    }
    expect(t("question_modal.expand")).toBe("展开");
    expect(t("question_modal.collapse")).toBe("收起");
  });
});

describe("questionReducer", () => {
  test("single select on a later question advances without replying", () => {
    const started = questionReducer(emptyState, { type: "reset", questionCount: 2 });
    const result = singleOptionSend(started.answers, started.currentIndex, false, "Yes");

    expect(result).toEqual({ type: "advance", answer: ["Yes"] });
  });

  test("single select on the last question replies with that option", () => {
    const started = questionReducer(emptyState, { type: "reset", questionCount: 2 });
    const advanced = questionReducer(started, {
      type: "goNext",
      currentAnswer: ["Yes"],
      currentCustomInput: "",
    });
    const result = singleOptionSend(advanced.answers, advanced.currentIndex, true, "No");

    expect(result).toEqual({ type: "reply", answers: [["Yes"], ["No"]] });
  });

  test("toggleMultipleOption keeps custom input so selection and input can combine", () => {
    const started = { ...emptyState, customInput: "备注" };
    const toggled = questionReducer(started, { type: "toggleMultipleOption", option: "A" });

    expect(toggled.currentSelection).toEqual(["A"]);
    expect(toggled.customInput).toBe("备注");
  });
});

describe("derivePanelVisibility", () => {
  const base = { hasSelection: false, hasCustomInput: false };

  test("single question: pager and skip always hidden, single choice sends on select", () => {
    // 单题·单选·无输入：底部全隐藏，点选项直接发送。
    expect(
      derivePanelVisibility({ questionCount: 1, isLastQuestion: true, multiple: false, ...base }),
    ).toEqual({
      showPager: false,
      showSkip: false,
      showSend: false,
      autoAdvanceOnSelect: true,
      optionsDisabled: false,
    });
    // 单题·单选·有输入：输入内容后显示发送按钮（点选项仍直接发送），选项禁用（答案互斥）。
    expect(
      derivePanelVisibility({
        questionCount: 1,
        isLastQuestion: true,
        multiple: false,
        hasSelection: false,
        hasCustomInput: true,
      }),
    ).toEqual({
      showPager: false,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: true,
      optionsDisabled: true,
    });
    // 单题·多选：隐藏跳过，发送保留。
    expect(
      derivePanelVisibility({ questionCount: 1, isLastQuestion: true, multiple: true, ...base }),
    ).toEqual({
      showPager: false,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: false,
      optionsDisabled: false,
    });
  });

  test("multiple questions single choice: skip by default, input swaps to send, last question shows send only", () => {
    // 非末题·未输入：显示跳过，点选项自动跳下一题。
    expect(
      derivePanelVisibility({ questionCount: 4, isLastQuestion: false, multiple: false, ...base }),
    ).toEqual({
      showPager: true,
      showSkip: true,
      showSend: false,
      autoAdvanceOnSelect: true,
      optionsDisabled: false,
    });
    // 非末题·有输入：隐藏跳过、显示发送，选项禁用。
    expect(
      derivePanelVisibility({
        questionCount: 4,
        isLastQuestion: false,
        multiple: false,
        hasSelection: false,
        hasCustomInput: true,
      }),
    ).toEqual({
      showPager: true,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: true,
      optionsDisabled: true,
    });
    // 末题：不显示跳过，只显示发送（点选项直接提交）。
    expect(
      derivePanelVisibility({ questionCount: 4, isLastQuestion: true, multiple: false, ...base }),
    ).toEqual({
      showPager: true,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: true,
      optionsDisabled: false,
    });
  });

  test("multiple questions multiple choice: options stay enabled while typing", () => {
    // 非末题·未完成：跳过显示、发送隐藏。
    expect(
      derivePanelVisibility({ questionCount: 4, isLastQuestion: false, multiple: true, ...base }),
    ).toEqual({
      showPager: true,
      showSkip: true,
      showSend: false,
      autoAdvanceOnSelect: false,
      optionsDisabled: false,
    });
    // 非末题·选择选项后：跳过隐藏、发送显示。
    expect(
      derivePanelVisibility({
        questionCount: 4,
        isLastQuestion: false,
        multiple: true,
        hasSelection: true,
        hasCustomInput: false,
      }),
    ).toEqual({
      showPager: true,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: false,
      optionsDisabled: false,
    });
    // 非末题·自定义输入后：跳过隐藏、发送显示，选项不禁用（选择与输入可并存）。
    expect(
      derivePanelVisibility({
        questionCount: 4,
        isLastQuestion: false,
        multiple: true,
        hasSelection: false,
        hasCustomInput: true,
      }),
    ).toEqual({
      showPager: true,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: false,
      optionsDisabled: false,
    });
    // 末题：一律隐藏跳过、显示发送（发送在选择或输入后可用）。
    expect(
      derivePanelVisibility({ questionCount: 4, isLastQuestion: true, multiple: true, ...base }),
    ).toEqual({
      showPager: true,
      showSkip: false,
      showSend: true,
      autoAdvanceOnSelect: false,
      optionsDisabled: false,
    });
  });
});

describe("buildQuestionAnswer", () => {
  test("multiple choice combines selection and custom input", () => {
    expect(
      buildQuestionAnswer({ selection: ["A", "B"], customInput: " 备注 ", customEnabled: true }),
    ).toEqual(["A", "B", "备注"]);
  });

  test("keeps each part when only one exists", () => {
    expect(
      buildQuestionAnswer({ selection: ["A"], customInput: "", customEnabled: true }),
    ).toEqual(["A"]);
    expect(
      buildQuestionAnswer({ selection: [], customInput: "文本", customEnabled: true }),
    ).toEqual(["文本"]);
  });

  test("single choice relies on options being disabled while typing", () => {
    // 单选输入后选项禁用，selection 恒为空，答案即输入内容。
    expect(
      buildQuestionAnswer({ selection: [], customInput: "文本", customEnabled: true }),
    ).toEqual(["文本"]);
  });

  test("custom disabled excludes input even if present", () => {
    expect(
      buildQuestionAnswer({ selection: ["A"], customInput: "文本", customEnabled: false }),
    ).toEqual(["A"]);
  });
});

test("自动化创建单题也可跳过，保留自由输入", () => {
  const html = renderQuestion({ header: "自动化任务", question: "请选择频率", options: [{ label: "每日", description: "每天执行" }, { label: "每周", description: "每周执行" }] });
  expect(html).toContain(t("question_modal.skip"));
  expect(html).toContain("<input");
  expect(derivePanelVisibility({ questionCount: 1, isLastQuestion: true, multiple: false, hasSelection: false, hasCustomInput: false, allowSkip: true }).showSkip).toBe(true);
});
