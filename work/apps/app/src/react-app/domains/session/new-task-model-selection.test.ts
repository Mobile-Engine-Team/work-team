import { describe, expect, it } from "bun:test";
import { parsePromptEnhancementRequest } from "@openwork/types/prompt-enhancement";

import { normalizeRememberedModel } from "../../kernel/model-config";

import {
  filterAutoModelOptions,
  isAutoModelAllowed,
  isComposerModelUnavailable,
  isSelectedModelDelisted,
  resolveNewTaskDraftDisplayModel,
  resolveNewTaskFirstSendModel,
  resolvePrecreatedSessionModel,
} from "./new-task-model-selection";

const AUTO = { providerID: "mw-auto", modelID: "auto" };
const LOCAL = { providerID: "local-provider", modelID: "local-model" };
const REMOTE = { providerID: "remote-provider", modelID: "remote-model" };

describe("new task model selection", () => {
  it("shows Auto for an unmodified desktop-local draft", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: null,
        runtimeModel: LOCAL,
        isDesktop: true,
        workspaceType: "local",
      }),
    ).toEqual(AUTO);
  });

  it("keeps runtime models for remote workspaces and web runtimes", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: null,
        runtimeModel: REMOTE,
        isDesktop: true,
        workspaceType: "remote",
      }),
    ).toEqual(REMOTE);
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: null,
        runtimeModel: LOCAL,
        isDesktop: false,
        workspaceType: "local",
      }),
    ).toEqual(LOCAL);
  });

  it("never leaks Auto into remote or web drafts even when the runtime lists it", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: AUTO,
        rememberedModel: null,
        runtimeModel: REMOTE,
        isDesktop: true,
        workspaceType: "remote",
      }),
    ).toEqual(REMOTE);
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: null,
        runtimeModel: AUTO,
        isDesktop: false,
        workspaceType: "local",
      }),
    ).toBeNull();
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: null,
        isDesktop: true,
        workspaceType: "remote",
        workspaceId: "remote-workspace",
        workspaceModelById: { "remote-workspace": AUTO },
        globalDefault: AUTO,
        runtimeDefault: REMOTE,
        options: [AUTO, REMOTE],
      }),
    ).toEqual(REMOTE);
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: null,
        isDesktop: false,
        workspaceType: "local",
        workspaceId: "web-workspace",
        workspaceModelById: { "web-workspace": AUTO },
        globalDefault: AUTO,
        runtimeDefault: REMOTE,
        options: [AUTO, REMOTE],
      }),
    ).toEqual(REMOTE);
  });

  it("filters Auto out of remote and web picker options", () => {
    const options = [AUTO, REMOTE];
    expect(
      filterAutoModelOptions(
        options,
        isAutoModelAllowed({ isDesktop: true, workspaceType: "remote" }),
      ),
    ).toEqual([REMOTE]);
    expect(
      filterAutoModelOptions(
        options,
        isAutoModelAllowed({ isDesktop: false, workspaceType: "local" }),
      ),
    ).toEqual([REMOTE]);
    expect(
      filterAutoModelOptions(
        options,
        isAutoModelAllowed({ isDesktop: true, workspaceType: "local" }),
      ),
    ).toEqual(options);
  });

  it("uses an explicit draft selection when it is available", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: REMOTE,
        rememberedModel: null,
        isDesktop: true,
        workspaceType: "remote",
        workspaceId: "remote-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: null,
        options: [REMOTE],
      }),
    ).toEqual(REMOTE);
  });

  it("resolves a cloud-rerouted draft from the final remote runtime", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: null,
        isDesktop: true,
        workspaceType: "remote",
        workspaceId: "remote-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: REMOTE,
        options: [REMOTE],
      }),
    ).toEqual(REMOTE);
  });

  it("resolves an empty-workspace scratch target to local Auto", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: null,
        isDesktop: true,
        workspaceType: "local",
        workspaceId: "scratch-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: LOCAL,
        options: [AUTO, LOCAL],
      }),
    ).toEqual(AUTO);
  });

  it("rejects an explicit model that the final target does not provide", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: AUTO,
        rememberedModel: null,
        isDesktop: true,
        workspaceType: "remote",
        workspaceId: "remote-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: REMOTE,
        options: [REMOTE],
      }),
    ).toBeNull();
  });

  it("only injects Auto into precreated desktop-local sessions", () => {
    expect(
      resolvePrecreatedSessionModel({ isDesktop: true, workspaceType: "local" }),
    ).toEqual({ id: "auto", providerID: "mw-auto" });
    expect(
      resolvePrecreatedSessionModel({ isDesktop: true, workspaceType: "remote" }),
    ).toBeUndefined();
    expect(
      resolvePrecreatedSessionModel({ isDesktop: false, workspaceType: "local" }),
    ).toBeUndefined();
  });
});

