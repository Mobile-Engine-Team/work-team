// 显式诊断：从当前登录身份获取云端密钥，固定 11 次搜索和最多 3 次原文读取，不重试。
// 服务端构建后执行：node scripts/verify-search-360.mjs --output <new.json> --run-rolling-matrix
// 默认使用 UAT；需要验证生产时显式设置 MOBILEWORK_ENV=prod。
import { writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { search360 } from '../apps/server/dist/search-360-adapter.js';
import { SEARCH_POLICY } from '../packages/types/src/search-contract.mjs';
import { readCurrentIdentity } from '../packages/mobilework-auth/src/identity.mjs';
import { createSearchCredentials } from '../apps/desktop/electron/mobilework/search-credentials.mjs';
import { cloudConfigResolveUrl } from '../apps/desktop/electron/mobilework/endpoints.mjs';
const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
if (!args.includes('--run-rolling-matrix') || !args.includes('--output')) throw new Error('Explicit --output and --run-rolling-matrix required');
const credentials = createSearchCredentials({
  env: {}, getGeneration: () => 1,
  tokenResolver: async () => (await readCurrentIdentity({ expiryValidation: 'online' })).token,
  resolveUrl: () => cloudConfigResolveUrl(),
});
const apiKey = await credentials.resolveApiKey();
if (!apiKey) throw new Error('Cloud search credential unavailable; sign in to the selected environment first');
const config = { ...SEARCH_POLICY, apiKey };
const cutoff = new Date();
const localMidnight = new Date(cutoff); localMidnight.setHours(0, 0, 0, 0);
const timeRange = { start: localMidnight.toISOString(), end: cutoff.toISOString() };
const cases = [{ query: '人工智能', scope: 'web', count: 10, day: null }, { query: '人工智能', scope: 'news', count: 10, day: null }];
for (const query of ['人工智能', '科技', '国内新闻']) for (const day of [null, 1]) cases.push({ query, scope: 'news', count: 20, day });
for (const day of [2, 7, 8]) cases.push({ query: '人工智能', scope: 'news', count: 20, day });
const report = { version: 1, fixedCutoff: cutoff.toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, timeRange, searchRequestBudget: 11, sourceRequestBudget: 3, releasePolicyChanged: false, credentialSource: 'cloud', cases: [], sources: [], recall: [] };
const save = () => writeFile(option('--output'), JSON.stringify(report, null, 2) + '\n', { flag: 'w' });
// Refuse overwriting earlier evidence.
await writeFile(option('--output'), JSON.stringify(report), { flag: 'wx' });
for (const entry of cases) {
  const started = Date.now(); const sid = randomUUID();
  try {
    const input = { query: entry.query, scope: entry.scope, count: entry.count, ...(entry.day ? { timeRange } : {}) };
    const candidate = entry.day ? { mode: 'rolling_days', count: entry.count, freshDay: entry.day } : { mode: 'none', count: entry.count };
    const { result, diagnostics } = await search360(input, config, candidate, sid, started, AbortSignal.timeout(20_000));
    report.cases.push({ ...entry, ok: true, durationMs: Date.now() - started, diagnostics, result });
    console.log(`search ${report.cases.length}/11: ${entry.scope} day=${entry.day ?? 'none'} candidates=${result.candidateCount} returned=${result.returnedCount}`);
  } catch (error) {
    report.cases.push({ ...entry, ok: false, sid, durationMs: Date.now() - started, code: typeof error?.code === 'string' && /^SEARCH_/.test(error.code) ? error.code : 'SEARCH_NETWORK_FAILED' });
    console.log(`search ${report.cases.length}/11: failed`);
  }
  await save();
}
for (const query of ['人工智能', '科技', '国内新闻']) {
  const base = report.cases.find(c => c.query === query && c.count === 20 && c.day === null && c.scope === 'news');
  const rolling = report.cases.find(c => c.query === query && c.day === 1);
  const baselineUrls = (base?.result?.results ?? []).filter(r => r.publishedAt && Date.parse(r.publishedAt) >= Date.parse(timeRange.start) && Date.parse(r.publishedAt) <= Date.parse(timeRange.end)).map(r => r.url);
  const returned = new Set((rolling?.result?.results ?? []).map(r => r.url));
  report.recall.push({ query, baselineInRange: baselineUrls.length, missingFromRolling: baselineUrls.filter(url => !returned.has(url)), coverage: 'limited', missingReason: 'unknown' });
}
const sources = [...new Map(report.cases.filter(c => c.day === 1).flatMap(c => c.result?.results ?? []).map(r => [r.url, r])).values()].slice(0, 3);
for (const source of sources) {
  try {
    const response = await fetch(source.url, { signal: AbortSignal.timeout(20_000), redirect: 'follow' });
    const html = await response.text();
    const dates = [...html.matchAll(/(?:datePublished|publish(?:ed)?[_-]?(?:time|date)|article:published_time)[\s\S]{0,120}?((?:20\d{2})[-/]\d{1,2}[-/]\d{1,2}(?:[T ][\d:.+-]+Z?)?)/gi)].map(m => m[1]).slice(0, 8);
    report.sources.push({ url: source.url, providerPublishedAt: source.publishedAt, httpStatus: response.status, observedPageDateStrings: dates, status: response.ok && dates.length ? 'requires_comparison' : 'unverified' });
  } catch { report.sources.push({ url: source.url, providerPublishedAt: source.publishedAt, status: 'unverified', reason: 'source_read_failed' }); }
  await save();
}
await save();
console.log('Fixed matrix complete. Release policy remains unverified; inspect recall and original-page evidence.');
