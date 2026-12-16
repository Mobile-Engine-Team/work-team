/** @jsxImportSource react */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { QuestionInfo } from "@opencode-ai/sdk/v2/client";
import { Check, ChevronLeft, ChevronRight, Pencil, X } from "lucide-react";

import { AUTOMATION_QUESTION_HEADER } from "@openwork/types/automation-creation";

import { cn } from "@/lib/utils";
import { t } from "@/i18n";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { formatQuestionForDisplay } from "@/react-app/domains/session/chat/agent-reference-display";

export type QuestionPanelProps = {
  questions: QuestionInfo[];
  busy: boolean;
  onReply: (answers: string[][]) => void;
};

export type PanelVisibilityInput = {
  questionCount: number;
  isLastQuestion: boolean;
  multiple: boolean;
  hasSelection: boolean;
  hasCustomInput: boolean;
  allowSkip?: boolean;
};

export type PanelVisibility = {
  /** 标题右侧进度指示器（< 1/N >）。 */
  showPager: boolean;
  showSkip: boolean;
  showSend: boolean;
  /** 点单选选项后自动前进（末题 = 自动提交）。 */
  autoAdvanceOnSelect: boolean;
  /** 输入内容后是否禁用选项：仅单选禁用（单选答案与输入互斥）；多选选择与输入可并存。 */
  optionsDisabled: boolean;
};

// 问题面板显隐规则的唯一事实源（组件渲染与单测共用）：
//   自动化创建允许显式跳过单题或末题；其余场景遵循下列规则。
//   单题：进度指示器与跳过恒隐藏；单选点选项直接发送（不显示发送按钮），输入内容后显示发送按钮；
//         多选保留发送按钮（选择或输入后可用）。
//   多题：单选点选项自动跳下一题（末题直接提交整份答卷），跳过默认显示，输入内容后隐藏跳过并
//         显示发送；多选跳过在完成作答（选择或输入）后隐藏；最后一题一律隐藏跳过、显示发送
//         （发送在选择或输入后可用）。
//   选项禁用：仅单选在输入内容后禁用（答案互斥）；多选输入后仍可继续选择，提交时合并两者。
export function derivePanelVisibility(input: PanelVisibilityInput): PanelVisibility {
  const singleQuestion = input.questionCount === 1;
  const canSend = input.hasSelection || input.hasCustomInput;

  return {
    showPager: !singleQuestion,
    showSkip: input.allowSkip === true || (
      !singleQuestion &&
      !input.isLastQuestion &&
      (input.multiple ? !canSend : !input.hasCustomInput)),
    showSend: input.multiple
      ? singleQuestion || input.isLastQuestion || canSend
      : singleQuestion
        ? input.hasCustomInput
        : input.isLastQuestion || input.hasCustomInput,
    autoAdvanceOnSelect: !input.multiple,
    optionsDisabled: !input.multiple && input.hasCustomInput,
  };
}

// 构造单题提交答案：选项选择在前，自定义输入在后。多选场景两者可并存合并；
// 单选场景输入后选项已禁用（selection 恒为空），因此天然互斥。
export function buildQuestionAnswer(input: {
  selection: readonly string[];
  customInput: string;
  customEnabled: boolean;
}): string[] {
  const answer = [...input.selection];
  if (input.customEnabled && input.customInput.trim().length > 0) {
    answer.push(input.customInput.trim());
  }
  return answer;
}

type QuestionState = {
  currentIndex: number;
  answers: string[][];
  customInputs: string[];
  currentSelection: string[];
  customInput: string;
  hoveredOptionIndex: number | null;
};

type QuestionAction =
  | { type: "reset"; questionCount: number }
  | { type: "goPrev" }
  | { type: "goNext"; currentAnswer: string[]; currentCustomInput: string }
  | { type: "skip" }
  | { type: "toggleMultipleOption"; option: string }
  | { type: "setCustomInput"; value: string }
  | { type: "setHoveredOption"; index: number | null }
  | { type: "submitWithAnswers"; answers: string[][] };

const initialQuestionState: QuestionState = {
  currentIndex: 0,
  answers: [],
  customInputs: [],
  currentSelection: [],
  customInput: "",
  hoveredOptionIndex: null,
};

