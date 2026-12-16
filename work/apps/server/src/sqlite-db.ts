// 与 node:sqlite 的 SQLInputValue 对齐;bun:sqlite 的绑定类型是其超集。
type SqliteBindValue = null | number | bigint | string | Uint8Array;

type SqliteStatement = {
  finalize?: () => void;
  get: (...params: SqliteBindValue[]) => unknown;
  all: (...params: SqliteBindValue[]) => unknown[];
  run: (...params: SqliteBindValue[]) => void;
};

export type SqliteDb = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  transaction: <T>(fn: () => T) => () => T;
  close: () => void;
};

type SqliteOpenOptions = { readonly?: boolean };

type OpenSqliteDb = (path: string, options?: SqliteOpenOptions) => SqliteDb;

let sqliteOpenPromise: Promise<OpenSqliteDb> | null = null;

// apps/server 同时跑在两种进程里:独立 Bun 运行时(bun:sqlite)与 Electron 主进程内嵌
// Node(node:sqlite,与 runtime-opencode-config-store.ts 的既有约定一致)。Electron 的
// Node ESM loader 不认识 bun: scheme,静态 import 会让引擎启动直接失败,所以驱动必须
// 在首次使用时按运行时动态加载。
function loadSqliteOpen(): Promise<OpenSqliteDb> {
  if (!sqliteOpenPromise) {
    sqliteOpenPromise = (async (): Promise<OpenSqliteDb> => {
      if (typeof process.versions.bun === "string") {
        const { Database } = await import("bun:sqlite");
        return (path, options) => {
          // bun:sqlite 显式传 { readonly: false } 会缺 READWRITE 旗标报 SQLITE_MISUSE,
          // 只在只读场景传选项。
          const db = options?.readonly === true ? new Database(path, { readonly: true }) : new Database(path);
          return {
            exec: (sql) => db.exec(sql),
            prepare: (sql) => db.prepare(sql),
            transaction: (fn) => db.transaction(fn),
            close: () => db.close(),
          };
        };
      }
      const { DatabaseSync } = await import("node:sqlite");
      return (path, options) => {
        const db = new DatabaseSync(path, { readOnly: options?.readonly === true });
        return {
          exec: (sql) => db.exec(sql),
          prepare: (sql) => db.prepare(sql),
          // node:sqlite 没有 bun:sqlite 的 transaction() 助手,用 BEGIN/COMMIT/ROLLBACK 对齐语义。
          transaction: (fn) => () => {
            db.exec("BEGIN");
            try {
              const result = fn();
              db.exec("COMMIT");
              return result;
            } catch (error) {
              db.exec("ROLLBACK");
              throw error;
            }
          },
          close: () => db.close(),
        };
      };
    })();
  }
  return sqliteOpenPromise;
}

export async function openSqliteDb(path: string, options?: SqliteOpenOptions): Promise<SqliteDb> {
  const open = await loadSqliteOpen();
  return open(path, options);
}
