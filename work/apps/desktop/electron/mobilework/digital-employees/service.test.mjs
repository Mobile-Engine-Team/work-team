import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { assetsDownloadProgress } from "./service.mjs";

describe("digital employee summon progress", () => {
  it("skips progress without a request id or sender", () => {
    const sender = { send() {} };
    assert.equal(assetsDownloadProgress("", sender), undefined);
    assert.equal(assetsDownloadProgress("request-1", null), undefined);
    assert.doesNotThrow(() => assetsDownloadProgress("", sender)?.(100));
  });

  it("sends a correlated completion event", () => {
    const events = [];
    const onProgress = assetsDownloadProgress(" request-1 ", {
      send(channel, payload) { events.push({ channel, payload }); },
    });

    onProgress(100);
    assert.deepEqual(events, [{
      channel: "digitalEmployee:summon-progress",
      payload: { requestId: "request-1", progress: 100 },
    }]);
  });
});
