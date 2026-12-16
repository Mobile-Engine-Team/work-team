/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useEffect } from "react";
import { useComposerMenuSelection } from "./use-menu-selection";
import type { Root } from "react-dom/client";
import { installWindowMock } from "@/test/helpers/mock-window";
import { groupSlashMenuItems } from "./slash-command";
import type { SlashCommandOption } from "@/app/types";
const dom = new Window({ url: "http://localhost/" });
const saved = new Map<string, PropertyDescriptor | undefined>();
const geometry = new Map<string, PropertyDescriptor | undefined>();
const offsets = new WeakMap<object, number>();
let restoreWindow: () => void;
let root: Root | undefined;
let createRoot: typeof import("react-dom/client").createRoot;
let Sections: typeof import("./slash-menu-sections").SlashMenuSections;
const body = (name: string) => dom.document.querySelector(`div[role="group"][aria-label^="${name}"]`);
const rowHeight = (name: string) => {
  const node = body(name);
  return !node || node.classList.contains("hidden") ? 0 : Math.max(0, node.querySelectorAll('[role="option"]').length * 36 - 12);
};
const contentHeight = () => {
  const skill = rowHeight("技能"), command = rowHeight("指令");
  return skill + (body("指令") ? (skill ? 12 : 0) + 40 + (command ? 12 + command : 0) : 0);
};
const commandTop = () => rowHeight("技能") + (rowHeight("技能") ? 12 : 0) + 52;
const viewport = () => {
  const node = dom.document.querySelector('[data-slash-scroll]');
  if (!(node instanceof dom.HTMLElement)) throw new Error("缺少共享滚动区");
  return node;
};
beforeAll(async () => {
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  for (const [key, value] of Object.entries({ document: dom.document, navigator: dom.navigator,
    HTMLElement: dom.HTMLElement, Element: dom.Element, Node: dom.Node,
    getComputedStyle: dom.getComputedStyle.bind(dom), IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  // happy-dom 不排版；几何夹具模拟单一滚动区的正常滚动、短指令和十五条指令。
  for (const key of ["scrollTop", "scrollHeight", "clientHeight", "offsetHeight", "offsetTop", "getBoundingClientRect"]) {
    geometry.set(key, Object.getOwnPropertyDescriptor(dom.HTMLElement.prototype, key));
  }
  Object.defineProperties(dom.HTMLElement.prototype, {
    scrollHeight: { configurable: true, get() { return this.hasAttribute("data-slash-scroll") ? contentHeight() : this.offsetHeight; } },
    clientHeight: { configurable: true, get() { return this.hasAttribute("data-slash-scroll") ? Math.min(body("技能") ? 254 : 288, contentHeight()) : this.offsetHeight; } },
    offsetHeight: { configurable: true, get() {
      if (this.getAttribute("role") === "group") return rowHeight(this.getAttribute("aria-label")?.startsWith("技能") ? "技能" : "指令");
      return this.hasAttribute("data-slash-group-heading") ? (this.textContent.startsWith("指令") ? 40 : 22) : 0;
    } },
    offsetTop: { configurable: true, get() { return this.getAttribute("role") === "group" && this.getAttribute("aria-label")?.startsWith("指令") ? commandTop() : 0; } },
    scrollTop: { configurable: true, get() { return Math.min(offsets.get(this) ?? 0, Math.max(0, this.scrollHeight - this.clientHeight)); }, set(value: number) { offsets.set(this, Math.max(0, value)); } },
    getBoundingClientRect: { configurable: true, value() {
      if (this.hasAttribute("data-slash-scroll")) return new dom.DOMRect(0, 0, 600, this.clientHeight);
      return new dom.DOMRect(0, this.offsetTop - viewport().scrollTop, 600, this.offsetHeight);
    } },
  });
  ({ createRoot } = await import("react-dom/client"));
  ({ SlashMenuSections: Sections } = await import("./slash-menu-sections"));
});
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined; dom.document.body.innerHTML = "";
});
afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key);
  }
  for (const [key, descriptor] of geometry) {
    if (descriptor) Object.defineProperty(dom.HTMLElement.prototype, key, descriptor); else Reflect.deleteProperty(dom.HTMLElement.prototype, key);
  }
  await dom.happyDOM.close();
});
async function mount(skills: number, commands: number) {
  dom.document.head.innerHTML = '<style>.gap-3{row-gap:12px}</style>';
  const items: SlashCommandOption[] = [
    ...Array.from({ length: skills }, (_, i): SlashCommandOption => ({ id: `s${i}`, name: `技能${i}`, source: "skill" })),
    ...Array.from({ length: commands }, (_, i): SlashCommandOption => ({ id: `c${i}`, name: `指令${i}`, source: "command" })),
  ];
  const groups = groupSlashMenuItems(items);
  function Harness() {
    return <Sections groups={groups} onNavigateGroup={() => {}} empty="没有结果"
      renderItem={(item, index) => <button key={item.id} role="option" data-index={index}>{item.name}</button>} />;
  }
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root?.render(<Harness />));
}
async function scrollTo(top: number) {
  await act(async () => { viewport().scrollTop = top; viewport().dispatchEvent(new dom.Event("scroll")); });
}

