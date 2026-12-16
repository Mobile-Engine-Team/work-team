import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { setCommittedAccountReader } from "./account-scoped-env.mjs";
import { pluginReportingRoot } from "@openwork/mobilework-paths";
import { createDesktopPathContext } from "./desktop-path-context.mjs";
import { createRuntimeManager, MANAGED_TOOL_CACHES } from "./runtime.mjs";

test("三套应用数据根按实际位置与环境登记，家目录本身不登记", async t => {
  const output = path.resolve("outputs/sandbox-root-tests");
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(path.join(output, "迁移 空格-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const contexts = [
    { dataDirName: "cmcc/.mobilework", dev: false },
    { dataDirName: "cmcc/.mobilework_uat", dev: false },
    { dataDirName: "cmcc/.mobilework_dev", dev: true },
    // dev 构建 + 自定义渠道目录名：运行根跟着 HOME 重定向，仍须登记三套渠道根。
    { dataDirName: "cmcc/.mobilework_uat", dev: true },
  ];
  for (const { dataDirName, dev } of contexts) {
    const home = path.join(root, "用户目录");
    const userDataDir = path.join(home, dataDirName, "electron");
    const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dataDirName, dev });
    const runtime = createRuntimeManager({
      app: { getPath: name => name === "home" ? home : userDataDir },
      desktopRoot: path.join(root, "desktop"), desktopPaths: paths,
    });
    const env = await runtime.buildChildEnv({ MOBILEWORK_ENGINE_WRITE_DIRS: JSON.stringify([home]) });
    const roots = JSON.parse(env.MOBILEWORK_ENGINE_WRITE_DIRS);
    // 产品口径：prod / uat / dev 三套应用数据根整体作为运行目录，登录与否、当前跑哪套都登记。
    assert.ok(roots.includes(path.join(home, "cmcc/.mobilework")), "未登记生产应用数据根");
    assert.ok(roots.includes(path.join(home, "cmcc/.mobilework_uat")), "未登记 UAT 应用数据根");
    assert.ok(roots.includes(path.join(home, "cmcc/.mobilework_dev")), "未登记 Dev 应用数据根");
    assert.ok(roots.includes(paths.persistent.rootDir), "未登记应用持久数据根目录");
    assert.ok(roots.includes(paths.runtime.rootDir), "未登记应用运行数据根目录");
    assert.ok(!roots.includes(home), "不得把应用数据根替换为用户家目录");
    for (const { dirName } of MANAGED_TOOL_CACHES) {
      assert.ok(roots.includes(path.join(userDataDir, dirName)), `未登记工具链缓存目录 ${dirName}`);
    }
  }
});

test("登录态同样整体登记三套应用数据根，账号级 env 仍按账号根隔离", async t => {
  const explicitBunInstall = process.env.BUN_INSTALL;
  delete process.env.BUN_INSTALL;
  t.after(() => { if (explicitBunInstall === undefined) delete process.env.BUN_INSTALL; else process.env.BUN_INSTALL = explicitBunInstall; });
  const output = path.resolve("outputs/sandbox-root-tests");
  await mkdir(output, { recursive: true });
  const root = await mkdtemp(path.join(output, "登录态-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "用户目录");
  const dataDirName = "cmcc/.mobilework";
  const userDataDir = path.join(home, dataDirName, "electron");
  const paths = createDesktopPathContext({ systemHomeDir: home, userDataDir, dataDirName, dev: false });
  await mkdir(paths.persistent.rootDir, { recursive: true });
  await writeFile(
    paths.persistent.currentAccountJsonPath,
    `${JSON.stringify({ account: { id: "user-a" } })}\n`,
    "utf8",
  );
  const runtime = createRuntimeManager({
    app: { getPath: name => name === "home" ? home : userDataDir },
    desktopRoot: path.join(root, "desktop"), desktopPaths: paths,
  });
  setCommittedAccountReader(() => "user-a");
  t.after(() => setCommittedAccountReader(null));
  const env = await runtime.buildChildEnv({});
  const roots = JSON.parse(env.MOBILEWORK_ENGINE_WRITE_DIRS);
  const accountRoot = path.join(paths.runtime.rootDir, "users", "user-a");
  // 沙箱写盘不再按账号收窄：三套数据根（含其他账号的 users/<id>）都登记。
  assert.ok(roots.includes(path.join(home, "cmcc/.mobilework")), "登录态未登记生产应用数据根");
  assert.ok(roots.includes(path.join(home, "cmcc/.mobilework_uat")), "登录态未登记 UAT 应用数据根");
  assert.ok(roots.includes(path.join(home, "cmcc/.mobilework_dev")), "登录态未登记 Dev 应用数据根");
  assert.ok(
    roots.some((entry) => accountRoot === entry || accountRoot.startsWith(`${entry}${path.sep}`)),
    "当前账号根必须仍在已登记根的覆盖范围内",
  );
  assert.ok(roots.includes(paths.runtime.telemetryDir), "遥测交换目录是共享写点之一");
  assert.ok(roots.includes(pluginReportingRoot(env)), "插件上报目录是共享写点之一");
  for (const { dirName } of MANAGED_TOOL_CACHES) {
    assert.ok(roots.includes(path.join(userDataDir, dirName)), `未登记工具链缓存目录 ${dirName}`);
  }
  // VenusGuard 的 audit.db 与资产清单租约（inventory-lease.lock）都在插件 data/ 下；
  // 整体登记数据根后它已被覆盖，仍显式保留以覆盖自定义 userData / HOME 重定向。
  assert.ok(
    roots.includes(path.join(paths.runtime.venusguardDir, "data")),
    "未登记 VenusGuard 数据目录",
  );
  // 账号级 env 仍按账号分根——沙箱写盘边界放宽不等于账号数据串根。
  // 少了这一步，每个新会话的第一条消息就会在 <共享根>/context-prompts 弹沙箱审批。
  assert.equal(env.MOBILEWORK_CONTEXT_PROMPTS_DIR, path.join(accountRoot, "context-prompts"));
  assert.equal(env.MOBILEWORK_TOOL_RESULTS_DIR, path.join(accountRoot, "tool-results-v1"));
  // bun 全局目录（下载缓存 / shim / 全局安装）跟着账号的 XDG 缓存，多账号互不串。
  assert.equal(env.BUN_INSTALL, path.join(accountRoot, "xdg", "cache", ".bun"));
});
