/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { isCompactCommandSelected, compactSlashCommand, slashMenuSelectionDraft } from "./slash-command";

const dom = new Window({ url: "http://localhost/" });
const descriptors = new Map<string, PropertyDescriptor | undefined>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let Editor: typeof import("./editor").LexicalPromptEditor;
let changeDraft: (value: string) => void;
let currentDraft = "";
let submissions = 0;
let pastedTexts = 0;

beforeAll(async () => {
  // happy-dom 的 Window 与浏览器 DOM 类型不兼容，仅在环境适配边界转换。
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({
    document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    Element: dom.Element, Node: dom.Node, Text: dom.Text, HTMLButtonElement: dom.HTMLButtonElement,
    DocumentFragment: dom.DocumentFragment, MutationObserver: dom.MutationObserver,
    getComputedStyle: dom.getComputedStyle.bind(dom),
    requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
    cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
  await import("lexical");
  ({ LexicalPromptEditor: Editor } = await import("./editor"));
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  dom.document.body.innerHTML = "";
});

afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

async function mount(initial = "", shortcut: "enter" | "mod-enter" = "enter") {
  submissions = 0;
  pastedTexts = 0;
  function Harness() {
    const [value, setValue] = useState(initial);
    currentDraft = value;
    changeDraft = setValue;
    return <Editor value={value} mentions={{}} disabled={false} inputLocked={isCompactCommandSelected(value)}
      placeholder="输入消息" sendMessageShortcut={shortcut} onChange={setValue} onRemoveCommand={() => setValue("")}
      onSubmit={() => { submissions++; }} onPasteText={() => { pastedTexts++; }} />;
  }
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root?.render(<Harness />));
}

function textbox() {
  const node = dom.document.querySelector('[role="textbox"]');
  if (!(node instanceof dom.HTMLElement)) throw new Error("缺少输入区");
  return node;
}

test("选择压缩后锁定正文并提示；点击标签删除后恢复输入和焦点", async () => {
  await mount("/压缩");
  expect(textbox().getAttribute("contenteditable")).toBe("true");
  await act(async () => changeDraft(slashMenuSelectionDraft(compactSlashCommand())));
  expect(textbox().getAttribute("contenteditable")).toBe("false");
  expect(textbox().getAttribute("aria-readonly")).toBe("true");
  expect(textbox().parentElement?.getAttribute("title")).toBeNull();
  const hint = dom.document.querySelector('[role="tooltip"]');
  if (!(hint instanceof dom.HTMLElement)) throw new Error("缺少指令轻提示");
  expect(hint.textContent).toBe("当前指令无需输入其他文本");
  expect(textbox().getAttribute("aria-describedby")).toBe(hint.id);
  expect(hint.parentElement).toBe(textbox().parentElement);
  const remove = dom.document.querySelector('button[data-command-remove]');
  if (!(remove instanceof dom.HTMLButtonElement)) throw new Error("压缩标签缺少删除按钮");
  expect(remove.getAttribute("aria-label")).toBe("移除指令");
  await act(async () => {
    remove.dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(submissions).toBe(0);
  const contentsAtFocus: Array<string | null> = [];
  textbox().blur();
  textbox().addEventListener("focus", () => contentsAtFocus.push(textbox().textContent));
  await act(async () => remove.click());
  expect(currentDraft).toBe("");
  expect(textbox().getAttribute("contenteditable")).toBe("true");
  expect(dom.document.querySelector('[data-command-remove]')).toBeNull();
  expect(dom.document.querySelector('[role="tooltip"]')).toBeNull();
  expect(textbox().getAttribute("aria-describedby")).toBeNull();
  expect(dom.document.activeElement === textbox()).toBe(true);
  expect(contentsAtFocus).toEqual([""]);
});

test("锁定时粘贴和拖入内容被阻止，仍可按 Enter 发送一次", async () => {
  await mount("/压缩 ");
  const paste = new dom.Event("paste", { bubbles: true, cancelable: true });
  const drop = new dom.Event("drop", { bubbles: true, cancelable: true });
  await act(async () => {
    textbox().dispatchEvent(paste);
    textbox().dispatchEvent(drop);
    textbox().dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(paste.defaultPrevented).toBe(true);
  expect(drop.defaultPrevented).toBe(true);
  expect(pastedTexts).toBe(0);
  expect(currentDraft).toBe("/压缩 ");
  expect(submissions).toBe(1);
});

test("压缩仍遵循发送快捷键；删除后普通技能引用不被锁定", async () => {
  await mount("/compact ", "mod-enter");
  await act(async () => {
    textbox().dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  expect(submissions).toBe(0);
  await act(async () => {
    textbox().dispatchEvent(new dom.KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
  });
  expect(submissions).toBe(1);
  await act(async () => changeDraft("[skill compact] 请处理文件"));
  expect(textbox().getAttribute("contenteditable")).toBe("true");
  expect(textbox().getAttribute("aria-readonly")).toBeNull();
  expect(dom.document.querySelector('[role="tooltip"]')).toBeNull();
});

test.each(["/压缩 ", "/compact "])("手工输入 %s 完成指令后生成可删除标签，删除可继续输入", async (command) => {
  await mount("");
  const lexical = await import("lexical");
  const element = document.querySelector('[role="textbox"]');
  if (!element) throw new Error("缺少输入区");
  const editor = lexical.getNearestEditorFromDOMNode(element);
  if (!editor) throw new Error("输入区没有可用的编辑器");
  const typeText = async (value: string) => {
    await act(async () => {
      // 从编辑器内部产生变更，模拟手工输入；不能用外部 changeDraft 掩盖同步问题。
      editor.update(() => {
        lexical.$getRoot().clear().append(
          lexical.$createParagraphNode().append(lexical.$createTextNode(value)),
        );
      }, { discrete: true });
    });
  };
  await typeText(command.trimEnd());
  expect(textbox().getAttribute("contenteditable")).toBe("true");
  expect(dom.document.querySelector('[data-command-remove]')).toBeNull();

  await typeText(command);
  expect(currentDraft).toBe(command);
  expect(textbox().getAttribute("contenteditable")).toBe("false");
  const remove = dom.document.querySelector('button[data-command-remove]');
  expect(remove instanceof dom.HTMLButtonElement).toBe(true);
  if (!(remove instanceof dom.HTMLButtonElement)) throw new Error("缺少指令删除按钮");
  expect(dom.document.querySelectorAll('[data-command-remove]')).toHaveLength(1);
  expect(textbox().textContent).toContain("压缩");
  expect(submissions).toBe(0);

  await act(async () => remove.click());
  expect(currentDraft).toBe("");
  expect(textbox().getAttribute("contenteditable")).toBe("true");
  expect(dom.document.activeElement === textbox()).toBe(true);
  await typeText("继续输入普通消息");
  expect(currentDraft).toBe("继续输入普通消息");
  expect(textbox().getAttribute("contenteditable")).toBe("true");
});
