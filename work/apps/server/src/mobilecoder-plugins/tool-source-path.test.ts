import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { INBOX_REL_PREFIX } from "../workspace-runtime-dir.js";
import { resolveHealedInboxPath, resolveInboxPath, resolveSourcePath } from "./tool-source-path.js";

// 复刻默认工作空间的目录形态（2026-09-14 实证的事故现场）：
//   <root>/<容器>/<时间目录>/                 ← 会话 CWD（模型 CWD）
//   <root>/<容器>/.mobilework/inbox/<sid>/    ← 上传附件（PRD 决策 9：inbox 在父目录）
const SESSION_ID = "ses_f62270e0fffe1P87I3JxfFB8vc";
const FILE_NAME = "专家团未上传.txt";
const TS_DIR_NAME = "2026-09-14-10-57-15";
const CONTAINER_NAME = "hr9xcv5j";

const INBOX_REL = `${INBOX_REL_PREFIX}/${SESSION_ID}/${FILE_NAME}`;

describe("resolveInboxPath（read_document 解析附件时用，只对 inbox 形态生效）", () => {
  const root = mkdtempSync(join(tmpdir(), "tool-path-"));
  const container = join(root, "key8io5u");
  const tsDir = join(container, "2026-09-14-11-58-23");
  const inboxDir = join(container, ...INBOX_REL_PREFIX.split("/"), SESSION_ID);
  const attachment = join(inboxDir, "theme-showcase.pdf");
  const marker = `../${INBOX_REL_PREFIX}/${SESSION_ID}/theme-showcase.pdf`;

  mkdirSync(tsDir, { recursive: true });
  mkdirSync(inboxDir, { recursive: true });
  writeFileSync(attachment, "%PDF-1.4");
  writeFileSync(join(root, "outside.docx"), "x");

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("标记原样路径（2026-09-14 用户上报的 PDF 案例）：严格版拒绝，inbox 解析命中", () => {
    // 严格版：相对路径越出 CWD 即抛错——read_document 曾因此对正确路径回「路径解析失败」
    expect(() => resolveSourcePath(tsDir, undefined, marker)).toThrow("不允许越界的相对路径");
    expect(resolveInboxPath(marker, [tsDir], SESSION_ID)).toBe(attachment);
  });

  test("模型多写 ./ 前缀（同日的 Excel 案例）同样命中", () => {
    expect(resolveInboxPath(`./${INBOX_REL_PREFIX}/${SESSION_ID}/theme-showcase.pdf`, [tsDir], SESSION_ID)).toBe(attachment);
  });

  test("丢掉 ../ 与丢掉 sid 段的形态都命中", () => {
    expect(resolveInboxPath(`${INBOX_REL_PREFIX}/${SESSION_ID}/theme-showcase.pdf`, [tsDir], SESSION_ID)).toBe(attachment);
    expect(resolveInboxPath(`${INBOX_REL_PREFIX}/theme-showcase.pdf`, [tsDir], SESSION_ID)).toBe(attachment);
  });

  test("被模型拼成绝对路径的错误形态也命中（锚点重定）", () => {
    const fabricated = join(tsDir, ...`${INBOX_REL_PREFIX}/${SESSION_ID}/theme-showcase.pdf`.split("/"));
    expect(resolveInboxPath(fabricated, [tsDir], SESSION_ID)).toBe(attachment);
  });

  test("非 inbox 路径一律返回 null（调用方走自己的严格解析，越界照旧被拒）", () => {
    expect(resolveInboxPath("../outside.docx", [tsDir], SESSION_ID)).toBeNull();
    expect(resolveInboxPath("../../etc/passwd", [tsDir], SESSION_ID)).toBeNull();
    expect(resolveInboxPath("report.xlsx", [tsDir], SESSION_ID)).toBeNull();
  });

  test("inbox 里没有这个文件：返回 null，不猜路径", () => {
    expect(resolveInboxPath(`${INBOX_REL_PREFIX}/${SESSION_ID}/miss.pdf`, [tsDir], SESSION_ID)).toBeNull();
  });

  test("后缀含 ..：拒绝", () => {
    expect(resolveInboxPath(`${INBOX_REL_PREFIX}/../../../outside.docx`, [tsDir], SESSION_ID)).toBeNull();
  });
});