export function questionReducer(state: QuestionState, action: QuestionAction): QuestionState {
  switch (action.type) {
    case "reset":
      return {
        ...initialQuestionState,
        answers: new Array(action.questionCount).fill([]),
        customInputs: new Array(action.questionCount).fill(""),
      };
    case "goPrev": {
      if (state.currentIndex === 0) return state;
      const prevIndex = state.currentIndex - 1;
      return {
        ...state,
        currentIndex: prevIndex,
        currentSelection: [...state.answers[prevIndex]],
        customInput: state.customInputs[prevIndex] ?? "",
        hoveredOptionIndex: null,
      };
    }
    case "goNext":
    case "skip": {
      const isSkip = action.type === "skip";
      const newAnswers = [...state.answers];
      const newCustomInputs = [...state.customInputs];
      newCustomInputs[state.currentIndex] = isSkip ? "" : action.currentCustomInput;
      newAnswers[state.currentIndex] = isSkip ? [] : action.currentAnswer;
      const nextIndex = state.currentIndex + 1;
      const total = state.answers.length;
      return {
        ...state,
        answers: newAnswers,
        customInputs: newCustomInputs,
        currentIndex: nextIndex,
        currentSelection: nextIndex < total ? [...state.answers[nextIndex]] : [],
        customInput: nextIndex < total ? (state.customInputs[nextIndex] ?? "") : "",
        hoveredOptionIndex: null,
      };
    }
    case "toggleMultipleOption": {
      const selected = state.currentSelection.includes(action.option)
        ? state.currentSelection.filter((option) => option !== action.option)
        : [...state.currentSelection, action.option];
      return { ...state, currentSelection: selected };
    }
    case "setCustomInput":
      return { ...state, customInput: action.value };
    case "setHoveredOption":
      return { ...state, hoveredOptionIndex: action.index };
    case "submitWithAnswers":
      return { ...state, answers: action.answers };
  }
}

/**
 * 单选点选项后的去向，与原「发送」按钮一致：
 * 不是最后一题就记下答案并进入下一题；最后一题才把整组答案交出去。
 */
export function singleOptionSend(
  answers: string[][],
  currentIndex: number,
  isLastQuestion: boolean,
  option: string,
): { type: "reply"; answers: string[][] } | { type: "advance"; answer: string[] } {
  if (isLastQuestion) {
    const next = answers.map((row, index) => (index === currentIndex ? [option] : row));
    return { type: "reply", answers: next };
  }
  return { type: "advance", answer: [option] };
}

