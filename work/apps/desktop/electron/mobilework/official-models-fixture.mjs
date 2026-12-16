// Synthetic catalog used by model migration tests; no production credentials.
export const officialModelsFixture = [
  ['BEARER_TOKEN', 'moma/coding-auto', 125000, 32000],
  ['BEARER_TOKEN', 'jiutian-lan-35b', 65536, 8192],
  ['BEARER_TOKEN', 'jiutian-lan-236b', 65536, 8192],
  ['BEARER_TOKEN', 'moma/dsv4', 256000, 32000],
  ['BEARER_TOKEN', 'moma/glm52-w4a8', 200000, 32000],
  ['PANZHI', 'glm-5', 200704, 32768],
  ['PANZHI', 'dsv4', 132000, 32000],
  ['PANZHI', 'GLM5.2-W4A8', 204800, 32768],
].map(([authType, modelName, inputTokens, outputTokens]) => ({
  authType, modelName, inputTokens, outputTokens,
  appId: `test-app-${modelName}`, appKey: `test-key-${modelName}`,
  supportImageInput: false, isVip: false, status: 1,
}));