describe("resolveHealedInboxPath（tool.execute.before 的入参自愈）", () => {
  const root = mkdtempSync(join(tmpdir(), "inbox-heal-"));
  const container = join(root, CONTAINER_NAME);
  const tsDir = join(container, TS_DIR_NAME);
  const inboxFile = join(container, ...INBOX_REL.split("/"));

  mkdirSync(tsDir, { recursive: true });
  mkdirSync(join(container, "src"), { recursive: true });
  mkdirSync(join(container, ...INBOX_REL_PREFIX.split("/"), SESSION_ID), { recursive: true });
  writeFileSync(inboxFile, "日志内容");
  // 祖先目录里存在、CWD 里不存在的文件：用来验证自愈不会做通用「向祖先回溯」。
  writeFileSync(join(container, "src", "a.ts"), "// ancestor file");

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("模型照抄消息标记（带 ../）：原路径可读，不改写", () => {
    expect(resolveHealedInboxPath(`../${INBOX_REL}`, [tsDir], SESSION_ID)).toBeNull();
  });

  test("丢掉 ../（事故形态）：自愈到父目录的 inbox", () => {
    expect(resolveHealedInboxPath(INBOX_REL, [tsDir], SESSION_ID)).toBe(inboxFile);
  });

  test("模型自行拼成绝对路径（事故原文）：自愈到父目录的 inbox", () => {
    const fabricated = join(tsDir, ...INBOX_REL.split("/"));
    expect(resolveHealedInboxPath(fabricated, [tsDir], SESSION_ID)).toBe(inboxFile);
  });

  test("连 sessionId 段一起丢掉：按会话补齐后自愈", () => {
    expect(resolveHealedInboxPath(`${INBOX_REL_PREFIX}/${FILE_NAME}`, [tsDir], SESSION_ID)).toBe(inboxFile);
  });

  test("共享根会话（CWD = 工作区根）：inbox 就在 CWD 下，不改写", () => {
    expect(resolveHealedInboxPath(INBOX_REL, [root], SESSION_ID)).toBeNull();
  });

  test("后缀含 ..：拒绝，不借自愈越出锚点", () => {
    expect(resolveHealedInboxPath(`${INBOX_REL_PREFIX}/../../src/a.ts`, [tsDir], SESSION_ID)).toBeNull();
  });

  test("非 inbox 路径：不做通用祖先回溯（CWD 下没有 src/a.ts 不等于想读父目录的）", () => {
    expect(resolveHealedInboxPath("src/a.ts", [tsDir], SESSION_ID)).toBeNull();
  });

  test("inbox 里确实没有这个文件：保持 null，由工具如实报错", () => {
    expect(resolveHealedInboxPath(`${INBOX_REL_PREFIX}/${SESSION_ID}/miss.txt`, [tsDir], SESSION_ID)).toBeNull();
  });

  test("锚点缺失/非绝对/文件系统根被忽略：不猜路径", () => {
    expect(resolveHealedInboxPath(INBOX_REL, [], SESSION_ID)).toBeNull();
    expect(resolveHealedInboxPath(INBOX_REL, [undefined, "relative/dir"], SESSION_ID)).toBeNull();
    expect(resolveHealedInboxPath(INBOX_REL, ["/"], SESSION_ID)).toBeNull();
  });

  test("worktree = /（非 git 目录的引擎上报）不作为锚点，directory 仍生效", () => {
    expect(resolveHealedInboxPath(INBOX_REL, [tsDir, "/"], SESSION_ID)).toBe(inboxFile);
  });

  test("Windows 反斜杠形态同样识别", () => {
    const backslashes = `${INBOX_REL_PREFIX}\\${SESSION_ID}\\${FILE_NAME}`.replace(/\//g, "\\");
    expect(resolveHealedInboxPath(backslashes, [tsDir], SESSION_ID)).toBe(inboxFile);
  });

  test("空输入返回 null", () => {
    expect(resolveHealedInboxPath("   ", [tsDir], SESSION_ID)).toBeNull();
  });
});
