import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  OFFICIAL_PROVIDERS_SCHEMA,
  officialModelProviderIds,
  parseOfficialProvidersFile,
  serializeOfficialProvidersFile,
} from "./constants.mjs";

describe("official model provider ids", () => {
  it("keeps only builtin official-remote providers, regardless of id shape", () => {
    assert.deepEqual(
      [...officialModelProviderIds([
        { id: "custom-name", builtin: true, officialRemote: true },
        { id: "moma-auto", builtin: false, officialRemote: true },
        { id: "juzhi-other", builtin: true },
        { id: "juzhi-dsv4", builtin: true, officialRemote: true },
      ])],
      ["custom-name", "juzhi-dsv4"],
    );
  });

  it("excludes user-added models even when they carry gateway auth", () => {
    assert.deepEqual(
      [...officialModelProviderIds([
        { id: "mw-auto", builtin: true, officialRemote: true },
        { id: "user-gateway-model", builtin: false },
      ])],
      ["mw-auto"],
    );
  });

  it("degrades to an empty set for unusable input", () => {
    assert.deepEqual([...officialModelProviderIds(undefined)], []);
    assert.deepEqual([...officialModelProviderIds(null)], []);
    assert.deepEqual([...officialModelProviderIds([{ id: "   ", builtin: true, officialRemote: true }])], []);
  });
});

describe("official providers handoff file", () => {
  it("round-trips the ids it serialized", () => {
    const raw = serializeOfficialProvidersFile(["mw-auto", "juzhi-dsv4"], "2026-09-10T00:00:00.000Z");
    assert.equal(JSON.parse(raw).schema, OFFICIAL_PROVIDERS_SCHEMA);
    assert.deepEqual(parseOfficialProvidersFile(raw), ["mw-auto", "juzhi-dsv4"]);
  });

  it("keeps an empty id list distinct from an unusable file", () => {
    assert.deepEqual(parseOfficialProvidersFile(serializeOfficialProvidersFile([], "2026-09-10T00:00:00.000Z")), []);
  });

  it("rejects malformed content instead of reading it as 'no official models'", () => {
    assert.equal(parseOfficialProvidersFile("not json"), null);
    assert.equal(parseOfficialProvidersFile(""), null);
    assert.equal(parseOfficialProvidersFile("null"), null);
    assert.equal(parseOfficialProvidersFile(JSON.stringify({ ids: ["mw-auto"] })), null);
    assert.equal(
      parseOfficialProvidersFile(JSON.stringify({ schema: OFFICIAL_PROVIDERS_SCHEMA + 1, ids: ["mw-auto"] })),
      null,
    );
    assert.equal(parseOfficialProvidersFile(JSON.stringify({ schema: OFFICIAL_PROVIDERS_SCHEMA, ids: "mw-auto" })), null);
  });

  it("drops blank entries without failing the whole file", () => {
    const raw = JSON.stringify({ schema: OFFICIAL_PROVIDERS_SCHEMA, ids: ["mw-auto", "  ", null] });
    assert.deepEqual(parseOfficialProvidersFile(raw), ["mw-auto"]);
  });
});
