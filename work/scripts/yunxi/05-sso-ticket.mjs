// 05 - OA 单点 Ticket GET /sso/js/ticket?target=X
// 对系统编码表逐个调用，逐个 PASS/FAIL + ticket 长度。
// 用法：node scripts/yunxi/05-sso-ticket.mjs [target1 target2 ...]
import { get, printResult, requireToken, sleep } from "./lib.mjs";

const DEFAULT_TARGETS = [
  "rms-requirement",
  "itcloud",
  "calendar",
  "imeet",
  "shuttle",
  "miaoyi",
  "b2bjoy",
  "mail",
  "hqtodo",
  "portal",
];

const targets = process.argv.slice(2).filter((a) => !a.startsWith("-"));
const list = targets.length ? targets : DEFAULT_TARGETS;
const token = requireToken();

let pass = 0,
  fail = 0;
for (const target of list) {
  const res = await get("/sso/js/ticket", { token, query: { target } });
  const ticketLen = res.json?.code === 200 ? String(res.json.data ?? "").length : undefined;
  const code = printResult(`sso ticket target=${target}`, res, [
    ["ticket 长度", ticketLen],
  ]);
  if (code === 200) pass++;
  else fail++;
  await sleep(100);
}
console.log(`\n汇总: ${pass} PASS / ${fail} FAIL（共 ${list.length} 个 target）`);
process.exit(fail === 0 ? 0 : 1);
