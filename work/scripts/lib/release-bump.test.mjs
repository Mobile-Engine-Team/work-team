import assert from "node:assert/strict";
import test from "node:test";

import { askCustomProductVersion, parseCustomProductVersion } from "./release-bump.mjs";
import { snapshotFromProductVersion } from "./mobilework-version.mjs";

/** 与仓库现场一致：MW-V1.0.1，releaseSequence 31。 */
const current = snapshotFromProductVersion("MW-V1.0.1", 31);

const ok = (input, base = current) => {
  const result = parseCustomProductVersion(input, base);
  assert.equal(result.ok, true, `expected ${input} to parse: ${result.ok ? "" : result.reason}`);
  return result.snapshot;
};

const rejected = (input, base = current) => {
  const result = parseCustomProductVersion(input, base);
  assert.equal(result.ok, false, `expected ${input} to be rejected`);
  return result.reason;
};

test("接受 MW-Vx.y.z", () => {
  assert.equal(ok("MW-V1.0.5").productVersion, "MW-V1.0.5");
  assert.equal(ok("MW-V2.3.4").productVersion, "MW-V2.3.4");
});

test("缺前缀自动补，首尾空白忽略", () => {
  assert.equal(ok("1.0.5").productVersion, "MW-V1.0.5");
  assert.equal(ok("V1.0.5").productVersion, "MW-V1.0.5");
  assert.equal(ok("  MW-V1.0.5  ").productVersion, "MW-V1.0.5");
});

test("custom 的 releaseSequence 默认当前 +1，不从 0 重新起算", () => {
  assert.equal(ok("MW-V1.0.5").state.releaseSequence, 32);
  assert.equal(ok("MW-V1.0.5").semverVersion, "1.0.5");
});

test("custom 回退到更早版本时序号依然递增", () => {
  // 发错版本后回退：版本号变旧，但新包的 versionCode 必须还能排到旧包之上。
  const reverted = ok("MW-V0.9.0");
  assert.equal(reverted.productVersion, "MW-V0.9.0");
  assert.equal(reverted.state.releaseSequence, 32);
});

test("custom 的序号基数跟着当前版本走", () => {
  const fresh = snapshotFromProductVersion("MW-V1.0.1", 0);
  assert.equal(ok("MW-V1.1.0", fresh).state.releaseSequence, 1);
});

test("格式不对的输入被拒绝", () => {
  const inputs = [
    "",
    "   ",
    "1.0",
    "MW-V1.0.1-0803fix",
    "JZA-MW-2026.01.02",
    "MW-V1.0.-1",
    "V1.0.1.1",
    "随便写",
  ];
  for (const input of inputs) {
    rejected(input);
  }
});

test("custom 交互：序号默认当前 +1，直接回车沿用", async () => {
  const answers = ["MW-V1.1.0", ""];
  const target = await askCustomProductVersion({
    current,
    ask: async () => answers.shift() ?? "",
    log: () => {},
  });
  assert.equal(target.productVersion, "MW-V1.1.0");
  assert.equal(target.state.releaseSequence, 32);
  assert.equal(target.semverVersion, "1.1.0");
});

test("custom 交互：可输入更大的序号覆盖默认值，非法/不大于当前的值要求重输", async () => {
  const answers = ["MW-V1.0.5", "abc", "20", "40"];
  const prompts = [];
  const target = await askCustomProductVersion({
    current,
    ask: async (question) => {
      prompts.push(question);
      return answers.shift() ?? "";
    },
    log: () => {},
  });
  assert.equal(target.state.releaseSequence, 40);
  assert.equal(target.semverVersion, "1.0.5");
  assert.equal(prompts.filter((question) => question.includes("序号")).length, 3);
});

test("custom 交互：序号连续无效则放弃（返回 null，不写任何东西）", async () => {
  const answers = ["MW-V1.1.0", "0", "1", "31"];
  const target = await askCustomProductVersion({
    current,
    ask: async () => answers.shift() ?? "",
    log: () => {},
  });
  assert.equal(target, null);
});
