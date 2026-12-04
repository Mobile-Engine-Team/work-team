import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { WorkbenchError } from "./upstream.js";

const choices = {
  theme: ["system", "light", "dark"],
  language: ["简体中文", "English"],
  close: ["退出", "保留窗口"],
};
const switches = [
  "guard",
  "fileProtection",
  "modelProtection",
  "autoLaunch",
  "daemonAutoStart",
  "daemonAutoStop",
  "messageSound",
];
const defaults = {
  daemonStartupPolicy: 1,
  version: 0,
  theme: "system",
  language: "简体中文",
  close: "退出",
  chatSize: 15,
  answerPreviewHeight: 600,
  composerMaxChars: 16000,
  models: [],
  guard: true,
  fileProtection: true,
  modelProtection: true,
  autoLaunch: false,
  daemonAutoStart: true,
  daemonAutoStop: false,
  messageSound: true,
};
const answerPreviewHeights = new Set([0, 400, 600, 900]);
const composerMaxCharLimits = new Set([8000, 16000, 32000, 64000]);
export function devicePreferences(directory) {
  const name = join(directory, "device-preferences.json");
  let pending = Promise.resolve();
  async function read() {
    try {
      const saved = JSON.parse(await readFile(name, "utf8"));
      // Older settings saved the old false default even when only appearance
      // changed. Migrate that implicit choice once; keep future explicit opt-outs.
      return { ...defaults, ...saved, daemonAutoStart: saved.daemonStartupPolicy === 1 ? saved.daemonAutoStart : true, daemonStartupPolicy: 1 };
    } catch (error) {
      if (error.code === "ENOENT") return { ...defaults };
      throw error;
    }
  }
  function save(input) {
    const next = pending.then(async () => {
      const current = await read();
      if (current.version !== input.version)
        throw new WorkbenchError(409, "设备偏好已更新，请重新打开设置。");
      const value = { ...current, version: current.version + 1 };
      for (const [key, allowed] of Object.entries(choices)) {
        if (!allowed.includes(input[key]))
          throw new WorkbenchError(422, "无效的设备选项");
        value[key] = input[key];
      }
      for (const key of switches) {
        if (typeof input[key] !== "boolean")
          throw new WorkbenchError(422, "无效的设备开关");
        value[key] = input[key];
      }
      if (
        !Number.isInteger(input.chatSize) ||
        input.chatSize < 12 ||
        input.chatSize > 24
      )
        throw new WorkbenchError(422, "字号应为 12–24");
      value.chatSize = input.chatSize;
      if (!answerPreviewHeights.has(input.answerPreviewHeight))
        throw new WorkbenchError(422, "折叠高度无效");
      value.answerPreviewHeight = input.answerPreviewHeight;
      if (!composerMaxCharLimits.has(input.composerMaxChars))
        throw new WorkbenchError(422, "输入字数上限无效");
      value.composerMaxChars = input.composerMaxChars;
      if (
        !Array.isArray(input.models) ||
        input.models.length > 100 ||
        input.models.some(
          (m) =>
            typeof m !== "string" || !m.trim() || [...m.trim()].length > 64,
        )
      )
        throw new WorkbenchError(422, "请输入 1–64 字的模型样例名称");
      value.models = input.models.map((m) => m.trim());
      if (
        new Set(value.models.map((m) => m.toLowerCase())).size !==
        value.models.length
      )
        throw new WorkbenchError(422, "模型样例名称重复");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temp = name + "." + randomUUID();
      await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
      await rename(temp, name);
      return value;
    });
    pending = next.catch(() => {});
    return next;
  }
  return { read, save };
}
