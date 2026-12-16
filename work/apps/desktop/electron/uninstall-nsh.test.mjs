import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const nsh = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../build/installer.nsh"),
  "utf8",
);

test("NSIS uninstall reminder is an installer nsDialogs page, not an app window", () => {
  assert.match(nsh, /!macro customUnWelcomePage/);
  assert.match(nsh, /UninstPage custom un\.MwUninstallReminder/);
  assert.match(nsh, /nsDialogs::Create 1018/);
  assert.match(nsh, /卸载提醒/);
  assert.match(nsh, /同时删除全部本地用户数据（删除后不可恢复）/);
  assert.match(nsh, /\$\{NSD_CreateLabel\} 8u 28u -8u 32u/);
  assert.match(nsh, /\$\{NSD_CreateCheckbox\} 8u 70u -8u 24u/);
  assert.match(nsh, /\$\{NSD_CreateButton\} 28u 104u 84u 20u "再想想"/);
  assert.match(nsh, /\$\{NSD_CreateButton\} 124u 104u 84u 20u "确认卸载"/);
  assert.match(nsh, /再想想/);
  assert.match(nsh, /确认卸载/);
  assert.match(nsh, /\$\{un\.GetOptions\} \$0 "--updated"/);
  assert.doesNotMatch(nsh, /MessageBox MB_YESNO/);
  assert.doesNotMatch(nsh, /--mobilework-uninstall-prompt/);
  assert.doesNotMatch(nsh, /!macro customRemoveFiles/);
});

test("NSIS customUnInstall only deletes user data when the reminder checkbox was checked", () => {
  assert.match(nsh, /StrCmp \$MW_DELETE_DATA "1" 0 mw_keep_data/);
});

test("NSIS 再想想 aborts the wizard via NOTIFY_BYE_BYE instead of deferred Quit", () => {
  const start = nsh.indexOf("Function un.MwOnThinkAgain");
  assert.ok(start >= 0, "un.MwOnThinkAgain must exist");
  const end = nsh.indexOf("FunctionEnd", start);
  const body = nsh.slice(start, end);
  assert.match(body, /\$\{WM_NOTIFY_OUTER_NEXT\}/);
  assert.match(body, /\$\{NOTIFY_BYE_BYE\}/);
  assert.match(nsh, /!define WM_NOTIFY_OUTER_NEXT 0x408/);
  assert.match(nsh, /!define NOTIFY_BYE_BYE 0x78/);
  assert.doesNotMatch(body, /^\s*Quit\s*$/m);
});

test("NSIS uninstall reminder restores parent nav buttons after the custom page", () => {
  assert.match(nsh, /Function un\.MwRestoreUninstNav/);
  assert.match(nsh, /ShowWindow \$1 \$\{SW_SHOW\}/);
  assert.match(nsh, /EnableMenuItem\(i r0, i 0xF060, i 0\)/);
  const showAt = nsh.indexOf("nsDialogs::Show");
  const restoreAt = nsh.indexOf("Call un.MwRestoreUninstNav");
  assert.ok(showAt >= 0, "custom page must call nsDialogs::Show");
  assert.ok(restoreAt > showAt, "nav buttons must be restored after nsDialogs::Show returns");
});