function label(source: "skill" | "command") {
  const node = [...dom.document.querySelectorAll('[data-slash-group-heading] button')].find((button) => button.textContent.startsWith(source === "skill" ? "技能" : "指令"));
  if (!(node instanceof dom.HTMLButtonElement)) throw new Error("缺少分组定位按钮");
  return node;
}
function inView(name: string) {
  const node = body(name);
  if (!node) return false;
  const rect = node.getBoundingClientRect();
  return rect.height > 0 && rect.bottom > 0 && rect.top < viewport().clientHeight;
}

test("两组共享滚动区，滚动到技能末尾即可看到指令，再上滚回技能", async () => {
  await mount(40, 2);
  const skillBody = body("技能"), commandBody = body("指令");
  if (!skillBody || !commandBody) throw new Error("缺少分组明细");
  expect(viewport().contains(skillBody)).toBe(true); expect(viewport().contains(commandBody)).toBe(true);
  expect(viewport().contains(label("skill"))).toBe(false); expect(viewport().contains(label("command"))).toBe(true);
  expect(inView("技能")).toBe(true); expect(inView("指令")).toBe(false);
  expect(body("指令")?.hasAttribute("inert")).toBe(false);
  await scrollTo(viewport().scrollHeight);
  expect(inView("指令")).toBe(true); expect(inView("技能")).toBe(true);
  await scrollTo(0); expect(inView("指令")).toBe(false);
});
test("技能视图点击指令名称定位，两条指令与技能尾部同屏", async () => {
  await mount(40, 2); await act(async () => label("command").click());
  expect(inView("指令")).toBe(true); expect(inView("技能")).toBe(true);
  expect(viewport().scrollTop).toBe(viewport().scrollHeight - viewport().clientHeight);
});
test("短指令同屏时点击技能名称回到开头，两组明细保留", async () => {
  await mount(40, 2); await act(async () => label("command").click());
  await act(async () => label("skill").click());
  expect(viewport().scrollTop).toBe(0); expect(body("技能")?.querySelectorAll('[role="option"]')).toHaveLength(40); expect(body("指令")?.querySelectorAll('[role="option"]')).toHaveLength(2);
});
test("十五条指令定位到开头，技能标题可点击返回技能开头", async () => {
  await mount(40, 15); await act(async () => label("command").click());
  expect(inView("指令")).toBe(true); expect(inView("技能")).toBe(false);
  expect(viewport().scrollTop).toBe(commandTop() - 52);
  expect(body("指令")?.querySelectorAll('[role="option"]')).toHaveLength(15);
  await act(async () => label("skill").click()); expect(viewport().scrollTop).toBe(0); expect(inView("技能")).toBe(true);
});
test("十五条指令可连续滚到最后一条，再向上滚回技能", async () => {
  await mount(40, 15); await scrollTo(viewport().scrollHeight);
  expect(inView("指令")).toBe(true); expect(inView("技能")).toBe(false);
  await scrollTo(0); expect(inView("技能")).toBe(true); expect(inView("指令")).toBe(false);
});
test("重复点击指令名称仍定位到明细，没有折叠入口", async () => {
  await mount(40, 2);
  await act(async () => label("command").click());
  const bottom = viewport().scrollTop;
  await act(async () => label("command").click());
  expect(viewport().scrollTop).toBe(bottom);
  expect(inView("指令")).toBe(true);
  expect(body("指令")?.querySelectorAll('[role="option"]')).toHaveLength(2);
  expect(dom.document.querySelectorAll('[aria-expanded]')).toHaveLength(0);
  expect(dom.document.querySelectorAll('[data-slash-group-heading] button')).toHaveLength(2);
});

