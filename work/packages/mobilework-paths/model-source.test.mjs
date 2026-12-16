import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  FALLBACK_INNER_PROVIDER_IDS,
  matchInnerProviderId,
  parseProviderIdList,
  resolveInnerProviderIds,
} from "./model-source.mjs";

describe("parseProviderIdList", () => {
  it("逗号分隔、逐项 trim、丢弃空项", () => {
    assert.deepEqual(parseProviderIdList(" a , b*,,c "), ["a", "b*", "c"]);
  });

  it("非字符串与缺失返回空数组", () => {
    assert.deepEqual(parseProviderIdList(undefined), []);
    assert.deepEqual(parseProviderIdList(null), []);
    assert.deepEqual(parseProviderIdList(42), []);
  });
});

describe("resolveInnerProviderIds：env > 目录 > 兜底", () => {
  it("env 非空时整体替换目录集合（不是并集）", () => {
    assert.deepEqual(
      resolveInnerProviderIds({ envIds: ["override-*"], catalogIds: ["official-1"], fallbackIds: ["fb"] }),
      ["override-*"],
    );
  });

  it("env 为空、目录非空时用目录集合", () => {
    assert.deepEqual(
      resolveInnerProviderIds({ envIds: [], catalogIds: ["official-1", "official-2"], fallbackIds: ["fb"] }),
      ["official-1", "official-2"],
    );
  });

  it("两者都空时落兜底（目录拉空＝投影只剩兜底两个官方 provider）", () => {
    assert.deepEqual(resolveInnerProviderIds({ envIds: [], catalogIds: [], fallbackIds: ["fb"] }), ["fb"]);
  });

  it("目录集合是 Set 时同样生效（officialModelProviderIds 的返回值），不能被静默丢回兜底", () => {
    assert.deepEqual(
      resolveInnerProviderIds({
        envIds: [],
        catalogIds: new Set(["mw-auto", "moma-deepseek-v4-1-flash"]),
        fallbackIds: ["mw-auto", "moma-coding-auto"],
      }),
      ["mw-auto", "moma-deepseek-v4-1-flash"],
    );
  });

  it("未传 fallbackIds 时用内置兜底（auto 两个）", () => {
    assert.deepEqual(resolveInnerProviderIds({}), FALLBACK_INNER_PROVIDER_IDS);
  });

  it("条目逐项 trim、丢弃空项；env 全是空项视为未覆盖", () => {
    assert.deepEqual(
      resolveInnerProviderIds({ envIds: ["  ", ""], catalogIds: [" official-1 "], fallbackIds: ["fb"] }),
      ["official-1"],
    );
  });
});

describe("matchInnerProviderId：通配与精确", () => {
  const ids = ["mw-auto", "moma-coding-auto", "moma-jiutian-*"];

  it("精确命中", () => {
    assert.equal(matchInnerProviderId("mw-auto", ids), true);
  });

  it("前缀通配命中", () => {
    assert.equal(matchInnerProviderId("moma-jiutian-x1", ids), true);
  });

  it("未命中与近似前缀不误判", () => {
    assert.equal(matchInnerProviderId("moma-jiutianx", ids), false);
    assert.equal(matchInnerProviderId("official-other", ids), false);
  });

  it("判定对象为空返回 false（调用方自行决定保守取向）", () => {
    assert.equal(matchInnerProviderId("", ids), false);
    assert.equal(matchInnerProviderId("   ", ids), false);
    assert.equal(matchInnerProviderId(undefined, ids), false);
  });

  it("集合为空/缺失返回 false", () => {
    assert.equal(matchInnerProviderId("mw-auto", []), false);
    assert.equal(matchInnerProviderId("mw-auto", undefined), false);
  });

  it("接受 Set 形态的判定集合", () => {
    assert.equal(matchInnerProviderId("mw-auto", new Set(ids)), true);
  });
});
