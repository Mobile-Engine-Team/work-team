import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve as resolvePath } from "node:path";

import {
  findSkillAuthDeclaration,
  parseSkillAuthDeclaration,
  resolveSkillDeclarationRoots,
} from "./skill-declaration";

async function writeSkill(root: string, pathParts: readonly string[], content: string): Promise<string> {
  const directory = join(root, ...pathParts);
  await mkdir(directory, { recursive: true });
  const filePath = join(directory, "SKILL.md");
  await writeFile(filePath, content, "utf8");
  return filePath;
}

describe("skill auth declaration", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "mobilework-auth-skills-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("parses the MobileWork declaration including deferred fields", () => {
    const declaration = parseSkillAuthDeclaration(`---
name: travel
metadata:
  mobilework:
    authSkillId: travel-auth
    requires:
      env: [JWT, CREW_SESSION_FILE, JWT]
    auth:
      exchanges:
        - inject: MOBILEWORK_TRAVEL_TICKET
      endpoints:
        TRAVEL_API_BASE_URL: { uat: https://uat.test, prod: https://prod.test }
---
body
`, "C:/skills/travel/SKILL.md");

    expect(declaration).toEqual({
      authSkillId: "travel-auth",
      skillName: "travel",
      requiredAll: ["JWT", "CREW_SESSION_FILE"],
      requiredAny: [],
      optional: [],
      requiresEnv: ["JWT", "CREW_SESSION_FILE"],
      exchangeVariables: ["MOBILEWORK_TRAVEL_TICKET"],
      endpointVariables: ["TRAVEL_API_BASE_URL"],
      source: "mobilework",
      filePath: "C:/skills/travel/SKILL.md",
    });
  });

  test("reads legacy mobileclaw declarations", () => {
    const declaration = parseSkillAuthDeclaration(`---
name: legacy
metadata:
  mobileclaw:
    authSkillId: legacy-auth
    requires:
      env: [JWT]
---
`, "/skills/legacy/SKILL.md");
    expect(declaration?.source).toBe("mobileclaw");
    expect(declaration?.authSkillId).toBe("legacy-auth");
  });

  test("returns null when metadata declares no supported auth source", () => {
    const declaration = parseSkillAuthDeclaration(`---
name: plain
metadata:
  vendor:
    authSkillId: vendor-auth
    requires:
      env: [JWT]
---
`, "/skills/plain/SKILL.md");
    expect(declaration).toBeNull();
  });

  test("normalizes a V1 environment contract and legacy openclaw declarations", () => {
    const current = parseSkillAuthDeclaration(`---
name: external-order
metadata:
  mobilework:
    authSkillId: external-order
    requires:
      env:
        requiredAll: [JWT]
        requiredAny:
          - [TRAVEL_B2B_UNITICKET, JWT]
        optional: [CMCC_API_URL]
---
`, "/skills/external-order/SKILL.md");
    expect(current).toMatchObject({
      requiredAll: ["JWT"],
      requiredAny: [["TRAVEL_B2B_UNITICKET", "JWT"]],
      optional: ["CMCC_API_URL"],
      requiresEnv: ["JWT", "TRAVEL_B2B_UNITICKET", "CMCC_API_URL"],
    });

    const legacy = parseSkillAuthDeclaration(`---
name: oldest
metadata:
  openclaw:
    authSkillId: oldest-auth
    requires: { env: [JWT] }
---
`, "/skills/oldest/SKILL.md");
    expect(legacy?.source).toBe("openclaw");
    expect(legacy?.requiredAll).toEqual(["JWT"]);
  });

  test("MobileWork declaration takes precedence over mobileclaw", () => {
    const content = `---
name: dual
metadata:
  mobilework:
    authSkillId: current-auth
    requires: { env: [JWT] }
  mobileclaw:
    authSkillId: legacy-auth
    requires: { env: [JWT] }
---
`;
    expect(parseSkillAuthDeclaration(content, "/dual/SKILL.md")?.authSkillId).toBe("current-auth");
  });

  test("finds flat and one-level domain skills", async () => {
    await writeSkill(root, ["travel", "query-app-list"], `---
name: nested
metadata:
  mobilework:
    authSkillId: shared-auth
    requires: { env: [JWT] }
---
`);
    await writeSkill(root, ["flat"], `---
name: flat
metadata:
  mobilework:
    authSkillId: other-auth
    requires: { env: [] }
---
`);

    const declaration = await findSkillAuthDeclaration({
      skillId: "shared-auth",
      roots: [root],
    });
    expect(declaration?.skillName).toBe("nested");
  });

  test("fails closed when installed skills duplicate an authSkillId", async () => {
    const first = join(root, "first");
    const second = join(root, "second");
    for (const [skillRoot, name] of [[first, "first"], [second, "second"]] as const) {
      await writeSkill(skillRoot, [name], `---
name: ${name}
metadata:
  mobilework:
    authSkillId: duplicate-auth
    requires: { env: [JWT] }
---
`);
    }

    await expect(findSkillAuthDeclaration({
      skillId: "duplicate-auth",
      roots: [first, second],
    })).rejects.toThrow("相同的 authSkillId");
  });

  test("uses only the shared installed-skill root by default", () => {
    const trustedRoot = join(root, "installed-skills");
    expect(resolveSkillDeclarationRoots({
      env: {
        MOBILEWORK_SKILLS_DIR: trustedRoot,
        MOBILE_CODER_CONFIG_DIR: join(root, "workspace-controlled-config"),
      },
    })).toEqual([resolvePath(trustedRoot)]);
  });

  test("ignores unrelated malformed YAML but reports the requested broken Skill", async () => {
    await writeSkill(root, ["bad"], "---\nmetadata: [unterminated\n---\n");
    await writeSkill(root, ["missing"], "---\nname: missing\nmetadata:\n  mobilework: {}\n---\n");
    await expect(findSkillAuthDeclaration({ skillId: "missing", roots: [root] })).resolves.toBeNull();
    await expect(findSkillAuthDeclaration({ skillId: "bad", roots: [root] })).rejects.toThrow("格式无效");
  });

  test.each(["mobileclaw", "openclaw"])("preserves the legacy %s name fallback", (source) => {
    const content = `---\nname: legacy\nmetadata:\n  ${source}:\n    requires: { env: [JWT] }\n---\n`;
    expect(parseSkillAuthDeclaration(content, join(root, "legacy", "SKILL.md"))?.authSkillId).toBe("legacy");
    expect(parseSkillAuthDeclaration(content, join(root, "different", "SKILL.md"))).toBeNull();
  });

  test("rejects oversized skill documents before parsing", async () => {
    const header = `---
name: oversized
metadata:
  mobilework:
    authSkillId: oversized
    requires: { env: [JWT] }
---
`;
    await writeSkill(root, ["oversized"], header + "x".repeat(1_000_001));
    await expect(findSkillAuthDeclaration({
      skillId: "oversized",
      roots: [root],
    })).rejects.toThrow("大小限制");
  });
});
