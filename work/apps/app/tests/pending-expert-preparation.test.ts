import { describe, expect, test } from "bun:test";

import type { PendingExpert } from "../src/react-app/domains/experts/expert-handoff";
import {
  createPendingExpertPreparationCoordinator,
  isSamePendingExpertSelection,
  MY_EXPERT_SOURCE_NOT_FOUND_MESSAGE,
  MyExpertSourceNotFoundError,
  myExpertSourceNotFoundError,
} from "../src/react-app/shell/pending-expert-preparation";

const expert: PendingExpert = {
  kind: "expert",
  id: "ppt-expert",
  name: "PPT生成专家",
  agentId: "ppt-lead",
  expertSlug: "ppt-expert",
};

describe("pending expert preparation", () => {
  test("shares one in-flight preparation for the same workspace and expert", async () => {
    const coordinator = createPendingExpertPreparationCoordinator();
    let calls = 0;
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prepare = async () => {
      calls += 1;
      await blocked;
      return { agentId: "ppt-lead", accepted: true };
    };

    const first = coordinator.run("workspace::ppt", prepare);
    const second = coordinator.run("workspace::ppt", prepare);
    release();

    expect(await first).toEqual({ agentId: "ppt-lead", accepted: true });
    expect(await second).toEqual({ agentId: "ppt-lead", accepted: true });
    expect(calls).toBe(1);
  });

  test("releases a failed preparation so the next attempt can retry", async () => {
    const coordinator = createPendingExpertPreparationCoordinator();
    let calls = 0;
    const prepare = async () => {
      calls += 1;
      if (calls === 1) throw new Error("install failed");
      return { agentId: "ppt-lead", accepted: true };
    };

    await expect(coordinator.run("workspace::ppt", prepare)).rejects.toThrow("install failed");
    expect(await coordinator.run("workspace::ppt", prepare)).toEqual({ agentId: "ppt-lead", accepted: true });
    expect(calls).toBe(2);
  });

  test("rejects completion after the selection is cleared or replaced", () => {
    expect(isSamePendingExpertSelection(expert, null)).toBe(false);
    expect(isSamePendingExpertSelection(expert, { ...expert, id: "other", expertSlug: "other" })).toBe(false);
    expect(isSamePendingExpertSelection({ ...expert, packageRevision: "revision-a" }, { ...expert, packageRevision: "revision-b" })).toBe(false);
    expect(isSamePendingExpertSelection(expert, { ...expert })).toBe(true);
  });

  test("maps only a missing source package to the deleted-expert stop error", () => {
    const error = myExpertSourceNotFoundError({ ok: false, errorCode: "not-found" });

    expect(error).toBeInstanceOf(MyExpertSourceNotFoundError);
    expect(error?.message).toBe(MY_EXPERT_SOURCE_NOT_FOUND_MESSAGE);
    expect(myExpertSourceNotFoundError({ ok: false, errorCode: "sync-failed" })).toBeNull();
    expect(myExpertSourceNotFoundError({ ok: true })).toBeNull();
  });
});
