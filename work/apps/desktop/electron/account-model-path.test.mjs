import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { accountModelsPath } from "./account-model-path.mjs";
import { createDesktopPathContext } from "./desktop-path-context.mjs";
import { getGlobalProvidersPath, setGlobalProvidersPath } from "./runtime.mjs";

it("模型源路径与审核路径随持久账号切换，开发运行时根不参与模型存储", async () => {
  const root = await mkdtemp(path.join(import.meta.dirname, ".model-account-"));
  try {
    const paths = createDesktopPathContext({ systemHomeDir: root, userDataDir: path.join(root, "dev"), dev: true });
    await mkdir(paths.persistent.rootDir, { recursive: true });
    assert.equal(paths.persistent.modelsJsonPath, path.join(paths.persistent.rootDir, "signed-out", "models.json"));
    for (const id of ["aaaaaa111111", "aaaaaa222222", "aaaaaa111111"]) {
      await writeFile(paths.persistent.currentAccountJsonPath, JSON.stringify({ account: { id } }));
      const expected = path.join(paths.persistent.rootDir, "users", id, "models.json");
      assert.equal(accountModelsPath(paths.persistent.rootDir), expected);
      assert.equal(paths.persistent.modelsJsonPath, expected);
    }
    await writeFile(paths.persistent.currentAccountJsonPath, "{}");
    assert.equal(paths.persistent.modelsJsonPath.includes("aaaaaa"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("换号后服务端重启前不复用旧账号投影路径", () => {
  setGlobalProvidersPath(path.resolve("old-account", "providers.jsonc"));
  try {
    const server = path.resolve("new-account", "config", "server.json");
    assert.equal(getGlobalProvidersPath({ ...process.env, MOBILEWORK_ACCOUNT_ID: "new-account", MOBILEWORK_SERVER_CONFIG: server, XDG_CONFIG_HOME: path.resolve("new-account", "xdg", "config") }), path.resolve("new-account", "xdg", "config", "mobile-coder", "mobile-coder.jsonc"));
  } finally { setGlobalProvidersPath(null); }
});