describe("new task model selection with a remembered switch", () => {
  for (const identity of [AUTO, LOCAL]) {
    it(`restores ${identity.providerID} for enhancement without changing its saved memory`, () => {
      const persisted = JSON.stringify({ ...identity, switchedAt: 1789438839973 });
      const rememberedModel = normalizeRememberedModel(JSON.parse(persisted));
      const model = resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel,
        runtimeModel: REMOTE,
        isDesktop: true,
        workspaceType: "local",
      });

      const request = parsePromptEnhancementRequest({
        requestId: crypto.randomUUID(),
        model,
        input: { text: "你好，介绍一下你自己", protectedTokens: [] },
        workMode: "craft",
      });

      expect(request.model).toEqual(identity);
      expect(model).toEqual(identity);
      expect(JSON.stringify(rememberedModel)).toBe(persisted);
    });
  }

  it("previews the remembered model on an unmodified desktop-local draft", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: LOCAL,
        runtimeModel: REMOTE,
        isDesktop: true,
        workspaceType: "local",
      }),
    ).toEqual(LOCAL);
  });

  it("keeps the explicit draft choice over the remembered model", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: REMOTE,
        rememberedModel: LOCAL,
        runtimeModel: null,
        isDesktop: true,
        workspaceType: "local",
      }),
    ).toEqual(REMOTE);
  });

  it("never leaks a remembered Auto into remote or web drafts", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: AUTO,
        runtimeModel: REMOTE,
        isDesktop: true,
        workspaceType: "remote",
      }),
    ).toEqual(REMOTE);
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: AUTO,
        isDesktop: true,
        workspaceType: "remote",
        workspaceId: "remote-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: REMOTE,
        options: [REMOTE],
      }),
    ).toEqual(REMOTE);
  });

  it("uses the remembered model for first send when the target provides it", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: LOCAL,
        isDesktop: true,
        workspaceType: "local",
        workspaceId: "scratch-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: REMOTE,
        options: [AUTO, LOCAL, REMOTE],
      }),
    ).toEqual(LOCAL);
  });

  it("degrades to Auto when the remembered model is unavailable at the target", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: null,
        rememberedModel: LOCAL,
        isDesktop: true,
        workspaceType: "local",
        workspaceId: "scratch-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: REMOTE,
        options: [AUTO, REMOTE],
      }),
    ).toEqual(AUTO);
  });

  it("still previews a remembered model that first-send can no longer use", () => {
    expect(
      resolveNewTaskDraftDisplayModel({
        explicitModel: null,
        rememberedModel: LOCAL,
        runtimeModel: AUTO,
        isDesktop: true,
        workspaceType: "local",
      }),
    ).toEqual(LOCAL);
  });

  it("still rejects an explicit model even when a remembered model could fill in", () => {
    expect(
      resolveNewTaskFirstSendModel({
        explicitModel: LOCAL,
        rememberedModel: REMOTE,
        isDesktop: true,
        workspaceType: "local",
        workspaceId: "scratch-workspace",
        workspaceModelById: {},
        globalDefault: null,
        runtimeDefault: null,
        options: [AUTO, REMOTE],
      }),
    ).toBeNull();
  });
});

describe("isComposerModelUnavailable", () => {
  it("treats catalog-delisted and missing models as unusable after readiness", () => {
    expect(
      isComposerModelUnavailable({
        model: LOCAL,
        ready: true,
        options: [AUTO, LOCAL],
      }),
    ).toBe(false);
    expect(
      isComposerModelUnavailable({
        model: LOCAL,
        ready: true,
        options: [AUTO, LOCAL],
        hiddenModels: [LOCAL],
      }),
    ).toBe(true);
    expect(
      isComposerModelUnavailable({
        model: LOCAL,
        ready: true,
        options: [AUTO],
      }),
    ).toBe(true);
    expect(
      isComposerModelUnavailable({
        model: LOCAL,
        ready: false,
        options: [AUTO, LOCAL],
      }),
    ).toBe(true);
  });

  it("treats locally disabled custom providers as unavailable even if still in options", () => {
    expect(
      isComposerModelUnavailable({
        model: LOCAL,
        ready: true,
        options: [AUTO, LOCAL],
        disabledProviderIds: new Set([LOCAL.providerID]),
      }),
    ).toBe(true);
    expect(
      isSelectedModelDelisted({
        model: LOCAL,
        ready: true,
        options: [AUTO, LOCAL],
        disabledProviderIds: new Set(["other-provider"]),
      }),
    ).toBe(false);
  });

  it("does not treat a missing default as a delisted selection", () => {
    expect(
      isSelectedModelDelisted({
        model: null,
        ready: true,
        options: [AUTO, LOCAL],
      }),
    ).toBe(false);
    expect(
      isSelectedModelDelisted({
        model: LOCAL,
        ready: true,
        options: [AUTO, LOCAL],
        hiddenModels: [LOCAL],
      }),
    ).toBe(true);
  });
});
