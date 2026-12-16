import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { toast } from "@/components/ui/sonner";
import { applyPendingSkillsNow } from "./apply-pending-skills";
import { globalSkillApplicationClient } from "./skill-application-client";
import { skillDisplayStateQueryKey } from "./skill-display-query";

const publication = spyOn(globalSkillApplicationClient, "applyRuntimeSkills");
const errors = spyOn(toast, "error").mockImplementation(() => "test-toast");
afterAll(() => { publication.mockRestore(); errors.mockRestore(); });
afterEach(() => { publication.mockClear(); errors.mockClear(); });

for (const failed of [false, true]) {
  test(`重新应用技能${failed ? "失败也刷新状态并报告原因" : "成功刷新所有工作区"}`, async () => {
    const client = new QueryClient();
    Reflect.set(globalThis, "__owReactQueryClient", client);
    for (const id of ["one", "two"]) client.setQueryData(skillDisplayStateQueryKey(id, "account"), { skills: [] });
    if (failed) publication.mockRejectedValue(new Error("发布失败"));
    else publication.mockResolvedValue({ state: "applied", desiredRevision: "one", appliedRevision: "one", pendingSkillIds: [] });
    await applyPendingSkillsNow();
    expect(publication).toHaveBeenCalledTimes(1);
    expect(publication).toHaveBeenCalledWith();
    for (const id of ["one", "two"]) expect(client.getQueryState(skillDisplayStateQueryKey(id, "account"))?.isInvalidated).toBe(true);
    expect(errors).toHaveBeenCalledTimes(failed ? 1 : 0);
    if (failed) expect(errors).toHaveBeenCalledWith("发布失败");
    client.clear();
  });
}
