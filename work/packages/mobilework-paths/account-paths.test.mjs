import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  ACCOUNT_SCOPED_ENV_KEYS,
  accountScopedPathEnv,
  accountScopedPathEnvForRoot,
  applyAccountScopedPathEnv,
  mobileworkAccountRoot,
  mobileworkAccountRootUnder,
  mobileworkContextPromptsDir,
  mobileworkToolResultsDir,
  mobileworkUsersDir,
  mobileworkXdgProcessEnv,
} from "./index.mjs";

const HOME = path.join(path.sep, "home", "tester");

describe("mobileworkAccountRoot", () => {
  it("落在 users/<accountId> 下", () => {
    assert.equal(
      mobileworkAccountRoot("a1b2c3d4e5f6", HOME),
      path.join(HOME, ".mobilework", "users", "a1b2c3d4e5f6"),
    );
  });

  it("尊重 MOBILEWORK_DIR_NAME 覆盖（uat 包）", () => {
    const root = mobileworkAccountRoot("a1b2c3d4e5f6", HOME, {
      MOBILEWORK_DIR_NAME: ".mobilework-uat",
    });
    assert.equal(
      root,
      path.join(HOME, ".mobilework-uat", "users", "a1b2c3d4e5f6"),
    );
  });

  it("拒绝越界账号 id（分隔符 / 点段 / 空）", () => {
    assert.throws(() => mobileworkAccountRoot("a/b", HOME));
    assert.throws(() => mobileworkAccountRoot("..", HOME));
    assert.throws(() => mobileworkAccountRoot("", HOME));
    assert.throws(() => mobileworkAccountRoot(undefined, HOME));
  });

  it("users 目录本身等于根下 users", () => {
    assert.equal(mobileworkUsersDir(HOME), path.join(HOME, ".mobilework", "users"));
  });

  it("mobileworkAccountRootUnder + accountScopedPathEnvForRoot 与 homeDir 版同构", () => {
    const dataRoot = path.resolve(path.join(HOME, ".mobilework"));
    const resolvedHome = path.resolve(HOME);
    const under = mobileworkAccountRootUnder(dataRoot, "a1b2c3d4e5f6");
    assert.equal(under, mobileworkAccountRoot("a1b2c3d4e5f6", resolvedHome));
    assert.deepEqual(accountScopedPathEnvForRoot(under), accountScopedPathEnv("a1b2c3d4e5f6", resolvedHome));
    assert.throws(() => mobileworkAccountRootUnder(dataRoot, "../escape"));
  });
});

describe("accountScopedPathEnv", () => {
  it("键集合与 ACCOUNT_SCOPED_ENV_KEYS 完全一致（防漂移）", () => {
    const applied = accountScopedPathEnv("a1b2c3d4e5f6", HOME);
    assert.deepEqual([...ACCOUNT_SCOPED_ENV_KEYS].sort(), Object.keys(applied).sort());
  });

  it("所有值都落在账号根之下", () => {
    const root = mobileworkAccountRoot("a1b2c3d4e5f6", HOME);
    for (const [key, value] of Object.entries(accountScopedPathEnv("a1b2c3d4e5f6", HOME))) {
      assert.ok(
        value.startsWith(root + path.sep),
        `${key}=${value} 不在账号根 ${root} 之下`,
      );
    }
  });

  it("与共享根 XDG 布局同构（同一布局函数派生）", () => {
    const shared = mobileworkXdgProcessEnv(HOME);
    const account = accountScopedPathEnv("a1b2c3d4e5f6", HOME);
    const root = mobileworkAccountRoot("a1b2c3d4e5f6", HOME);
    const sharedRoot = path.join(HOME, ".mobilework");
    for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "MOBILE_CODER_CONFIG_DIR"]) {
      assert.equal(
        account[key].slice(root.length),
        shared[key].slice(sharedRoot.length),
        `${key} 的账号根布局与共享根布局不一致`,
      );
    }
  });
});

