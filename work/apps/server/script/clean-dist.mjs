import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

// dist 只存放构建产物。构建前清空，避免已删除的工具源码残留在桌面安装包中。
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
rmSync(dist, { recursive: true, force: true });
