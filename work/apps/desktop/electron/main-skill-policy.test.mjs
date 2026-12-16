import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// handleDesktopInvoke 的技能簇 case 已拆到 ipc/skill-cases.mjs(P0d);
// 断言改读簇文件源码。uninstallSkill 之后切片以簇内 switch 的 default 收尾。
const SKILL_CASES_SOURCE = await readFile(new URL("./ipc/skill-cases.mjs", import.meta.url), "utf8");

function caseSlice(startMarker, endMarker) {
  const start = SKILL_CASES_SOURCE.indexOf(startMarker);
  const end = SKILL_CASES_SOURCE.indexOf(endMarker, start + startMarker.length);
  assert.notEqual(start, -1, `missing ${startMarker}`);
  assert.notEqual(end, -1, `missing ${endMarker}`);
  return SKILL_CASES_SOURCE.slice(start, end);
}

test("local skill reads and removals do not use the reserved-id mutation guard", () => {
  assert.doesNotMatch(
    caseSlice('case "readLocalSkill":', 'case "uninstallSkill":'),
    /internalSystemSkillMutationDenied/,
  );
  assert.doesNotMatch(
    caseSlice('case "uninstallSkill":', "default:"),
    /internalSystemSkillMutationDenied/,
  );
});
