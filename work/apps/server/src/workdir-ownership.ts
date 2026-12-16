import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import {
  findOwnershipConflict,
  findWorkspacePathConflict,
  normalizeOwnedPath,
  normalizeWorkdirOwnershipEntries,
  type OwnershipConflict,
  type WorkspacePathConflict,
  type WorkdirOwnershipEntry,
  type WorkdirOwnershipOrigin,
} from "@openwork/mobilework-paths/workdir-ownership";
import { mobileworkWorkdirOwnershipPath } from "@openwork/mobilework-paths";

import { ApiError } from "./errors.js";

/**
 * 机器级工作目录属主账本（docs/designs/windows-multi-account-isolation.md §5）。
 *
 * 规则与文件格式的单一事实源在 @openwork/mobilework-paths/workdir-ownership
 * （桌面 legacy-claim 领取回填共用同一份）；本模块在其上提供服务端的
 * claim/assert/release/transfer 语义。账本文件在 MobileWork 根下、账号数据
 * 根之外（跨账号互斥必须看到所有账号的条目）。当前账号由桌面主进程经
 * MOBILEWORK_ACCOUNT_ID 注入（随账号根换根一起切换）；未注入（standalone
 * server / 测试）时全部操作为 no-op，保持旧版单账号行为。
 */

export type { OwnershipConflict, WorkdirOwnershipEntry, WorkdirOwnershipOrigin };
export { findOwnershipConflict, normalizeOwnedPath };

type LedgerFile = {
  version: 1;
  entries: WorkdirOwnershipEntry[];
};

const ledgerTails = new Map<string, Promise<void>>();

const EMPTY_LEDGER: LedgerFile = { version: 1, entries: [] };

function conflictApiError(path: string, conflict: WorkspacePathConflict): ApiError {
  return new ApiError(
    409,
    conflict.rule === "shared_parent" ? "workspace_shared_parent" : "workspace_owned_by_other_account",
    `Workspace path is already owned by another account (${conflict.rule}): ${path}`,
    { rule: conflict.rule, origin: conflict.entry?.origin ?? null },
  );
}

export type WorkdirOwnershipStore = {
  /** Active account id from env, empty string when running standalone. */
  accountId(): string;
  /** Read-only cross-account check; throws 409 ApiError on conflict. */
  assertClaimable(path: string): Promise<void>;
  /** assertClaimable + upsert own entry, atomically under the store's mutex. */
  claim(path: string, meta: { workspaceId?: string; origin?: WorkdirOwnershipOrigin } ): Promise<void>;
  /** Remove own entries for a path (workspace deleted). */
  release(path: string): Promise<void>;
  /** Move own entry from one path to another (workspace relocated). */
  transfer(fromPath: string, toPath: string, meta: { workspaceId?: string } ): Promise<void>;
};

export function createWorkdirOwnershipStore(
  options: { env?: NodeJS.ProcessEnv } = {},
): WorkdirOwnershipStore {
  const env = { ...(options.env ?? process.env) };

  const accountId = () => String(env.MOBILEWORK_ACCOUNT_ID ?? "").trim();
  const ledgerPath = () => mobileworkWorkdirOwnershipPath(env);
  const conflictFor = (path: string, entries: WorkdirOwnershipEntry[], owner: string) =>
    findWorkspacePathConflict(path, entries, owner, env.MOBILEWORK_WORKSPACE_STORAGE_ROOT);

  async function readLedger(): Promise<LedgerFile> {
    let entries: WorkdirOwnershipEntry[] = [];
    try {
      const parsed = JSON.parse(await readFile(ledgerPath(), "utf8")) as LedgerFile;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.entries)) {
        entries = parsed.entries;
      }
    } catch {
      // Missing / corrupt ledger = empty; first claim recreates it.
    }
    if (entries.length === 0) return { ...EMPTY_LEDGER, entries: [] };
    return {
      version: 1,
      entries: normalizeWorkdirOwnershipEntries(entries, env.MOBILEWORK_WORKSPACE_STORAGE_ROOT),
    };
  }

  async function writeLedger(ledger: LedgerFile): Promise<void> {
    const target = ledgerPath();
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    await writeFile(tmp, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
    try {
      await rename(tmp, target);
    } catch (error) {
      await rm(tmp, { force: true });
      throw error;
    }
  }

  function serialize<T>(operation: () => Promise<T>): Promise<T> {
    const key = ledgerPath();
    const result = (ledgerTails.get(key) ?? Promise.resolve()).then(operation);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    ledgerTails.set(key, settled);
    void settled.then(() => { if (ledgerTails.get(key) === settled) ledgerTails.delete(key); });
    return result;
  }

  async function upsertClaim(path: string, owner: string, meta: { workspaceId?: string; origin?: WorkdirOwnershipOrigin }): Promise<void> {
    const ledger = await readLedger();
    const normalized = normalizeOwnedPath(path);
    const conflict = conflictFor(normalized, ledger.entries, owner);
    if (conflict) throw conflictApiError(path, conflict);
    const others = ledger.entries.filter((entry) => entry.path !== normalized);
    ledger.entries = [
      ...others,
      {
        path: normalized,
        ownerAccountId: owner,
        workspaceId: meta.workspaceId,
        ...(meta.origin ? { origin: meta.origin } : {}),
        claimedAt: Date.now(),
      },
    ];
    await writeLedger(ledger);
  }

  return {
    accountId,
    assertClaimable(path) {
      const owner = accountId();
      if (!owner) return Promise.resolve();
      return serialize(async () => {
        const ledger = await readLedger();
        const conflict = conflictFor(path, ledger.entries, owner);
        if (conflict) throw conflictApiError(path, conflict);
      });
    },
    claim(path, meta) {
      const owner = accountId();
      if (!owner) return Promise.resolve();
      return serialize(() => upsertClaim(path, owner, meta));
    },
    release(path) {
      const owner = accountId();
      if (!owner) return Promise.resolve();
      return serialize(async () => {
        const ledger = await readLedger();
        const normalized = normalizeOwnedPath(path);
        const kept = ledger.entries.filter(
          (entry) => !(entry.path === normalized && entry.ownerAccountId === owner),
        );
        if (kept.length === ledger.entries.length) return;
        await writeLedger({ version: 1, entries: kept });
      });
    },
    transfer(fromPath, toPath, meta) {
      const owner = accountId();
      if (!owner) return Promise.resolve();
      return serialize(async () => {
        const ledger = await readLedger();
        const from = normalizeOwnedPath(fromPath);
        const to = normalizeOwnedPath(toPath);
        // Target must not collide with another account before we move anything.
        const conflict = conflictFor(to, ledger.entries, owner);
        if (conflict) throw conflictApiError(toPath, conflict);
        const existing = ledger.entries.find(
          (entry) => entry.path === from && entry.ownerAccountId === owner,
        );
        const rest = ledger.entries.filter(
          (entry) => !(entry.path === from && entry.ownerAccountId === owner)
            && !(entry.path === to && entry.ownerAccountId === owner),
        );
        ledger.entries = [
          ...rest,
          {
            path: to,
            ownerAccountId: owner,
            workspaceId: meta.workspaceId ?? existing?.workspaceId,
            origin: "relocate",
            claimedAt: Date.now(),
          },
        ];
        await writeLedger(ledger);
      });
    },
  };
}

/** Process-wide singleton: one embedded server per app instance owns the ledger. */
export const workdirOwnershipStore: WorkdirOwnershipStore = createWorkdirOwnershipStore();
