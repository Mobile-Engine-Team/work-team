/** session.metadata 里标记内部会话的键。 */
export declare const INTERNAL_SESSION_METADATA_KEY: "mobilework.internal";

/**
 * 创建内部会话时随 `session.create` 携带「复用该会话目录」的请求头（值为来源
 * 会话 id）。只有内部会话允许设置它——服务端按 metadata 复核，见
 * allowsSessionDirectoryReuse。
 */
export declare const SESSION_DIRECTORY_SOURCE_HEADER: "x-mw-session-directory-source";

/** 内部会话种类。新增种类时在此扩展。 */
export type InternalSessionKind = "memory" | "knowledge-ingest";

/** 创建内部会话时写入 session.metadata 的标记对象。 */
export declare function internalSessionMetadata(kind: InternalSessionKind): Record<string, unknown>;

/** 从 session.metadata 读出内部会话种类；非内部会话返回 null。 */
export declare function sessionInternalKind(metadata: unknown): InternalSessionKind | null;

/** 该 session.metadata 是否属于指定种类的内部会话。 */
export declare function isInternalSession(metadata: unknown, kind: InternalSessionKind): boolean;

/**
 * 该 session.metadata 是否允许复用来源会话目录：只有程序生成的内部会话可以。
 * 判据是持久化的 metadata，不是请求头。
 */
export declare function allowsSessionDirectoryReuse(metadata: unknown): boolean;