describe("引擎插件会话存储根（context-prompts / tool-results-v1）", () => {
  it("账号级 env 把两处存储指到账号根（随 users/<accountId> 分根）", () => {
    const root = mobileworkAccountRoot("a1b2c3d4e5f6", HOME);
    const applied = accountScopedPathEnv("a1b2c3d4e5f6", HOME);
    assert.equal(applied.MOBILEWORK_CONTEXT_PROMPTS_DIR, path.join(root, "context-prompts"));
    assert.equal(applied.MOBILEWORK_TOOL_RESULTS_DIR, path.join(root, "tool-results-v1"));
    assert.ok(ACCOUNT_SCOPED_ENV_KEYS.includes("MOBILEWORK_CONTEXT_PROMPTS_DIR"));
    assert.ok(ACCOUNT_SCOPED_ENV_KEYS.includes("MOBILEWORK_TOOL_RESULTS_DIR"));
  });

  it("解析器优先 env 覆盖，缺席时回落共享根（尊重 HOME / USERPROFILE / MOBILEWORK_DIR_NAME）", () => {
    assert.equal(
      mobileworkContextPromptsDir(undefined, { MOBILEWORK_CONTEXT_PROMPTS_DIR: "/acc/context-prompts" }),
      path.resolve("/acc/context-prompts"),
    );
    assert.equal(
      mobileworkContextPromptsDir(undefined, { HOME, MOBILEWORK_DIR_NAME: ".mobilework-uat" }),
      path.join(HOME, ".mobilework-uat", "context-prompts"),
    );
    assert.equal(
      mobileworkToolResultsDir(undefined, { USERPROFILE: "C:\\Users\\runtime-home" }),
      path.join("C:\\Users\\runtime-home", ".mobilework", "tool-results-v1"),
    );
    assert.equal(
      mobileworkToolResultsDir(undefined, { MOBILEWORK_TOOL_RESULTS_DIR: "/acc/tool-results-v1" }),
      path.resolve("/acc/tool-results-v1"),
    );
    // 显式 homeDir（desktop 注入 / 测试注入）忽略 env 覆盖，走共享根默认布局。
    assert.equal(
      mobileworkToolResultsDir(HOME, { MOBILEWORK_TOOL_RESULTS_DIR: "/acc/tool-results-v1" }),
      path.join(HOME, ".mobilework", "tool-results-v1"),
    );
  });
});

describe("applyAccountScopedPathEnv（换根契约）", () => {
  it("先删后设：切换账号后不残留上一个账号的任何作用域键", () => {
    const target = {};
    applyAccountScopedPathEnv(target, "aaaaaaaaaaaa", HOME);
    applyAccountScopedPathEnv(target, "bbbbbbbbbbbb", HOME);
    const rootB = mobileworkAccountRoot("bbbbbbbbbbbb", HOME);
    for (const key of ACCOUNT_SCOPED_ENV_KEYS) {
      assert.ok(target[key], `${key} 未设置`);
      assert.ok(
        !target[key].includes(path.join("users", "aaaaaaaaaaaa")),
        `${key}=${target[key]} 残留了账号 A 的根`,
      );
      assert.ok(target[key].startsWith(rootB + path.sep), `${key} 未指向账号 B 根`);
    }
  });

  it("accountId 为 null 时清空全部作用域键（登出态）", () => {
    const target = {};
    Object.assign(target, accountScopedPathEnv("aaaaaaaaaaaa", HOME));
    const applied = applyAccountScopedPathEnv(target, null, HOME);
    assert.deepEqual(applied, {});
    for (const key of ACCOUNT_SCOPED_ENV_KEYS) {
      assert.equal(target[key], undefined, `${key} 应被删除`);
    }
  });

  it("不触碰作用域之外的键", () => {
    const target = { MOBILEWORK_SESSION_PATH: "/keep/me", HOME: "/x" };
    applyAccountScopedPathEnv(target, "aaaaaaaaaaaa", HOME);
    assert.equal(target.MOBILEWORK_SESSION_PATH, "/keep/me");
    assert.equal(target.HOME, "/x");
  });
});