export function QuestionPanel(props: QuestionPanelProps) {
  const [state, dispatch] = useReducer(questionReducer, initialQuestionState);
  // 展示副本：把引擎拼进文案的 agent id（build/plan/mobilework）替换成产品模式名；
  // 选项 label 是答案值，保持原样（见 agent-reference-display.ts）。
  const questions = useMemo(() => props.questions.map(formatQuestionForDisplay), [props.questions]);

  useEffect(() => {
    dispatch({ type: "reset", questionCount: questions.length });
  }, [questions]);

  const currentQuestion = questions[state.currentIndex];
  const options = currentQuestion?.options ?? [];
  const total = questions.length;
  const isLastQuestion = state.currentIndex === total - 1;
  const isFirstQuestion = state.currentIndex === 0;
  const customAnswerEnabled = currentQuestion?.custom !== false;
  const hasCustomInput = state.customInput.trim().length > 0;
  const hasSelection = state.currentSelection.length > 0;
  const canSend = hasCustomInput || hasSelection;
  const multipleChoice = currentQuestion?.multiple === true;
  const visibility = derivePanelVisibility({
    allowSkip: currentQuestion?.header === AUTOMATION_QUESTION_HEADER,
    questionCount: total,
    isLastQuestion,
    multiple: multipleChoice,
    hasSelection,
    hasCustomInput,
  });
  const optionsDisabled = visibility.optionsDisabled;

  const commitAnswers = (answers: string[][]) => {
    dispatch({ type: "submitWithAnswers", answers });
    props.onReply(answers);
  };

  const buildCurrentAnswer = (): string[] =>
    buildQuestionAnswer({
      selection: state.currentSelection,
      customInput: state.customInput,
      customEnabled: customAnswerEnabled,
    });

  const handleAdvance = () => {
    if (props.busy) return;
    const answer = buildCurrentAnswer();
    if (isLastQuestion) {
      const newAnswers = [...state.answers];
      newAnswers[state.currentIndex] = answer;
      commitAnswers(newAnswers);
    } else {
      dispatch({
        type: "goNext",
        currentAnswer: answer,
        currentCustomInput: state.customInput,
      });
    }
  };

  const handleSkip = () => {
    if (props.busy) return;
    if (isLastQuestion) {
      const newAnswers = [...state.answers];
      newAnswers[state.currentIndex] = [];
      commitAnswers(newAnswers);
    } else {
      dispatch({ type: "skip" });
    }
  };

  const handleSend = () => {
    if (props.busy || !canSend) return;
    // 与翻页箭头共用同一提交语义：多选场景选择与输入并存时合并提交（buildQuestionAnswer）。
    handleAdvance();
  };

  const handleClose = () => {
    if (props.busy) return;
    commitAnswers(currentQuestion?.header === AUTOMATION_QUESTION_HEADER ? [[t("automation.chat.cancel_creation")]] : state.answers);
  };

  const handleOptionClick = (option: string) => {
    if (props.busy || optionsDisabled) return;
    if (currentQuestion.multiple) {
      dispatch({ type: "toggleMultipleOption", option });
      return;
    }
    const result = singleOptionSend(state.answers, state.currentIndex, isLastQuestion, option);
    if (result.type === "reply") {
      commitAnswers(result.answers);
      return;
    }
    dispatch({
      type: "goNext",
      currentAnswer: result.answer,
      currentCustomInput: "",
    });
  };

  const handleNextArrow = () => {
    if (props.busy || isLastQuestion) return;
    handleAdvance();
  };

  const handlePrevArrow = () => {
    if (props.busy || isFirstQuestion) return;
    dispatch({ type: "goPrev" });
  };

  // 问题标题过长交互（MasterGo 627:24259）：收起时单行截断 +「展开」，展开后完整换行 +「收起」。
  const titleRef = useRef<HTMLSpanElement>(null);
  const [titleExpanded, setTitleExpanded] = useState(false);
  const [titleOverflowing, setTitleOverflowing] = useState(false);

  // 切换问题后回到收起态。
  useEffect(() => {
    setTitleExpanded(false);
  }, [state.currentIndex, questions]);

  // 收起态是单行 truncate（横向溢出），scrollWidth 反映完整文本宽度；展开后无需测量。
  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el || titleExpanded) return;
    const measure = () => {
      setTitleOverflowing(el.scrollWidth > el.clientWidth + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [titleExpanded, currentQuestion?.question]);

  if (!currentQuestion) return null;

  const pagerButtonClass = cn(
    "flex size-8 items-center justify-center rounded-[3px] text-[var(--mw-gray-4)] transition-colors",
    "hover:text-[var(--mw-gray-1)]",
    "disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:text-[var(--mw-gray-4)]",
  );
  const footerButtonClass =
    "h-[30px] min-w-[60px] rounded-[4px] px-2 text-[12px] font-normal leading-5 transition-colors disabled:cursor-not-allowed";

  return (
    <div
      className={cn(
        // MasterGo 326:20495/20176/20370 深色：面板 #2F3034（composer-shell）、标题栏 #3A3B3F（composer-inner）、
        // 行填充/描边 #444548（divider）、发送填充 #2C4056（workspace-tab-active-bg）、浅灰强调 #CAD0D6≈gray-2。
        "w-full overflow-hidden rounded-[15px] bg-[var(--mw-surface)] text-[var(--mw-gray-2)] border border-[var(--mw-question-panel-border)] dark:bg-[var(--mw-composer-shell)] dark:border-[var(--mw-question-panel-border)]",
        "shadow-[0px_12px_20px_0px_rgba(159,179,216,0.4)] dark:shadow-[0px_12px_20px_0px_rgba(0,0,0,0.4)] dark:border-[var(--mw-question-panel-border)]",
      )}
    >
      {/* MasterGo 1541:34290：标题栏顶圆角 15；MasterGo 627:24259：标题过长时收起单行截断、可展开查看全文 */}
      <div
        className={cn(
          "flex shrink-0 justify-between gap-3 bg-[var(--mw-panel-header-bg)] px-5 dark:bg-[var(--mw-composer-inner)]",
          titleExpanded ? "items-start py-4" : "h-14 items-center",
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-1">
          <span
            ref={titleRef}
            className={cn(
              "min-w-0 text-left text-[16px] font-normal leading-6 text-[var(--mw-gray-1)]",
              titleExpanded ? "whitespace-pre-wrap break-words" : "truncate",
            )}
          >
            {currentQuestion.question}
            {titleExpanded ? (
              <button
                type="button"
                onClick={() => setTitleExpanded(false)}
                className="ml-1 inline text-[12px] leading-6 text-[var(--mw-brand-500)] transition-opacity hover:opacity-80"
              >
                {t("question_modal.collapse")}
              </button>
            ) : null}
          </span>
          {!titleExpanded && titleOverflowing ? (
            <button
              type="button"
              onClick={() => setTitleExpanded(true)}
              className="shrink-0 text-[12px] leading-6 text-[var(--mw-brand-500)] transition-opacity hover:opacity-80"
            >
              {t("question_modal.expand")}
            </button>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {visibility.showPager ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrevArrow}
                disabled={isFirstQuestion || props.busy}
                aria-label={t("question_modal.prev")}
                className={pagerButtonClass}
              >
                <ChevronLeft size={16} />
              </button>
              <span className="min-w-[22px] text-center text-[14px] leading-[22px] text-[var(--mw-gray-1)]">
                {state.currentIndex + 1}
                <span className="text-[var(--mw-gray-4)]">/{total}</span>
              </span>
              <button
                type="button"
                onClick={handleNextArrow}
                disabled={isLastQuestion || props.busy}
                aria-label={t("question_modal.next")}
                className={pagerButtonClass}
              >
                <ChevronRight size={16} />
              </button>
            </div>
          ) : null}
          <button
            type="button"
            onClick={handleClose}
            disabled={props.busy}
            aria-label={t("question_modal.close")}
            className="flex size-4 items-center justify-center text-[var(--mw-gray-4)] dark:text-[var(--mw-gray-2)] transition-colors hover:text-[var(--mw-gray-1)] disabled:cursor-not-allowed disabled:opacity-30"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* MasterGo 1541:34244：选项区 146 高；选中行 Gray9 38 高覆盖在 24 高内容上 */}
      <div className="flex flex-col p-3">
        <div className="flex max-h-[146px] flex-col gap-2">
          <div className="flex min-h-0 flex-col gap-3 overflow-x-clip overflow-y-auto [scrollbar-width:thin] [scrollbar-color:var(--mw-gray-6)_transparent] [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-[10px] [&::-webkit-scrollbar-thumb]:border-0 [&::-webkit-scrollbar-thumb]:bg-[var(--mw-gray-6)] [&::-webkit-scrollbar-track]:bg-transparent">
            {/* 选项悬停 Tooltip 展示 description（复用 ui/tooltip 的 MasterGo hover提示规范）。 */}
            <TooltipProvider delay={300}>
              {options.map((opt, idx) => {
                const isSelected = state.currentSelection.includes(opt.label);
                const isHovered = state.hoveredOptionIndex === idx;
                const isActive = isSelected || isHovered;
                const optionButton = (
                  <button
                    key={`${opt.label}:${idx}`}
                    type="button"
                    disabled={props.busy || optionsDisabled}
                    onMouseEnter={() => dispatch({ type: "setHoveredOption", index: idx })}
                    onMouseLeave={() => dispatch({ type: "setHoveredOption", index: null })}
                    onClick={() => handleOptionClick(opt.label)}
                    className={cn(
                      "relative flex w-full items-center gap-3 rounded-[3px] px-2 py-1 text-left transition-colors duration-150",
                      // MasterGo 326:19714：选项行下方 1px 分隔线（矩形 12996/12997/12998），深色 #444548（divider）。
                      "border-b border-[var(--mw-gray-8)] dark:border-[var(--mw-divider)]",
                      "disabled:cursor-not-allowed disabled:opacity-50",
                      isActive ? "bg-[var(--mw-gray-9)] dark:bg-[var(--mw-divider)]" : "bg-transparent",
                    )}
                  >
                    {/* MasterGo 326:20768：多选前缀为复选框（选中 = 品牌蓝底白勾）；单选保持数字方块。 */}
                    {multipleChoice ? (
                      <span
                        className={cn(
                          "relative z-[1] flex size-5 shrink-0 items-center justify-center rounded-[4px] border transition-colors duration-150",
                          isSelected
                            ? "border-[var(--mw-brand-500)] bg-[var(--mw-brand-500)]"
                            : "border-[var(--mw-gray-5)] bg-[var(--mw-surface)] dark:border-[var(--mw-gray-2)] dark:bg-transparent",
                        )}
                      >
                        {isSelected ? (
                          <Check size={14} strokeWidth={3} className="text-white" />
                        ) : null}
                      </span>
                    ) : (
                      <span className="relative z-[1] flex size-5 shrink-0 items-center justify-center rounded-[2.4px] border border-[var(--mw-gray-5)] dark:border-[var(--mw-gray-2)] text-[12px] font-normal leading-5 text-[var(--mw-gray-2)]">
                        {idx + 1}
                      </span>
                    )}
                    <span className="relative z-[1] min-w-0 flex-1 text-[14px] font-normal leading-6 text-[var(--mw-gray-1)]">
                      {opt.label}
                    </span>
                    <ChevronRight
                      size={16}
                      className={cn(
                        "relative z-[1] shrink-0 text-[var(--mw-gray-4)] dark:text-[var(--mw-gray-2)] transition-opacity duration-150 self-center",
                        isActive ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </button>
                );
                const description = opt.description.trim();
                return description ? (
                  <Tooltip key={`${opt.label}:${idx}`}>
                    <TooltipTrigger render={optionButton} />
                    {/* 左对齐行首展开，避免长行居中导致 tooltip 偏离选项文字；溢出由 Base UI 碰撞回避兜底。 */}
                    <TooltipContent align="start">{description}</TooltipContent>
                  </Tooltip>
                ) : (
                  optionButton
                );
              })}
            </TooltipProvider>
          </div>

          {customAnswerEnabled ? (
            <div
              className={cn(
                "flex h-[32px] shrink-0 items-center gap-3 border-b px-2 transition-colors duration-150",
                "border-[var(--mw-gray-8)] dark:border-[var(--mw-divider)]",
                // MasterGo 326:20176：输入有内容时整行填充并去底边框——浅色 #F5F7FA（gray-9），深色 #444548（divider）。
                hasCustomInput &&
                "rounded-[3px] bg-[var(--mw-gray-9)] dark:bg-[var(--mw-divider)] dark:border-transparent",
              )}
            >
              <span className="flex size-5 shrink-0 items-center justify-center">
                <Pencil
                  size={16}
                  strokeWidth={1.5}
                  className="text-[var(--mw-gray-4)] dark:text-[var(--mw-gray-3)]"
                />
              </span>
              <input
                type="text"
                value={state.customInput}
                onChange={(event) =>
                  dispatch({ type: "setCustomInput", value: event.currentTarget.value })
                }
                className={cn(
                  "h-6 min-w-0 flex-1 bg-transparent text-[14px] font-normal leading-6 text-[var(--mw-gray-1)]",
                  "border-none placeholder:text-[var(--mw-gray-4)] dark:placeholder:text-[var(--mw-gray-3)]",
                  "focus:outline-none focus:ring-0",
                  "disabled:cursor-not-allowed disabled:opacity-50",
                )}
                placeholder={t("question_modal.custom_answer_placeholder")}
                disabled={props.busy}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    event.stopPropagation();
                    if (canSend) handleSend();
                  }
                }}
              />
            </div>
          ) : null}
        </div>

        {/* 底部按钮显隐由 visibility 驱动；保持挂载用宽度+透明度过渡，显隐切换平滑无占位。 */}
        {visibility.showSkip || visibility.showSend ? (
          <div className="mt-[17px] flex items-center justify-end gap-2">
            <span
              aria-hidden={!visibility.showSkip}
              className={cn(
                "inline-flex overflow-hidden transition-[max-width,opacity] duration-200 ease-out",
                visibility.showSkip ? "max-w-[160px] opacity-100" : "max-w-0 opacity-0",
              )}
            >
              <button
                type="button"
                onClick={handleSkip}
                disabled={props.busy}
                tabIndex={visibility.showSkip ? undefined : -1}
                className={cn(
                  footerButtonClass,
                  "border border-[var(--mw-gray-6)] bg-[var(--mw-surface)] text-[var(--mw-gray-2)]",
                  "hover:bg-[var(--mw-gray-9)] hover:text-[var(--mw-gray-1)]",
                  "dark:border-[var(--mw-divider)] dark:bg-[var(--mw-composer-inner)] dark:text-[var(--mw-gray-1)] dark:hover:bg-[var(--mw-gray-6)]",
                )}
              >
                {t("question_modal.skip")}
              </button>
            </span>
            <span
              aria-hidden={!visibility.showSend}
              className={cn(
                "inline-flex overflow-hidden transition-[max-width,opacity] duration-200 ease-out",
                visibility.showSend ? "max-w-[160px] opacity-100" : "max-w-0 opacity-0",
              )}
            >
              <button
                type="button"
                onClick={handleSend}
                disabled={props.busy || !canSend}
                tabIndex={visibility.showSend ? undefined : -1}
                className={cn(
                  footerButtonClass,
                  canSend
                    ? // 浅色：#1890FF（brand-500）实底白字，hover 加深至 brand-600；深色实底见 MasterGo 326:20495。
                      "border border-[var(--mw-brand-500)] bg-[var(--mw-brand-500)] text-white hover:bg-[var(--mw-brand-600)] dark:bg-[var(--mw-workspace-tab-active-bg)] dark:text-[var(--mw-brand-500)] dark:hover:bg-[var(--mw-brand-50)]"
                    : "border border-[var(--mw-brand-100)] bg-[var(--mw-surface)] text-[var(--mw-brand-100)] dark:bg-[var(--mw-composer-inner)]",
                )}
              >
                {t("question_modal.send")}
              </button>
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
