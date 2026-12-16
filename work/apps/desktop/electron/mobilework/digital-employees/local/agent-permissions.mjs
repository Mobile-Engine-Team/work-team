import { parse, stringify } from "yaml";

const ACTIONS = new Set(["allow", "ask", "deny"]);

function isMapping(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rules(value, fallback) {
  if (value === undefined) return { "*": fallback };
  if (ACTIONS.has(value)) return { "*": value };
  if (!isMapping(value) || Object.values(value).some((action) => !ACTIONS.has(action))) {
    throw new Error("数智员工权限必须为 allow、ask、deny 或路径规则映射");
  }
  return { "*": fallback, ...value };
}

/** 仅收紧数智员工运行投影，保留资源包原文及已有拒绝规则。 */
export function restrictAgentPermissions(content) {
  const match = /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) throw new Error("数智员工 Agent 缺少 YAML 文件头");
  const metadata = parse(match[1]);
  if (!isMapping(metadata)) throw new Error("数智员工 Agent 文件头必须为映射");
  const declared = metadata.permission;
  if (declared !== undefined && !ACTIONS.has(declared) && !isMapping(declared)) {
    throw new Error("数智员工 permission 格式无效");
  }
  const permission = isMapping(declared) ? { ...declared } : declared === undefined ? {} : { "*": declared };
  const fallback = permission["*"] ?? "allow";
  if (!ACTIONS.has(fallback)) throw new Error("数智员工通配权限格式无效");
  // 旧版 tools:false 同样表示禁用，不能被新增权限重新启用。
  if (isMapping(metadata.tools)) {
    for (const tool of ["bash", "edit", "webfetch", "read"]) {
      const keys = tool === "edit" ? ["edit", "write", "patch"] : [tool];
      if (keys.some((key) => metadata.tools[key] === false)) permission[tool] = "deny";
    }
  }

  for (const tool of ["bash", "edit"]) {
    const entries = rules(permission[tool], fallback);
    delete permission[tool];
    // 通配 deny 不能被较具体的包内 allow 间接放宽。
    const restricted = Object.fromEntries(Object.entries(entries).map(([pattern, action]) => [
      pattern, fallback === "deny" || entries["*"] === "deny" || action === "deny" ? "deny" : "ask",
    ]));
    permission[tool] = Object.keys(restricted).length === 1 ? restricted["*"] : restricted;
  }
  // webfetch 仅含通配规则时可简化为字符串；引擎不支持其细分规则。
  const webfetchRules = rules(permission.webfetch, fallback);
  if (Object.keys(webfetchRules).length !== 1) throw new Error("数智员工 webfetch 权限不支持细分规则");
  const webfetch = webfetchRules["*"];
  delete permission.webfetch;
  permission.webfetch = fallback === "deny" || webfetch === "deny" ? "deny" : "ask";
  const read = rules(permission.read, fallback);
  // 引擎采用最后匹配规则：敏感路径必须放在包内规则之后。
  for (const pattern of ["*.env", "*.env.*"]) {
    delete read[pattern];
    read[pattern] = "deny";
  }
  delete permission.read;
  permission.read = read;
  metadata.permission = permission;
  return `---\n${stringify(metadata)}---\n${content.slice(match[0].length)}`;
}
