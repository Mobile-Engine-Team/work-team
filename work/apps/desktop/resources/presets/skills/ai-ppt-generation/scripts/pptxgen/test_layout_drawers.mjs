/**
 * 回归：假 alias 会导致多名撞同一抽屉函数；P0 后须各有独立 name。
 * 运行：node scripts/pptxgen/test_layout_drawers.mjs
 */
import assert from "node:assert/strict";
import { layoutDrawerKey } from "./layouts.mjs";

const MUST_DISTINCT = [
 ["四列竖卡", "痛点墙"],
 ["大号数字", "三重收益"],
 ["纵向时间线", "清单侧栏"],
 ["矩阵网格", "痛点墙"],
 ["横向流程", "演进步骤"],
 ["开列清单", "清单侧栏"],
 ["图标加文字", "三重收益"],
 ["文本要点", "对比栏"],
 ["陈述底条", "文本要点"],
 ["横条图", "大号数字"],
 ["左墨右卡", "三重收益"],
 ["主视觉图", "左文右图"],
 ["系统图", "左墨右卡"],
 ["系统图", "矩阵网格"],
];

for (const [a, b] of MUST_DISTINCT) {
 const ka = layoutDrawerKey(a);
 const kb = layoutDrawerKey(b);
 assert.notEqual(
 ka,
 kb,
 `期望「${a}」与「${b}」为不同抽屉，实际都是 ${ka}`,
 );
}

const REAL = [
 "左文右图",
 "演进步骤",
 "对比栏",
 "三重收益",
 "痛点墙",
 "图文特写",
 "清单侧栏",
 "数据表格",
 "大号数字",
 "四列竖卡",
 "纵向时间线",
 "矩阵网格",
 "横向流程",
 "开列清单",
 "图标加文字",
 "文本要点",
 "陈述底条",
 "横条图",
 "左墨右卡",
 "主视觉图",
 "系统图",
];
const keys = REAL.map((m) => layoutDrawerKey(m));
const uniq = new Set(keys);
assert.equal(
 uniq.size,
 REAL.length,
 `真抽屉应 ${REAL.length} 个独立实现，实际 ${uniq.size}：${[...uniq].join(",")}`,
);

console.log("ok test_layout_drawers", REAL.length, "distinct drawers");
