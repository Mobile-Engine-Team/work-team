import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { parse, stringify } from "yaml";
import { restrictAgentPermissions } from "./agent-permissions.mjs";
import { projectDigitalEmployeeAssets } from "./runtime-projector.mjs";

const body = "员工提示词\n保持原样。\n";
const agent = (permission, mode = "primary") => `---\n${stringify({ description: "测试员工", mode, permission })}---\n${body}`;
const metadata = (content) => parse(content.split("---\n")[1]);

test("收紧全放行权限，保留正文与角色信息，敏感规则最后生效", () => {
  const output = restrictAgentPermissions(agent({
    bash: "allow", edit: "allow", webfetch: "allow", external_directory: "allow",
    read: { "*.env": "allow", "*": "allow", "nested/.env": "allow" },
    "b*": "allow",
  }));
  const result = metadata(output);
  for (const tool of ["bash", "edit"]) {
    assert.equal(result.permission[tool], "ask");
  }
  assert.equal(result.permission.webfetch, "ask");
  assert.equal(result.permission.external_directory, "allow");
  assert.deepEqual(Object.keys(result.permission.read).slice(-2), ["*.env", "*.env.*"]);
  assert.equal(result.permission.read["*.env"], "deny");
  assert.equal(result.permission.read["*.env.*"], "deny");
  assert.ok(Object.keys(result.permission).indexOf("bash") > Object.keys(result.permission).indexOf("b*"));
  assert.equal(result.mode, "primary");
  assert.ok(output.endsWith(body));
});

test("保留更严格拒绝，收紧命令白名单，支持字符串与缺省权限", () => {
  const result = metadata(restrictAgentPermissions(agent({
    bash: { "*": "ask", "git *": "allow", "rm *": "deny" },
    edit: "deny", read: { "*": "deny" },
  }))).permission;
  assert.deepEqual(result.bash, { "*": "ask", "git *": "ask", "rm *": "deny" });
  assert.equal(result.edit, "deny");
  assert.equal(result.read["*"], "deny");
  assert.equal(Object.hasOwn(result, "external_directory"), false);
  assert.equal(metadata(restrictAgentPermissions(agent("deny"))).permission.bash, "deny");
  assert.equal(metadata(restrictAgentPermissions(agent(undefined))).permission.bash, "ask");
});

test("webfetch、bash 和 edit 只有通配规则时简化为权限字符串", () => {
  for (const action of ["allow", "ask", "deny"]) {
    const result = metadata(restrictAgentPermissions(agent({
      bash: { "*": action }, edit: { "*": action }, webfetch: { "*": action },
    }))).permission;
    for (const tool of ["bash", "edit", "webfetch"]) assert.equal(result[tool], action === "deny" ? "deny" : "ask");
  }
});

test("webfetch 始终输出引擎支持的权限字符串，并保留拒绝", () => {
  for (const permission of [undefined, "allow", "ask", {}, { webfetch: "allow" }, { webfetch: "ask" }]) {
    assert.equal(metadata(restrictAgentPermissions(agent(permission))).permission.webfetch, "ask");
  }
  for (const permission of ["deny", { webfetch: "deny" }, { "*": "deny", webfetch: "allow" }]) {
    assert.equal(metadata(restrictAgentPermissions(agent(permission))).permission.webfetch, "deny");
  }
  for (const webfetch of [true, null]) {
    assert.throws(() => restrictAgentPermissions(agent({ webfetch })), /权限必须/);
  }
  assert.throws(() => restrictAgentPermissions(agent({
    webfetch: { "*": "ask", "https://example.com/*": "deny" },
  })), /webfetch 权限不支持细分规则/);
});

test("拒绝缺失、重复或非法权限配置", () => {
  for (const input of [body, "---\npermission: allow\npermission: deny\n---\n", agent({ bash: true }), agent([])]) {
    assert.throws(() => restrictAgentPermissions(input));
  }
});

test("不重新启用旧版 tools 禁用的工具，支持 CRLF 文件头", () => {
  const input = `---\r\n${stringify({ tools: { bash: false, write: false, read: false, webfetch: false } }).replaceAll("\n", "\r\n")}---\r\n${body}`;
  const result = metadata(restrictAgentPermissions(input)).permission;
  for (const tool of ["bash", "edit"]) assert.equal(result[tool], "deny");
  assert.equal(result.read["*"], "deny");
  assert.equal(result.webfetch, "deny");
});

test("安装投影覆盖主副 Agent，保留源包；坏文件导致发布前失败", async () => {
  const root = await mkdtemp(path.join(process.cwd(), ".employee-permissions-test-"));
  try {
    const source = path.join(root, "package");
    const sourceAgents = path.join(source, ".opencode", "agents");
    const target = path.join(root, "agents");
    await mkdir(sourceAgents, { recursive: true });
    await mkdir(target);
    await writeFile(path.join(sourceAgents, "lead.md"), agent("allow"));
    await writeFile(path.join(sourceAgents, "member.md"), agent("allow", "subagent"));
    await writeFile(path.join(sourceAgents, "bad.md"), "---\nbash: [\n---\n");
    await assert.rejects(projectDigitalEmployeeAssets(source, target, path.join(root, "skills")));
    assert.deepEqual(await readdir(target), []);
    await rm(path.join(sourceAgents, "bad.md"));
    await projectDigitalEmployeeAssets(source, target, path.join(root, "skills"));
    for (const name of ["lead.md", "member.md"]) {
      const projected = metadata(await readFile(path.join(target, name), "utf8"));
      assert.equal(projected.permission.bash, "ask");
      assert.equal(projected.permission.webfetch, "ask");
      assert.equal(metadata(await readFile(path.join(sourceAgents, name), "utf8")).permission, "allow");
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
