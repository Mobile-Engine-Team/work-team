import assert from "node:assert/strict";
import test from "node:test";

import {
  bumpVersionState,
  formatBuildId,
  formatProductVersion,
  nextReleaseSequence,
  parseProductVersion,
  parseReleaseTag,
  resolveCustomReleaseSequence,
  snapshotFromProductVersion,
  snapshotFromState,
  toSemverVersion,
} from "./mobilework-version.mjs";

const INITIAL_STATE = { major: 1, minor: 0, patch: 1, releaseSequence: 0 };

test("首次版本 MW-V1.0.1，对内 semver 为 1.0.1", () => {
  assert.equal(formatProductVersion(INITIAL_STATE), "MW-V1.0.1");
  assert.equal(toSemverVersion(INITIAL_STATE), "1.0.1");
  assert.deepEqual(parseProductVersion("MW-V1.0.1"), {
    productVersion: "MW-V1.0.1",
    semverVersion: "1.0.1",
    state: INITIAL_STATE,
  });
});

test("fix → z+1", () => {
  const next = bumpVersionState(INITIAL_STATE, "fix");
  assert.equal(next.productVersion, "MW-V1.0.2");
  assert.equal(next.semverVersion, "1.0.2");
  assert.equal(next.state.releaseSequence, 1);
});

test("minor → y+1 且 z 归零", () => {
  const next = bumpVersionState(INITIAL_STATE, "minor");
  assert.equal(next.productVersion, "MW-V1.1.0");
  assert.equal(next.semverVersion, "1.1.0");
  assert.equal(next.state.releaseSequence, 1);

  const fromPatch = bumpVersionState(
    { major: 1, minor: 2, patch: 9, releaseSequence: 7 },
    "minor",
  );
  assert.equal(fromPatch.productVersion, "MW-V1.3.0");
});

test("major → x+1 且 y、z 归零", () => {
  const next = bumpVersionState({ major: 1, minor: 2, patch: 9, releaseSequence: 7 }, "major");
  assert.equal(next.productVersion, "MW-V2.0.0");
  assert.equal(next.semverVersion, "2.0.0");
  assert.equal(next.state.releaseSequence, 8);
});

test("所有 bump 模式都按当前序号 +1", () => {
  const base = snapshotFromProductVersion("MW-V1.0.1", 31).state;
  assert.equal(nextReleaseSequence(base), 32);
  for (const mode of ["fix", "major", "minor"]) {
    const next = bumpVersionState(base, mode);
    assert.equal(next.state.releaseSequence, 32, mode);
  }
});

test("snapshotFromProductVersion：按版本号解析，releaseSequence 可显式指定", () => {
  assert.equal(snapshotFromProductVersion("MW-V1.0.5").semverVersion, "1.0.5");
  assert.equal(snapshotFromProductVersion("MW-V1.0.5").state.releaseSequence, 0);
  assert.equal(snapshotFromProductVersion("MW-V1.0.5", 7).state.releaseSequence, 7);

  // 兼容 V / 裸 x.y.z 输入，但输出统一为 MW-V 前缀。
  for (const value of ["V1.0.5", "1.0.5", "  MW-V1.0.5  "]) {
    assert.equal(snapshotFromProductVersion(value).productVersion, "MW-V1.0.5");
  }
});

test("非法版本号抛错", () => {
  for (const value of ["", "1.0", "JZA-MW-2026.01.02", "MW-V1.0.1-0803fix"]) {
    assert.throws(() => parseProductVersion(value), /Invalid product version/);
  }
});

test("resolveCustomReleaseSequence：默认 +1，显式值必须大于当前", () => {
  const base = snapshotFromProductVersion("MW-V1.0.1", 31).state;
  assert.equal(resolveCustomReleaseSequence(base, undefined), 32);
  assert.equal(resolveCustomReleaseSequence(base, ""), 32);
  assert.equal(resolveCustomReleaseSequence(base, "40"), 40);
  assert.equal(resolveCustomReleaseSequence(base, 40), 40);

  assert.throws(() => resolveCustomReleaseSequence(base, "31"), /大于当前 31/);
  assert.throws(() => resolveCustomReleaseSequence(base, "0"), /大于当前 31/);
  assert.throws(() => resolveCustomReleaseSequence(base, "abc"), /大于当前 31/);
  assert.throws(() => resolveCustomReleaseSequence(base, "32.5"), /大于当前 31/);
});

test("parse product version and release tag", () => {
  const parsed = parseProductVersion("MW-V2.3.4");
  assert.equal(parsed.productVersion, "MW-V2.3.4");

  const tag = parseReleaseTag("release/MW-V1.0.1-20260805143022-abc1234");
  assert.equal(tag.productVersion, "MW-V1.0.1");
  assert.equal(formatBuildId(tag.productVersion, "abc1234"), "MW-V1.0.1+abc1234");
});

test("snapshotFromState 统一输出双轨版本", () => {
  const snapshot = snapshotFromState({ major: 2, minor: 3, patch: 4, releaseSequence: 9 });
  assert.equal(snapshot.productVersion, "MW-V2.3.4");
  assert.equal(snapshot.semverVersion, "2.3.4");
  assert.equal(snapshot.state.releaseSequence, 9);
});
