import { describe, expect, test } from "bun:test";

import {
  INTERNAL_SESSION_METADATA_KEY,
  SESSION_DIRECTORY_SOURCE_HEADER,
  allowsSessionDirectoryReuse,
  internalSessionMetadata,
  isInternalSession,
  sessionInternalKind,
} from "./internal-session";

describe("internalSessionMetadata / sessionInternalKind", () => {
  test("构造的标记能被读回同一种类", () => {
    const metadata = internalSessionMetadata("memory");
    expect(metadata[INTERNAL_SESSION_METADATA_KEY]).toBe("memory");
    expect(sessionInternalKind(metadata)).toBe("memory");
    expect(isInternalSession(metadata, "memory")).toBe(true);
  });

  // server 侧 KNOWLEDGE_INGEST_SESSION_METADATA（knowledge-conversion-service.ts）
  // 有意识地镜像这个字面量（进程边界，import 不了本包），两侧测试钉同一字面值。
  test("knowledge-ingest 标记的 wire 字面量（与 server 侧镜像一致）", () => {
    const metadata = internalSessionMetadata("knowledge-ingest");
    expect(metadata).toEqual({ "mobilework.internal": "knowledge-ingest" });
    expect(sessionInternalKind(metadata)).toBe("knowledge-ingest");
    expect(isInternalSession(metadata, "knowledge-ingest")).toBe(true);
    // 侧栏隐藏只认 memory：knowledge-ingest 不得被当成 memory。
    expect(isInternalSession(metadata, "memory")).toBe(false);
  });

  test("普通会话 metadata（无标记键）→ 非内部会话", () => {
    expect(sessionInternalKind({})).toBe(null);
    expect(sessionInternalKind({ "mobilework.other": "memory" })).toBe(null);
    expect(isInternalSession({}, "memory")).toBe(false);
  });

  test("空值 / 非对象 → 非内部会话", () => {
    expect(sessionInternalKind(undefined)).toBe(null);
    expect(sessionInternalKind(null)).toBe(null);
    expect(sessionInternalKind("memory")).toBe(null);
    expect(sessionInternalKind(42)).toBe(null);
    expect(isInternalSession(undefined, "memory")).toBe(false);
  });

  test("标记键的值类型不对 → 非内部会话", () => {
    expect(sessionInternalKind({ [INTERNAL_SESSION_METADATA_KEY]: 1 })).toBe(null);
    expect(sessionInternalKind({ [INTERNAL_SESSION_METADATA_KEY]: "Memory" })).toBe(null);
    expect(sessionInternalKind({ [INTERNAL_SESSION_METADATA_KEY]: "memory " })).toBe(null);
  });
});

describe("会话目录复用闸门（内部会话专属）", () => {
  test("只有内部会话（memory / knowledge-ingest）允许复用来源会话目录", () => {
    expect(allowsSessionDirectoryReuse(internalSessionMetadata("memory"))).toBe(true);
    expect(allowsSessionDirectoryReuse(internalSessionMetadata("knowledge-ingest"))).toBe(true);
    // 普通会话即使带别的 metadata 也不行 —— 否则两个用户可见会话会共用一个产物目录。
    expect(allowsSessionDirectoryReuse({})).toBe(false);
    expect(allowsSessionDirectoryReuse({ title: "x" })).toBe(false);
    expect(allowsSessionDirectoryReuse({ [INTERNAL_SESSION_METADATA_KEY]: "unknown-kind" })).toBe(false);
    expect(allowsSessionDirectoryReuse(undefined)).toBe(false);
    expect(allowsSessionDirectoryReuse(null)).toBe(false);
  });

  test("目录来源头的 wire 字面量（服务端与渲染层两侧钉同一字面值）", () => {
    expect(SESSION_DIRECTORY_SOURCE_HEADER).toBe("x-mw-session-directory-source");
  });
});
