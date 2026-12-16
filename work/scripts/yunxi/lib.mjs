// 云犀统一认证（rbacmgr）逐接口测试脚本 - 公共库
// 环境变量：
//   YUNXI_BASE_URL   默认 http://172.21.159.16:9070（UAT；生产新网关 36.137.202.167:8081 / 旧生产 172.16.251.159:9070 绝不要碰）
//   YUNXI_API_PREFIX 默认 /mw2yunxi/api/rbacmgr/api（APISIX 网关前缀；直连前缀 /rbacmgr/api 未验证）
//   YUNXI_PHONE      默认 13544570726（UAT 真实测试手机号）
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const BASE_URL = (process.env.YUNXI_BASE_URL || "http://172.21.159.16:9070").replace(/\/+$/, "");
export const API_PREFIX = process.env.YUNXI_API_PREFIX || "/mw2yunxi/api/rbacmgr/api";
export const DEFAULT_PHONE = "13544570726";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const SESSION_FILE = `${REPO_ROOT}tmp/yunxi-session.json`;

export function apiUrl(path) {
  return `${BASE_URL}${API_PREFIX}${path}`;
}

/** 手机号：argv 第一个非 flag 参数 > env YUNXI_PHONE > 默认 */
export function getPhone() {
  return process.argv.slice(2).find((a) => !a.startsWith("-")) || process.env.YUNXI_PHONE || DEFAULT_PHONE;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** token 只显示前 20 字符 + 总长度 */
export function maskToken(token) {
  if (!token) return "(none)";
  const s = String(token);
  return `${s.slice(0, 20)}... (len=${s.length})`;
}

// ---------- session 读写 ----------

export function loadSession() {
  try {
    return JSON.parse(readFileSync(SESSION_FILE, "utf8"));
  } catch {
    return {};
  }
}

/** 合并写入 session 文件 */
export function saveSession(patch) {
  const cur = loadSession();
  const next = { ...cur, ...patch };
  mkdirSync(`${REPO_ROOT}tmp`, { recursive: true });
  writeFileSync(SESSION_FILE, JSON.stringify(next, null, 2));
  return next;
}

export function requireToken() {
  const { token } = loadSession();
  if (!token) {
    console.error("FAIL: tmp/yunxi-session.json 里没有 token，请先跑 01-getauthcode.mjs 和 02-login.mjs");
    process.exit(1);
  }
  return token;
}

/** 登录接口返回的 token 可能自带 "Bearer " 前缀（见接口规范示例），这里统一处理 */
export function authHeader(token) {
  return /^Bearer\s/i.test(token) ? token : `Bearer ${token}`;
}

// ---------- HTTP helpers ----------

async function request(method, path, { body, token, query, form } = {}) {
  let url = apiUrl(path);
  if (query) url += `?${new URLSearchParams(query)}`;
  const headers = {};
  if (token) headers.Authorization = authHeader(token);
  let payload;
  if (form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(form).toString();
  } else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const t0 = Date.now();
  const res = await fetch(url, { method, headers, body: payload, redirect: "manual" });
  const ms = Date.now() - t0;
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* 非 JSON 响应（如 302 HTML） */
  }
  return { httpStatus: res.status, ms, json, text, location: res.headers.get("location") };
}

export const get = (path, opts) => request("GET", path, opts);
export const post = (path, body, opts) => request("POST", path, { ...opts, body });
export const postForm = (path, form, opts) => request("POST", path, { ...opts, form });

// ---------- 结果打印 ----------

/**
 * 统一打印一次调用的结果。
 * fields: [ [label, value], ... ]，value 为 undefined 的跳过。
 * 返回 ResponseResult 的 code（无包装则返回 httpStatus）。
 */
export function printResult(name, res, fields = []) {
  const code = res.json && typeof res.json.code === "number" ? res.json.code : res.httpStatus;
  const pass = code === 200;
  const message = res.json?.message ?? "";
  console.log(`${pass ? "PASS" : "FAIL"} ${name}  http=${res.httpStatus} code=${code} ${message} (${res.ms}ms)`);
  for (const [label, value] of fields) {
    if (value === undefined) continue;
    console.log(`     ${label}: ${value}`);
  }
  if (!pass && !res.json) {
    console.log(`     body: ${(res.text || "").slice(0, 300)}`);
  }
  return code;
}

/** ResponseResult unwrap：code===200 返回 data，否则打印并退出 */
export function unwrapOrDie(name, res) {
  const code = printResult(name, res);
  if (code !== 200) {
    process.exit(1);
  }
  return res.json.data;
}

export function printKv(obj, keys) {
  if (!obj || typeof obj !== "object") {
    console.log(`     data: ${JSON.stringify(obj)?.slice(0, 300)}`);
    return;
  }
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) console.log(`     ${k}: ${obj[k]}`);
  }
}
