import { describe, expect, test } from "bun:test";

import type { SkillInstallEntry } from "./sync-workspace-skills";
import { installSkillToEngineWithClient, updateSkillMetadataToEngineWithClient } from "./sync-workspace-skills";
import type { SkillEngineClient } from "./sync-workspace-skills";

function skill(input: Partial<SkillInstallEntry> = {}): SkillInstallEntry {
  return {
    id: "alpha",
    name: "Alpha",
    description: "Alpha skill",
    category: "Test",
    source: "Test",
    trustLevel: "third_party",
    allowedTools: [],
    defaultEnabled: true,
    ...input,
  };
}

function clientWith(overrides: Partial<SkillEngineClient> = {}): SkillEngineClient {
  return {
    createSkill: async () => ({ ok: true, id: "created" }),
    installSkillPackage: async () => ({ ok: true, id: "packaged" }),
    writeSkillFile: async () => ({ ok: true, id: "written" }),
    updateSkillMetadata: async () => ({ ok: true, id: "alpha" }),
    ...overrides,
  };
}

describe("installSkillToEngine", () => {
  test("passes explicit overwrite through generated skill updates", async () => {
    let overwrite: boolean | undefined;

    await expect(installSkillToEngineWithClient(skill(), "/workspace", clientWith({
      createSkill: async (_projectDir, _skill, options) => {
        overwrite = options?.overwrite;
        return { ok: true, id: "alpha" };
      },
    }), { overwrite: true })).resolves.toBe("alpha");

    expect(overwrite).toBe(true);
  });

  test("does not pass overwrite to packaged or content-backed installs", async () => {
    const optionsSeen: Array<boolean | undefined> = [];
    const client = clientWith({
      installSkillPackage: async (_projectDir: string, _id: string, options?: { overwrite?: boolean }) => {
        optionsSeen.push(options?.overwrite);
        return { ok: true, id: "packaged" };
      },
      writeSkillFile: async (_projectDir: string, _id: string, _content: string, options?: { overwrite?: boolean }) => {
        optionsSeen.push(options?.overwrite);
        return { ok: true, id: "content" };
      },
    });

    await installSkillToEngineWithClient(skill({ packaged: true }), "/workspace", client, { overwrite: true });
    await installSkillToEngineWithClient(skill({ content: "# Alpha" }), "/workspace", client, { overwrite: true });

    expect(optionsSeen).toEqual([undefined, undefined]);
  });

  test("rejects packaged install failures before callers mark the registry installed", async () => {
    await expect(installSkillToEngineWithClient(skill({ packaged: true }), "/workspace", clientWith({
      installSkillPackage: async () => ({ ok: false, error: "package conflict" }),
    })))
      .rejects.toThrow("package conflict");
  });

  test("rejects single-file write failures before callers mark the registry installed", async () => {
    await expect(installSkillToEngineWithClient(skill({ content: "# Alpha" }), "/workspace", clientWith({
      writeSkillFile: async () => ({ ok: false, error: "write conflict" }),
    })))
      .rejects.toThrow("write conflict");
  });

  test("rejects generated skill failures before callers mark the registry installed", async () => {
    await expect(installSkillToEngineWithClient(skill(), "/workspace", clientWith({
      createSkill: async () => ({ ok: false, error: "create conflict" }),
    })))
      .rejects.toThrow("create conflict");
  });
});

describe("updateSkillMetadataToEngine", () => {
  test("patches metadata through the engine without touching install channels", async () => {
    const calls: string[] = [];
    let received: { id: string; description: string; allowedTools: string[] } | undefined;
    const client = clientWith({
      updateSkillMetadata: async (_projectDir, patch) => {
        calls.push("updateSkillMetadata");
        received = { id: patch.id ?? "", description: patch.description, allowedTools: patch.allowedTools ?? [] };
        return { ok: true, id: patch.id };
      },
    });

    await updateSkillMetadataToEngineWithClient(skill({ description: "New" }), "/workspace", client);

    expect(calls).toEqual(["updateSkillMetadata"]);
    expect(received).toEqual({ id: "alpha", description: "New", allowedTools: [] });
  });

  test("falls back to a full template install only when the skill file is missing on disk", async () => {
    const calls: string[] = [];
    const client = clientWith({
      updateSkillMetadata: async () => {
        calls.push("updateSkillMetadata");
        return { ok: false, errorCode: "skill_not_found", error: "Skill not found: alpha" };
      },
      createSkill: async (_projectDir, created) => {
        calls.push("createSkill");
        return { ok: true, id: created.id ?? "alpha" };
      },
    });

    await updateSkillMetadataToEngineWithClient(skill(), "/workspace", client);

    expect(calls).toEqual(["updateSkillMetadata", "createSkill"]);
  });

  test("rejects non-recoverable patch failures so the edit modal surfaces the error", async () => {
    const client = clientWith({
      updateSkillMetadata: async () => ({ ok: false, errorCode: "skill_already_exists", error: "conflict" }),
      createSkill: async () => {
        throw new Error("must not fall back to createSkill");
      },
    });

    await expect(updateSkillMetadataToEngineWithClient(skill(), "/workspace", client))
      .rejects.toThrow("conflict");
  });
});
