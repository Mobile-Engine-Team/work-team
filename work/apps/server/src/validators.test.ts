import { describe, expect, test } from "bun:test";
import {
  sanitizeCommandName,
  validateCommandName,
  validateSkillName,
} from "./validators.js";

describe("sanitizeCommandName", () => {
  test("passes through valid names", () => {
    expect(sanitizeCommandName("my-command")).toBe("my-command");
    expect(sanitizeCommandName("deploy")).toBe("deploy");
  });

  test("trims whitespace", () => {
    expect(sanitizeCommandName("  hello  ")).toBe("hello");
  });

  test("strips leading slashes", () => {
    expect(sanitizeCommandName("/deploy")).toBe("deploy");
    expect(sanitizeCommandName("///deploy")).toBe("deploy");
  });
});

describe("validateCommandName", () => {
  test("accepts valid alphanumeric names", () => {
    expect(() => validateCommandName("deploy")).not.toThrow();
    expect(() => validateCommandName("my-cmd")).not.toThrow();
    expect(() => validateCommandName("a_b_c")).not.toThrow();
    expect(() => validateCommandName("Cmd123")).not.toThrow();
  });

  test("rejects empty string", () => {
    expect(() => validateCommandName("")).toThrow();
  });

  test("rejects names with slashes", () => {
    expect(() => validateCommandName("foo/bar")).toThrow();
    expect(() => validateCommandName("foo\\bar")).toThrow();
  });

  test("rejects names with dots", () => {
    expect(() => validateCommandName("foo.bar")).toThrow();
  });

  test("rejects names with spaces", () => {
    expect(() => validateCommandName("foo bar")).toThrow();
  });
});

describe("validateSkillName", () => {
  test("accepts kebab-case names", () => {
    expect(() => validateSkillName("my-skill")).not.toThrow();
    expect(() => validateSkillName("skill123")).not.toThrow();
    expect(() => validateSkillName("a")).not.toThrow();
  });

  test("rejects empty strings", () => {
    expect(() => validateSkillName("")).toThrow();
  });

  test("rejects uppercase", () => {
    expect(() => validateSkillName("MySkill")).toThrow();
  });

  test("rejects underscores", () => {
    expect(() => validateSkillName("my_skill")).toThrow();
  });

  test("rejects names over 64 chars", () => {
    expect(() => validateSkillName("a".repeat(65))).toThrow();
  });
});