test("滚离指令后再点相同标题，仍能再次定位", async () => {
  await mount(40, 15);
  await act(async () => label("command").click());
  await scrollTo(0);
  await act(async () => label("command").click());
  expect(viewport().scrollTop).toBe(commandTop() - 52);
  expect(inView("指令")).toBe(true);
});

test("单技能分组反复点击只返回开头，全部技能始终保留", async () => {
  await mount(40, 0); await scrollTo(viewport().scrollHeight);
  await act(async () => label("skill").click());
  await act(async () => label("skill").click());
  expect(viewport().scrollTop).toBe(0);
  expect(body("技能")?.querySelectorAll('[role="option"]')).toHaveLength(40);
  expect(dom.document.querySelectorAll('[data-slash-group-heading]')).toHaveLength(1);
  expect(dom.document.querySelectorAll('[aria-expanded]')).toHaveLength(0);
});

test("只有指令时反复点击返回第一条，指令始终可见", async () => {
  await mount(0, 15); await scrollTo(viewport().scrollHeight);
  await act(async () => label("command").click());
  const top = viewport().scrollTop;
  await act(async () => label("command").click());
  expect(viewport().scrollTop).toBe(top);
  expect(inView("指令")).toBe(true);
  expect(body("指令")?.querySelectorAll('[role="option"]')).toHaveLength(15);
  expect(dom.document.querySelectorAll('[aria-expanded]')).toHaveLength(0);
});

test("空搜索结果保留空态，不显示空组", async () => {
  await mount(0, 0); expect(dom.document.body.textContent).toContain("没有结果");
  expect(dom.document.querySelectorAll('[data-slash-group-heading]')).toHaveLength(0);
});

async function mountSelection() {
  const scrolls: number[] = [];
  function Harness() {
    const { menuIndex, setMenuIndex, menuItemRefs, revealSelectedMenuItem } = useComposerMenuSelection();
    useEffect(revealSelectedMenuItem, [revealSelectedMenuItem]);
    return <>
      {[0, 1, 2].map((index) => <button key={index} role="option" aria-selected={menuIndex === index}
        ref={(node) => {
          menuItemRefs.current[index] = node;
          if (node) node.scrollIntoView = () => { scrolls.push(index); };
        }}
        onMouseEnter={() => setMenuIndex(index, false)}
        onKeyDown={(event) => setMenuIndex((current) => (current + (event.key === "ArrowUp" ? -1 : 1) + 3) % 3)}>{index}</button>)}
      <button data-reset="" onClick={() => setMenuIndex(0)}>搜索定位</button>
    </>;
  }
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root?.render(<Harness />));
  const rows = [...dom.document.querySelectorAll('[role="option"]')];
  return { rows, scrolls };
}

test("只移动鼠标更新高亮，不调用自动滚动，包括回到第一项", async () => {
  const { rows, scrolls } = await mountSelection();
  expect(scrolls).toEqual([0]); scrolls.length = 0;
  await act(async () => rows[1].dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true })));
  expect(rows[1].getAttribute("aria-selected")).toBe("true"); expect(scrolls).toEqual([]);
  await act(async () => rows[0].dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true })));
  expect(rows[0].getAttribute("aria-selected")).toBe("true"); expect(scrolls).toEqual([]);
});

test("鼠标悬停之后使用上下键，仍滚动到键盘选中项", async () => {
  const { rows, scrolls } = await mountSelection(); scrolls.length = 0;
  await act(async () => rows[1].dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true })));
  await act(async () => rows[1].dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
  expect(rows[2].getAttribute("aria-selected")).toBe("true"); expect(scrolls).toEqual([2]);
  await act(async () => rows[2].dispatchEvent(new dom.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })));
  expect(rows[1].getAttribute("aria-selected")).toBe("true"); expect(scrolls).toEqual([2, 1]);
});

test("悬停首项后搜索仍可定位同一项，不被相同索引吞掉定位意图", async () => {
  const { rows, scrolls } = await mountSelection(); scrolls.length = 0;
  await act(async () => rows[0].dispatchEvent(new dom.MouseEvent("mouseover", { bubbles: true })));
  expect(scrolls).toEqual([]);
  const reset = dom.document.querySelector('[data-reset]');
  if (!(reset instanceof dom.HTMLButtonElement)) throw new Error("缺少搜索定位按钮");
  await act(async () => reset.click());
  expect(scrolls).toEqual([0]);
});
