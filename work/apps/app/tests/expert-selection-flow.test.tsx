/** @jsxImportSource react */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";
import type { Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider, useOutletContext, useParams } from "react-router-dom";

import { installWindowMock } from "../src/test/helpers/mock-window";
import {
  ACTIVE_LEAD_AGENT_EVENT,
  EXPERT_SELECTED_EVENT,
  clearActiveLeadAgent,
  consumePendingExpertPreset,
  getDraftActiveLeadAgent,
  getSessionActiveLeadAgent,
  peekPendingExpertPreset,
  selectExpertPreset,
  transferDraftActiveLeadAgentToSession,
  type PendingExpert,
} from "../src/react-app/domains/experts/expert-handoff";
import { useExpertSelection } from "../src/react-app/domains/experts/use-expert-selection";
import {
  finalizePendingExpertPreparation,
  pendingExpertSelectionKey,
} from "../src/react-app/shell/pending-expert-preparation";

const expert: PendingExpert = {
  kind: "expert", id: "documents", name: "文档生成专家", agentId: "preset-documents",
  expertSlug: "documents", avatarSrc: "https://example.test/avatar.png", packageSource: "preset",
};
const other: PendingExpert = { ...expert, id: "finance", name: "财经专家", agentId: "finance" };
let root: Root;
let host: HTMLDivElement;
let router: ReturnType<typeof createMemoryRouter>;
let selectAgent: (agent: string) => void;
let createRoot: typeof import("react-dom/client").createRoot;
let dom: Window;
let restoreWindow: () => void;
const descriptors = new Map<string, PropertyDescriptor | undefined>();

