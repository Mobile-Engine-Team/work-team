import { describe, expect, test } from "bun:test";

import { AVATAR_FILE_MAX_BYTES, validateAvatarFile } from "./avatar-file";

describe("头像文件规则", () => {
  test("PNG / JPEG / GIF 通过，大小写不敏感", () => {
    for (const name of ["me.png", "me.jpg", "me.jpeg", "ME.JPG", "animated.gif"]) {
      expect(validateAvatarFile({ name, size: 1024 })).toBeNull();
    }
  });

  test("白名单之外的格式被拒（含没有扩展名与伪装成目录的）", () => {
    for (const name of ["me.bmp", "me.svg", "me.webp", "me", "png", "me.png/../evil"]) {
      expect(validateAvatarFile({ name, size: 1024 })).toBe("format");
    }
  });

  test("10M 是上限，刚好 10M 仍可载入", () => {
    expect(validateAvatarFile({ name: "me.png", size: AVATAR_FILE_MAX_BYTES })).toBeNull();
    expect(validateAvatarFile({ name: "me.png", size: AVATAR_FILE_MAX_BYTES + 1 })).toBe("size");
  });

  test("格式不对时先按格式拒绝，不因体积再报一次", () => {
    expect(validateAvatarFile({ name: "me.bmp", size: AVATAR_FILE_MAX_BYTES * 2 })).toBe("format");
  });
});
