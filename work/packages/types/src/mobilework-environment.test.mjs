import assert from "node:assert/strict";
import test from "node:test";
import { mobileworkEnvironmentFromGateway, mobileworkGatewayMatchesEnvironment } from "./mobilework-environment.mjs";

test("known deployments reject cross-environment use without supplying a fallback URL", () => {
  for (const [origin, environment, other] of [
    ["http://172.21.159.16", "uat", "prod"],
    ["http://36.137.202.167", "prod", "uat"],
    ["https://172.16.251.159", "prod", "uat"],
  ]) {
    assert.equal(mobileworkEnvironmentFromGateway(origin), environment);
    assert.equal(mobileworkGatewayMatchesEnvironment(origin, environment), true);
    assert.equal(mobileworkGatewayMatchesEnvironment(origin, other), false);
  }
  assert.equal(mobileworkEnvironmentFromGateway("https://configured.example.test"), null);
  assert.equal(mobileworkGatewayMatchesEnvironment("https://configured.example.test", "uat"), true);
});