beforeAll(async () => {
  dom = new Window({ url: "http://localhost/" });
  // happy-dom implements Window but does not have the mock helper's index signature.
  restoreWindow = installWindowMock(dom as unknown as Record<string, unknown>).restore;
  const globals = {
    document: dom.document, navigator: dom.navigator, HTMLElement: dom.HTMLElement,
    Element: dom.Element, Node: dom.Node, Event: dom.Event, CustomEvent: dom.CustomEvent,
    localStorage: dom.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) {
    descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  ({ createRoot } = await import("react-dom/client"));
});

function Shell() {
  const [agent, setAgent] = useState<string | null>(null);
  selectAgent = setAgent;
  return <Outlet context={agent} />;
}

// Exercise the exact selection subscription/visibility logic used by ReactSessionComposer.
function Toolbar() {
  const selectedAgent = useOutletContext<string | null>();
  const { workspaceId, sessionId } = useParams();
  const { activeLead, expertSelected } = useExpertSelection(
    workspaceId ?? null, sessionId ?? null, selectedAgent,
  );
  return <div data-toolbar>{expertSelected && activeLead
    ? <span data-agent={activeLead.agentId}><img src={activeLead.avatarSrc} alt="" />{activeLead.name}</span>
    : "专家"}</div>;
}

beforeEach(() => {
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  router = createMemoryRouter([{
    element: <Shell />,
    children: [
      { path: "/experts", element: <div>专家工作区</div> },
      { path: "/home", element: <Toolbar /> },
      { path: "/session/:workspaceId/:sessionId", element: <Toolbar /> },
    ],
  }], { initialEntries: ["/experts"] });
});

afterEach(async () => {
  await act(async () => root.unmount());
  router.dispose();
  host.remove();
});

afterAll(async () => {
  restoreWindow();
  for (const [key, descriptor] of descriptors) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  await dom.happyDOM.close();
});

async function mount() {
  await act(async () => root.render(<RouterProvider router={router} />));
}

function finish(pending: PendingExpert, registerMetadata = async () => {}, isCurrentScope = () => true) {
  return finalizePendingExpertPreparation({
    pending, agentId: "installed-documents", beforeCommit: registerMetadata, isCurrentScope, selectAgent,
  });
}

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("expert summon → homepage toolbar", () => {
  test("keeps name/avatar when preparation completes before the homepage mounts", async () => {
    await mount();
    const pending = selectExpertPreset(expert);
    await act(async () => {
      expect(await finish(pending)).toEqual({ agentId: "installed-documents", accepted: true });
      await router.navigate("/home");
    });
    expect(peekPendingExpertPreset()).toBeNull();
    expect(host.querySelector("[data-toolbar]")?.textContent).toBe(expert.name);
    expect(host.querySelector("img")?.getAttribute("src")).toBe(expert.avatarSrc);
    expect(host.querySelector("[data-agent]")?.getAttribute("data-agent")).toBe("installed-documents");
    expect(getDraftActiveLeadAgent()?.primaryAgentId).toBe("installed-documents");
  });

  test("keeps the mounted toolbar selected after pending is consumed", async () => {
    await mount();
    await act(async () => { await router.navigate("/home"); });
    let pending = expert;
    await act(async () => { pending = selectExpertPreset(expert); });
    expect(host.textContent).toBe(expert.name);
    await act(async () => { await finish(pending); });
    expect(host.textContent).toBe(expert.name);
    expect(host.querySelector("[data-agent]")?.getAttribute("data-agent")).toBe("installed-documents");
  });

  test("preserves team identity when its installed lead differs from the catalog id", async () => {
    await mount();
    const pending = selectExpertPreset({
      ...expert, kind: "team", name: "专业文档生成团队", teamSlug: "document-team", expertSlug: undefined,
    });
    await act(async () => {
      await finish(pending);
      await router.navigate("/home");
    });
    expect(host.textContent).toBe("专业文档生成团队");
    expect(getDraftActiveLeadAgent()).toMatchObject({ kind: "team", slug: "document-team", agentId: "installed-documents" });
  });

  test("commits verified personal-expert metadata along with its resolved agent", async () => {
    await mount();
    const pending = selectExpertPreset({ ...expert, packageSource: "my-experts", packageRevision: "old" });
    await act(async () => {
      await finalizePendingExpertPreparation({
        pending, agentId: "verified-documents", name: "核验后的名称", revision: "verified",
        beforeCommit: async () => {}, isCurrentScope: () => true, selectAgent,
      });
      await router.navigate("/home");
    });
    expect(host.textContent).toBe("核验后的名称");
    expect(getDraftActiveLeadAgent()).toMatchObject({
      agentId: "verified-documents", primaryAgentId: "verified-documents", revision: "verified",
      packageSource: "my-experts", avatarSrc: expert.avatarSrc,
    });
  });

  test("ignores A after metadata registration if B was selected meanwhile", async () => {
    await mount();
    const pending = selectExpertPreset(expert);
    const registration = deferred();
    const completion = finish(pending, () => registration.promise);
    const replacement = selectExpertPreset(other);
    registration.resolve();
    expect((await completion).accepted).toBe(false);
    expect(peekPendingExpertPreset()).toEqual(replacement);
    expect(getDraftActiveLeadAgent()?.agentId).toBe(other.agentId);
  });

  test("distinguishes A → B → A from the original summon", async () => {
    await mount();
    const first = selectExpertPreset(expert);
    const registration = deferred();
    const completion = finish(first, () => registration.promise);
    selectExpertPreset(other);
    const latest = selectExpertPreset(expert);
    expect(pendingExpertSelectionKey(first)).not.toBe(pendingExpertSelectionKey(latest));
    registration.resolve();
    expect((await completion).accepted).toBe(false);
    expect(peekPendingExpertPreset()).toEqual(latest);
  });

  test("does not restore an expert after exit or work-mode selection", async () => {
    await mount();
    const pending = selectExpertPreset(expert);
    const registration = deferred();
    const completion = finish(pending, () => registration.promise);
    consumePendingExpertPreset({ kind: "draft" });
    clearActiveLeadAgent();
    registration.resolve();
    expect((await completion).accepted).toBe(false);
    expect(getDraftActiveLeadAgent()).toBeNull();
  });

  test("rejects completion when the draft has moved to another workspace", async () => {
    await mount();
    const pending = selectExpertPreset(expert);
    const registration = deferred();
    let workspaceId = "workspace-a";
    const completion = finish(pending, () => registration.promise, () => workspaceId === "workspace-a");
    workspaceId = "workspace-b";
    registration.resolve();
    expect((await completion).accepted).toBe(false);
    expect(peekPendingExpertPreset()).toEqual(pending);
    expect(getDraftActiveLeadAgent()?.agentId).toBe(expert.agentId);
  });

  test("does not display a draft expert in history; transfers the resolved identity on first send", async () => {
    await mount();
    const pending = selectExpertPreset(expert);
    await act(async () => {
      await router.navigate("/session/workspace-a/history");
      await finish(pending);
    });
    expect(router.state.location.pathname).toBe("/session/workspace-a/history");
    expect(host.textContent).toBe("专家");
    await act(async () => {
      transferDraftActiveLeadAgentToSession("workspace-a", "created", "installed-documents");
      await router.navigate("/session/workspace-a/created");
    });
    expect(host.textContent).toBe(expert.name);
    expect(getDraftActiveLeadAgent()).toBeNull();
    expect(getSessionActiveLeadAgent("workspace-a", "history")).toBeNull();
    expect(getSessionActiveLeadAgent("workspace-a", "created")?.agentId).toBe("installed-documents");
  });

  test("session summons leave the draft untouched and cannot be consumed by another scope", async () => {
    await mount();
    selectExpertPreset(other);
    const scope = { kind: "session", workspaceId: "workspace-a", sessionId: "history" } satisfies NonNullable<PendingExpert["scope"]>;
    const pending = selectExpertPreset(expert, scope);
    expect(peekPendingExpertPreset({ kind: "draft" })).toBeNull();
    expect(consumePendingExpertPreset({ kind: "draft" })).toBeNull();
    await act(async () => { await finish(pending); });
    expect(getDraftActiveLeadAgent()?.agentId).toBe(other.agentId);
    expect(getSessionActiveLeadAgent("workspace-a", "history")?.agentId).toBe("installed-documents");
  });

  test("selection events always observe matching pending and toolbar identities", () => {
    const observed: Array<[string | undefined, string | undefined]> = [];
    const record = () => observed.push([peekPendingExpertPreset()?.agentId, getDraftActiveLeadAgent()?.agentId]);
    window.addEventListener(ACTIVE_LEAD_AGENT_EVENT, record);
    window.addEventListener(EXPERT_SELECTED_EVENT, record);
    try {
      selectExpertPreset(expert);
      expect(observed).toEqual([[expert.agentId, expert.agentId], [expert.agentId, expert.agentId]]);
    } finally {
      window.removeEventListener(ACTIVE_LEAD_AGENT_EVENT, record);
      window.removeEventListener(EXPERT_SELECTED_EVENT, record);
    }
  });
});
