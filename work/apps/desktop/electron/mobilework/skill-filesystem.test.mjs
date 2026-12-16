import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readdir, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import {
  installSkillDirectory,
  removeWithRetry,
  renameWithRetry,
  skillIdFromDestination,
  SKILL_LOCKED_MESSAGE,
  SkillInstallError,
  SkillLockedError,
  toSkillInstallError,
} from "./skill-filesystem.mjs";

const skillContent = (body) => `---\nname: my-skill\ndescription: Test skill\n---\n${body}`;

describe("skill install result identity", () => {
  it("extracts only the skill id from POSIX and Windows destinations", () => {
    assert.equal(skillIdFromDestination("/Users/demo/.mobilework/skills/my-skill"), "my-skill");
    assert.equal(skillIdFromDestination("C:\\Users\\demo\\.mobilework\\skills\\my-skill"), "my-skill");
    assert.equal(skillIdFromDestination("C:\\Users\\demo\\.mobilework\\skills\\my-skill\\SKILL.md"), "my-skill");
  });

  it("maps invalid names to a path-free structured error", () => {
    const result = toSkillInstallError(
      new Error("skill name must be kebab-case: C:\\Users\\demo\\Bad Skill"),
    );
    assert.deepEqual(result, {
      ok: false,
      errorCode: "invalid_skill",
      error: "技能名称需为小写字母、数字或连字符（kebab-case，如 my-skill）。",
      errorId: "skillInvalid",
      code: "MW205010906",
      causeCode: "invalid_skill",
      retryable: false,
      action: "CHECK_INPUT",
    });
    assert.doesNotMatch(result.error, /[A-Z]:\\|\/Users\//);
  });

  it("passes through the concrete preflight rejection reason for invalid skills", () => {
    const reason = "技能描述（description）超过 1024 字符上限（当前 1060 字符），请精简后再导入。";
    const error = new SkillInstallError("preflight-failed", reason);
    error.userFacing = true;
    const result = toSkillInstallError(error, "some-skill");
    assert.equal(result.errorCode, "invalid_skill");
    assert.equal(result.error, reason);
    assert.equal(result.id, "some-skill");
  });

  it("keeps the generic invalid-skill message for internal preflight failures", () => {
    const result = toSkillInstallError(
      new SkillInstallError("preflight-failed", "Missing required skill file references/x.md: ENOENT /var/tmp/x"),
    );
    assert.equal(result.errorCode, "invalid_skill");
    assert.equal(result.error, "技能内容无效，请检查 SKILL.md 和技能目录后重试。");
    assert.doesNotMatch(result.error, /\/var\//);
  });
});

function eperm() {
  return Object.assign(new Error("EPERM: operation not permitted, rename"), { code: "EPERM" });
}

describe("renameWithRetry", () => {
  it("retries transient EPERM (Windows watcher/AV lock) until the rename succeeds", async () => {
    let calls = 0;
    await renameWithRetry(
      {
        rename: async () => {
          calls += 1;
          if (calls < 3) throw eperm();
        },
      },
      "from",
      "to",
      10,
    );
    assert.equal(calls, 3);
  });

  it("degrades to a friendly SkillLockedError once retries are exhausted", async () => {
    let calls = 0;
    await assert.rejects(
      renameWithRetry(
        {
          rename: async () => {
            calls += 1;
            throw eperm();
          },
        },
        "from",
        "to",
        3,
      ),
      (error) =>
        error instanceof SkillLockedError
        && error.code === "locked"
        && error.message === SKILL_LOCKED_MESSAGE,
    );
    assert.equal(calls, 3);
  });

  it("does not retry a non-transient error", async () => {
    let calls = 0;
    await assert.rejects(
      renameWithRetry(
        {
          rename: async () => {
            calls += 1;
            throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          },
        },
        "from",
        "to",
        10,
      ),
      (error) => /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT",
    );
    assert.equal(calls, 1);
  });
});

describe("removeWithRetry", () => {
  it("retries transient Windows lock errors until removal succeeds", async () => {
    let calls = 0;
    await removeWithRetry(
      {
        rm: async () => {
          calls += 1;
          if (calls < 3) throw eperm();
        },
      },
      "target",
      3,
    );
    assert.equal(calls, 3);
  });

  it("returns SkillLockedError after transient remove retries are exhausted", async () => {
    let calls = 0;
    await assert.rejects(
      removeWithRetry(
        {
          rm: async () => {
            calls += 1;
            throw eperm();
          },
        },
        "target",
        3,
      ),
      (error) => error instanceof SkillLockedError && error.message === SKILL_LOCKED_MESSAGE,
    );
    assert.equal(calls, 3);
  });

  it("does not retry non-transient remove errors", async () => {
    let calls = 0;
    await assert.rejects(
      removeWithRetry(
        {
          rm: async () => {
            calls += 1;
            throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
          },
        },
        "target",
        3,
      ),
      (error) => /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT",
    );
    assert.equal(calls, 1);
  });
});

describe("installSkillDirectory rename failure", () => {
  it("keeps the previously installed skill intact when activation fails", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-skill-fs-"));
    try {
      const source = path.join(root, "src", "my-skill");
      const destination = path.join(root, "skills", "my-skill");
      await writeFile(await ensureFile(path.join(source, "SKILL.md")), skillContent("new content"), "utf8");
      await writeFile(await ensureFile(path.join(destination, "SKILL.md")), skillContent("old content"), "utf8");

      // Fail only the activation rename (incoming -> destination); let the aside/
      // restore renames go through so the previous skill can be recovered.
      const failActivation = (from, to) =>
        from.endsWith(`${path.sep}incoming`) && to === destination
          ? Promise.reject(Object.assign(new Error("boom"), { code: "EXDEV" }))
          : rename(from, to);

      await assert.rejects(
        installSkillDirectory(source, destination, {
          overwrite: true,
          forceReplace: true,
          requiredFiles: ["SKILL.md"],
          fileOps: { rename: failActivation },
        }),
        /boom/,
      );

      // The original skill must survive the failed reinstall.
      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), skillContent("old content"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

async function ensureFile(filePath) {
  const { mkdir } = await import("node:fs/promises");
  await mkdir(path.dirname(filePath), { recursive: true });
  return filePath;
}

/**
 * 把 MOBILEWORK_SKILLS_DIR 指向临时池执行 fn：`sharedSkillRoot()` 与
 * `mobileworkSkillsStagingDir()` 都在调用时读 env，故必须在用例内重定向。
 */
async function withTemporarySkillPool(fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), "mw-skill-staging-"));
  const originalSkillsDir = process.env.MOBILEWORK_SKILLS_DIR;
  const pool = path.join(root, "pool");
  process.env.MOBILEWORK_SKILLS_DIR = pool;
  try {
    await fn({ root, pool });
  } finally {
    if (originalSkillsDir === undefined) delete process.env.MOBILEWORK_SKILLS_DIR;
    else process.env.MOBILEWORK_SKILLS_DIR = originalSkillsDir;
    await rm(root, { recursive: true, force: true });
  }
}

describe("skill install staging location", () => {
  it("stages pool replacements outside the watched install pool", async () => {
    await withTemporarySkillPool(async ({ root, pool }) => {
      const source = path.join(root, "src", "my-skill");
      const destination = path.join(pool, "my-skill");
      await writeFile(await ensureFile(path.join(source, "SKILL.md")), skillContent("new content"), "utf8");
      await writeFile(await ensureFile(path.join(destination, "SKILL.md")), skillContent("old content"), "utf8");

      const stagingPrefixes = [];
      const result = await installSkillDirectory(source, destination, {
        overwrite: true,
        forceReplace: true,
        requiredFiles: ["SKILL.md"],
        fileOps: {
          mkdtemp: async (prefix) => {
            stagingPrefixes.push(prefix);
            return mkdtemp(prefix);
          },
        },
      });

      assert.deepEqual(result, { ok: true, path: destination, action: "replace" });
      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), skillContent("new content"));
      // 暂存目录必须落在池外同卷的 skill-staging 下。
      assert.equal(path.basename(path.dirname(stagingPrefixes[0])), "skill-staging");
      assert.equal(path.dirname(path.dirname(stagingPrefixes[0])), root);
      // 池内不得残留任何点目录（半成品曾在这里被 watcher/指纹读到）。
      assert.deepEqual((await readdir(pool)).filter((name) => name.startsWith(".")), []);
      // 安装成功后暂存目录已清理。
      assert.deepEqual(await readdir(path.join(root, "skill-staging")), []);
    });
  });

  it("keeps staging beside the destination when the destination is outside the pool", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "mw-skill-staging-"));
    try {
      const source = path.join(root, "src", "my-skill");
      const destination = path.join(root, "custom", "my-skill");
      await writeFile(await ensureFile(path.join(source, "SKILL.md")), skillContent("content"), "utf8");

      const stagingPrefixes = [];
      await installSkillDirectory(source, destination, {
        requiredFiles: ["SKILL.md"],
        fileOps: {
          mkdtemp: async (prefix) => {
            stagingPrefixes.push(prefix);
            return mkdtemp(prefix);
          },
        },
      });

      assert.equal(path.dirname(stagingPrefixes[0]), path.dirname(destination));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("prunes stale staging leftovers but keeps recent ones", async () => {
    await withTemporarySkillPool(async ({ root, pool }) => {
      const stagingRoot = path.join(root, "skill-staging");
      const stale = path.join(stagingRoot, ".my-skill.mobilework-stale1");
      const fresh = path.join(stagingRoot, ".my-skill.mobilework-fresh1");
      await mkdir(path.join(stale, "incoming"), { recursive: true });
      await mkdir(fresh, { recursive: true });
      const sevenHoursAgo = new Date(Date.now() - 7 * 60 * 60 * 1000);
      await utimes(stale, sevenHoursAgo, sevenHoursAgo);

      const source = path.join(root, "src", "my-skill");
      await writeFile(await ensureFile(path.join(source, "SKILL.md")), skillContent("content"), "utf8");
      await installSkillDirectory(source, path.join(pool, "my-skill"), {
        requiredFiles: ["SKILL.md"],
      });

      assert.equal(existsSync(stale), false);
      // 另一实例可能正在安装：新目录不得被清掉。
      assert.equal(existsSync(fresh), true);
    });
  });
});

for (const entry of ["SKILL.md", "skill.md", "Skill.MD"]) {
  it(`安装暂存区将 ${entry} 归一化为引擎入口，并保留源目录与正文`, async () => {
    await withTemporarySkillPool(async ({ root, pool }) => {
      const source = path.join(root, "source");
      const content = skillContent("原始正文，不得改写");
      await mkdir(source, { recursive: true });
      await writeFile(path.join(source, entry), content);
      const destination = path.join(pool, "my-skill");
      const result = await installSkillDirectory(source, destination);
      assert.equal(result.ok, true);
      assert.deepEqual(await readdir(destination), ["SKILL.md"]);
      assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), content);
      assert.deepEqual(await readdir(source), [entry]);
    });
  });
}

it("无效包在激活前失败，旧版本和资源保持原样", async () => {
  await withTemporarySkillPool(async ({ root, pool }) => {
    const source = path.join(root, "invalid");
    const destination = path.join(pool, "my-skill");
    await mkdir(source, { recursive: true }); await mkdir(destination, { recursive: true });
    await writeFile(path.join(source, "skill.md"), "缺少元数据");
    await writeFile(path.join(destination, "SKILL.md"), skillContent("旧版本"));
    await writeFile(path.join(destination, "reference.txt"), "旧资源");
    await assert.rejects(installSkillDirectory(source, destination, { overwrite: true }), /frontmatter/);
    assert.equal(await readFile(path.join(destination, "SKILL.md"), "utf8"), skillContent("旧版本"));
    assert.equal(await readFile(path.join(destination, "reference.txt"), "utf8"), "旧资源");
  });
});
