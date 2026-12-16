import { expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { contextUsageQueryOptions, lastContextUsage } from "./context-usage-cache";
import type { ContextUsage } from "../../auth/mobilework-client";
const usage: ContextUsage = { used: 120, capacity: 200, source: "usage", messageId: "a", breakdown: [] };

test("压缩刷新空结果与异常保留有效值，成功估算和真实用量可更新", async () => {
  const client = new QueryClient();
  try {
    const options = (key: string, read: () => Promise<ContextUsage | null>) => contextUsageQueryOptions(client, "w", "s", key, read);
    await client.fetchQuery(options("before", async () => usage));
    expect(await client.fetchQuery(options("auto", async () => null))).toEqual(usage);
    const failed = options("failed", async () => { throw new Error("offline"); });
    await expect(client.fetchQuery(failed)).rejects.toThrow("offline");
    expect(client.getQueryData<ContextUsage>(failed.queryKey)).toEqual(usage);
    const compacted: ContextUsage = { ...usage, used: 30, source: "compaction" };
    expect(await client.fetchQuery(options("completed", async () => compacted))).toEqual(compacted);
    expect(await client.fetchQuery(options("next", async () => ({ ...usage, used: 35 })))).toEqual({ ...usage, used: 35 });
  } finally { client.clear(); }
});

test.each(["manual", "auto"])("%s 压缩冻结读取仍保留读数，旧查询回收后当前入口不消失", async (reason) => {
  const client = new QueryClient();
  try {
    const before = contextUsageQueryOptions(client, "w", "s", "before", async () => usage);
    await client.fetchQuery(before);
    let reads = 0;
    const observer = new QueryObserver(client, { ...contextUsageQueryOptions(client, "w", "s", reason, async () => { reads++; return null; }), enabled: false });
    const unsubscribe = observer.subscribe(() => {});
    client.removeQueries({ queryKey: before.queryKey, exact: true });
    expect(observer.getCurrentResult().data).toEqual(usage);
    expect(reads).toBe(0);
    unsubscribe(); observer.destroy();
  } finally { client.clear(); }
});

test("会话及工作区隔离，从未有数据的会话不伪造数值", async () => {
  const client = new QueryClient();
  try {
    await client.fetchQuery(contextUsageQueryOptions(client, "w", "a", "1", async () => usage));
    expect(lastContextUsage(client, "w", "b")).toBeUndefined();
    expect(lastContextUsage(client, "other", "a")).toBeUndefined();
    expect(await client.fetchQuery(contextUsageQueryOptions(client, "w", "b", "1", async () => null))).toBeNull();
    expect(lastContextUsage(client, "w", "a")).toEqual(usage);
  } finally { client.clear(); }
});
