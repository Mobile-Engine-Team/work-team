import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

// electron-builder 固定使用 NSIS 3.0.4.1，下表是它的 Source/tokens.cpp 里登记的全部编译期
// 命令（NSIS 手册第 5 章），也是 makensis 唯一接受的 !xxx。StrLen / StrCpy / RMDir 这些
// 只能在运行期执行的指令一旦加上 ! 前缀，makensis 只会回一句 Invalid command。
//
// 2026-11-10 的 Windows 发版失败就是这么来的：customUnInstall 用 !strlen 求路径尾部长度，
// 而 makensis 只在生成卸载器的那一遍才展开该宏。macOS / Linux 打包完全不碰 NSIS，所以
// 这条静态检查是三端唯一都能提前拦住的地方。补新命令前先确认目标 NSIS 版本支持它。
const COMPILE_TIME_COMMANDS = new Set([
  "addincludedir",
  "addplugindir",
  "appendfile",
  "cd",
  "define",
  "delfile",
  "echo",
  "else",
  "endif",
  "error",
  "execute",
  "finalize",
  "getdllversion",
  "gettlbversion",
  "if",
  "ifdef",
  "ifmacrodef",
  "ifmacrondef",
  "ifndef",
  "include",
  "insertmacro",
  "macro",
  "macroend",
  "macroundef",
  "makensis",
  "packhdr",
  "pragma",
  "searchparse",
  "searchreplace",
  "system",
  "tempfile",
  "undef",
  "verbose",
  "warning",
]);

const buildDir = join(dirname(fileURLToPath(import.meta.url)), "../build");

test("NSIS 安装脚本只使用 makensis 支持的编译期命令", () => {
  const offenders = [];
  for (const file of readdirSync(buildDir).filter(name => name.endsWith(".nsh")).sort()) {
    readFileSync(join(buildDir, file), "utf8").split("\n").forEach((line, index) => {
      const code = line.trim();
      // NSIS 只有整行注释，注释里的示例命令不参与编译。
      if (code.startsWith(";")) return;
      const command = code.match(/^!([A-Za-z]+)/);
      if (!command) return;
      if (!COMPILE_TIME_COMMANDS.has(command[1].toLowerCase())) {
        offenders.push(`${file}:${index + 1} !${command[1]}`);
      }
    });
  }
  assert.deepEqual(
    offenders,
    [],
    "这些 ! 命令不是 NSIS 编译期命令，makensis 会在生成安装/卸载器时以 Invalid command 中止",
  );
});
