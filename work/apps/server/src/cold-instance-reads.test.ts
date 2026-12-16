import { describe, expect, test } from "bun:test";
import {
  classifyColdInstanceRead,
  coldInstanceReadEmptyBody,
  isDirectoryIndependentEngineRead,
} from "./cold-instance-reads.js";

describe("classifyColdInstanceRead", () => {
  test("三条实例内存裸读命中", () => {
    expect(classifyColdInstanceRead("GET", "/mcp")).toBe("mcp");
    expect(classifyColdInstanceRead("GET", "/permission")).toBe("permission");
    expect(classifyColdInstanceRead("GET", "/question")).toBe("question");
  });

  test("忽略大小写与尾斜杠、查询串", () => {
    expect(classifyColdInstanceRead("get", "/mcp/")).toBe("mcp");
    expect(classifyColdInstanceRead("GET", "/permission?directory=%2Fws")).toBe("permission");
  });

  test("非 GET 不命中", () => {
    expect(classifyColdInstanceRead("POST", "/mcp")).toBeNull();
    expect(classifyColdInstanceRead("DELETE", "/question")).toBeNull();
  });

  test("显式操作与带 requestID 的应答不命中", () => {
    expect(classifyColdInstanceRead("GET", "/mcp/github/auth")).toBeNull();
    expect(classifyColdInstanceRead("GET", "/permission/req_1/reply")).toBeNull();
    expect(classifyColdInstanceRead("GET", "/question/req_1/reject")).toBeNull();
    expect(classifyColdInstanceRead("GET", "/session/status")).toBeNull();
  });

  test("空结果按协议形状区分", () => {
    expect(coldInstanceReadEmptyBody("mcp")).toEqual({});
    expect(coldInstanceReadEmptyBody("permission")).toEqual([]);
    expect(coldInstanceReadEmptyBody("question")).toEqual([]);
  });
});

describe("isDirectoryIndependentEngineRead", () => {
  test("引擎进程健康读取与目录无关", () => {
    expect(isDirectoryIndependentEngineRead("GET", "/global/health")).toBe(true);
    expect(isDirectoryIndependentEngineRead("GET", "/global/health/")).toBe(true);
    expect(isDirectoryIndependentEngineRead("get", "/global/health?directory=%2Fws")).toBe(true);
  });

  test("沙箱审计历史与目录无关（带目录会变成精确过滤，记录存的是会话目录）", () => {
    expect(isDirectoryIndependentEngineRead("GET", "/global/sandbox/audit/records")).toBe(true);
    expect(isDirectoryIndependentEngineRead("GET", "/global/sandbox/audit/records/")).toBe(true);
    expect(isDirectoryIndependentEngineRead("get", "/global/sandbox/audit/records?limit=20")).toBe(true);
  });

  test("其他全局端点与非 GET 不在此列", () => {
    expect(isDirectoryIndependentEngineRead("GET", "/global/event")).toBe(false);
    expect(isDirectoryIndependentEngineRead("GET", "/global/config")).toBe(false);
    expect(isDirectoryIndependentEngineRead("GET", "/global/sandbox/audit")).toBe(false);
    expect(isDirectoryIndependentEngineRead("POST", "/global/health")).toBe(false);
    expect(isDirectoryIndependentEngineRead("POST", "/global/sandbox/audit/records")).toBe(false);
    expect(isDirectoryIndependentEngineRead("GET", "/config")).toBe(false);
  });
});
