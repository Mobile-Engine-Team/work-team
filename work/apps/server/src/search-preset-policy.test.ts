import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { resolve } from "node:path";

const presets = resolve(import.meta.dir, "../../desktop/resources/presets");

test("active search presets use internal freshness time without removing independent clock capabilities", async () => {
  const files = [
    "skills/dev-expert/SKILL.md", "skills/ai-ppt-generation/SKILL.md", "skills/ai-ppt-generation/SPEC.md",
    "skills/ai-ppt-generation/references/from-source.md", "skills/ai-ppt-generation/docs/html-delivery-spec.md",
    "teams/deeptrading-agent-team/AGENTS.md", "teams/deeptrading-agent-team/.opencode/agents/trading-intake.md",
    "teams/deeptrading-agent-team/.opencode/skills/deeptrading-agent-team-common/SKILL.md",
    "teams/zhengqi-visit-intel/.opencode/agents/public-web-researcher.md",
  ];
  for (const file of files) {
    const text = await readFile(resolve(presets, file), "utf8");
    expect(text).not.toMatch(/先单独完成\s*`local_time`|先\s*`local_time`\s*再|筛新闻时间前先\s*`local_time`|freshness.{0,25}必须单独先调用/);
    expect(text).toMatch(/内部取时/);
  }
  const dev = await readFile(resolve(presets, files[0]), "utf8");
  expect(dev).toContain("webfetch, local_time");
  const spec = await readFile(resolve(presets, files[2]), "utf8");
  expect(spec).toContain("仅任务另需展示当前时间时调用");
  const automation = await readFile(resolve(import.meta.dir, "../../app/src/react-app/domains/automation/automation-runner.ts"), "utf8");
  expect(automation).not.toMatch(/freshness 先单独完成 local_time/);
  expect(automation).toContain("freshness 由搜索内部取时并计算范围");
});

test("updated team versions and byte-exact resource digests remain consistent", async () => {
  const team = resolve(presets, "teams/deeptrading-agent-team");
  const expert: { version: string; package_resources: Array<{ path: string; sha256: string }> } = JSON.parse(await readFile(resolve(team, "expert.json"), "utf8"));
  expect((await readFile(resolve(team, "Skills.md"), "utf8")).match(/^version:\s*(.+)$/m)?.[1]).toBe(expert.version);
  for (const resource of expert.package_resources) {
    const bytes = await readFile(resolve(team, resource.path));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(resource.sha256);
    if (resource.path.endsWith("SKILL.md")) expect(bytes.toString("utf8").match(/^\s+version:\s*(.+)$/m)?.[1]).toBe(expert.version);
  }
});
