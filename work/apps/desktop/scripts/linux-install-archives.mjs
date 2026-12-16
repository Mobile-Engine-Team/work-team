// Linux deb/rpm「压缩包随包 + 首次运行解压」的唯一事实来源。
//
// 为什么不能直接在 electron-builder.yml 的 linux 段改：
//   1. electron-builder 的 AppImage/deb/rpm 共享同一份 app dir（extraResources 是
//      平台级配置，没有 per-target 文件集），而 AppImage 挂载后只读、没有安装期，
//      必须继续 ship 散文件 —— 两种文件集只能拆成两次 electron-builder 调用。
//   2. 生成配置走 extends 时 deepAssign 对数组是「并集」语义，子配置无法替换
//      yml 里的 linux.extraResources，只会把散文件和压缩包拼进同一个包。
// 所以分流模式下 electron-builder-run.mjs 解析 yml、应用版本/身份覆盖后整体落盘
// 两份完整配置（AppImage 散文件 / deb+rpm 压缩包），绕开 extends。

import { resourceArchiveNamesForPlatform } from "../electron/mobilework/resource-archives.mjs";
import { SIDECAR_ARCHIVE_SPECS } from "../electron/mobilework/sidecar-archives.mjs";

// sidecar filter 里被压缩包替代的整目录（散文件不进 deb/rpm，由 sidecar-archives 携带，
// 首次运行时解到用户数据目录的 components/<name>/，见 electron/mobilework/components-extraction.mjs）。
// 注意：yml 的 filter 里同一个组件可能有两种写法（裸目录名 python/python3 与 glob python/**），
// 只剥 glob 会让裸目录名把整棵 python 树又拖进 deb，与 python 的归档重复随包，所以按组件名派生两种写法。
const archivedSidecarNames = Object.keys(SIDECAR_ARCHIVE_SPECS);

// extraResources 里整目录被 resource-archives 压缩包替代的条目（按 from 匹配）。
const LINUX_RESOURCE_ENTRIES_REPLACED_BY_ARCHIVES = new Set([
  "resources/presets",
  "resources/opencode-plugin-seed",
]);

/**
 * 从 yml 的 linux loose extraResources 派生 deb/rpm 的压缩包版 extraResources：
 * sidecars 去掉 python/node/libreoffice 散目录，去掉 presets/plugin-seed 散目录条目，
 * 追加压缩包目录与随包 7z 解压程序。loose 列表的 SSOT 仍在 electron-builder.yml。
 */
export function deriveLinuxArchiveExtraResources(looseExtraResources) {
  const derived = [];
  for (const entry of looseExtraResources ?? []) {
    if (entry?.from === "resources/sidecars") {
      derived.push({
        ...entry,
        filter: (entry.filter ?? []).filter(
          // electron-builder 的裸目录名同样递归包含子树，不能只移除 name/**。
          (pattern) => !archivedSidecarNames.some((name) => pattern === name || pattern.startsWith(`${name}/`)),
        ),
      });
      continue;
    }
    if (LINUX_RESOURCE_ENTRIES_REPLACED_BY_ARCHIVES.has(entry?.from)) continue;
    derived.push(entry);
  }
  derived.push(
    { from: "resources/sidecar-archives", to: "sidecar-archives", filter: ["**/*"] },
    { from: "resources/resource-archives", to: "resource-archives", filter: resourceArchiveNamesForPlatform("linux").map((name) => `${name}.*`) },
    { from: "resources/7z", to: "7z", filter: ["**/*"] },
  );
  return derived;
}

/**
 * Linux 打包口径（layout）：
 *   null / "split"  默认：AppImage 散件 + deb/rpm 压缩包，两次调用（仅在「不传 --linux」时生效）
 *   "loose"         旧行为：单次调用，全部散件（排障通道；--dir 也走这条）
 *   "archives"      只打 deb/rpm 的压缩包口径，单次调用（需显式 deb/rpm 目标）
 *
 * 显式 --linux 必须同时给口径（--layout 或 MOBILEWORK_LINUX_LAYOUT），否则报错：
 * 以前它静默沿用 yml 的散文件语义，打出来的 deb/rpm 缺压缩包、装上后组件不全。
 */
export const LINUX_PACKAGING_LAYOUTS = ["split", "loose", "archives"];
export const LINUX_LAYOUT_ENV_KEY = "MOBILEWORK_LINUX_LAYOUT";
export const LINUX_LAYOUT_ARG_PREFIX = "--layout=";

/** 读路径口径：--layout=<值> 优先，其次环境变量；都没给返回 null。非法值直接报错。 */
export function readLinuxLayout({ args = [], env = process.env } = {}) {
  const inline = args.find((arg) => arg.startsWith(LINUX_LAYOUT_ARG_PREFIX));
  const raw = inline ? inline.slice(LINUX_LAYOUT_ARG_PREFIX.length) : env?.[LINUX_LAYOUT_ENV_KEY];
  const layout = (raw ?? "").trim().toLowerCase();
  if (!layout) return null;
  if (!LINUX_PACKAGING_LAYOUTS.includes(layout)) {
    throw new Error(
      `${LINUX_LAYOUT_ARG_PREFIX}${layout} 不支持。可选：split（默认，AppImage 散件 + deb/rpm 压缩包）、`
        + `loose（全部散件，排障用）、archives（只打 deb/rpm 压缩包）。`,
    );
  }
  return layout;
}

/** 从参数里取显式 Linux 目标（--linux deb rpm / -l deb / --linux=deb,rpm）。 */
export function readLinuxTargets(args = []) {
  const index = args.findIndex((arg) => arg === "--linux" || arg === "-l");
  if (index >= 0) {
    const targets = [];
    for (let cursor = index + 1; cursor < args.length; cursor += 1) {
      const arg = args[cursor];
      if (arg.startsWith("-")) break;
      targets.push(arg.toLowerCase());
    }
    return { explicit: true, targets };
  }
  const inline = args.find((arg) => arg.startsWith("--linux="));
  if (inline) {
    return {
      explicit: true,
      targets: inline
        .slice("--linux=".length)
        .split(",")
        .map((target) => target.trim().toLowerCase())
        .filter(Boolean),
    };
  }
  return { explicit: false, targets: [] };
}

/**
 * Linux 打包分流计划。返回 null 表示保持单次调用；否则返回每次运行的描述
 * （完整配置文件名 + 目标参数 + 是否压缩包模式）。
 *
 * 分流只在「Linux 目标 + 不传 --linux + 没选 loose」时发生；--dir 维持单次散件。
 */
export function planLinuxPackaging({ platform, args = [], env = process.env }) {
  if (platform !== "linux") return null;
  if (args.includes("--dir")) return null;

  const layout = readLinuxLayout({ args, env });
  const linux = readLinuxTargets(args);

  if (layout === "loose") return null;

  if (layout === "archives") {
    if (!linux.explicit || linux.targets.length === 0) {
      throw new Error(
        "--layout=archives 需要显式 deb/rpm 目标（例：--linux deb rpm）；要打全平台目标用默认分流（不传 --linux）。",
      );
    }
    const unsupported = linux.targets.filter((target) => !["deb", "rpm"].includes(target));
    if (unsupported.length > 0) {
      throw new Error(
        `--layout=archives 只支持 deb/rpm，收到：${linux.targets.join(", ")}。`
          + "AppImage 挂载只读，必须散件：用 --layout=loose 或默认分流。",
      );
    }
    return [
      {
        name: "packages",
        configFile: "electron-builder.generated.linux-packages.json",
        targetArgs: [],
        archives: true,
      },
    ];
  }

  // layout 为空或 split：只有不传 --linux 才自动分流。显式 --linux 必须自己给口径，
  // 否则会静默走散件 —— 那正是 deb/rpm 缺压缩包的入口。
  if (linux.explicit) {
    const reason = layout === "split"
      ? "layout=split 不能与显式 --linux 组合：不传 --linux 才会自动分两轮。"
      : "传了 --linux 但没指定打包口径：显式目标会沿用 yml 的散文件语义，deb/rpm 会缺少压缩包（安装后组件不全）。";
    throw new Error(
      `${reason} 不传 --linux 即自动分流（AppImage 散件 + deb/rpm 压缩包）；`
        + "要旧行为加 --layout=loose，只打 deb/rpm 压缩包加 --layout=archives。",
    );
  }

  return [
    {
      name: "appimage",
      configFile: "electron-builder.generated.appimage.json",
      targetArgs: ["--linux", "AppImage"],
      archives: false,
    },
    {
      name: "packages",
      configFile: "electron-builder.generated.linux-packages.json",
      targetArgs: ["--linux", "deb", "rpm"],
      archives: true,
    },
  ];
}

// builder-util deepAssign 的等价实现（对象递归合并、数组并集去重、标量替换）——
// electron-builder 的 extends 走的就是这套语义（尤其 uat 的 protocols 是「并集」进
// prod 的 openwork scheme 之上的，不能改成替换）。分流模式需要把覆盖应用到解析后的
// yml 再整体落盘，所以在这里复制一份；builder-util 是间接依赖，不能直接 import。
function deepAssign(target, source) {
  if (source == null) return target;
  for (const key of Object.getOwnPropertyNames(source)) {
    const value = source[key];
    if (value === undefined) continue;
    const prev = target[key];
    const bothObjects =
      prev != null
      && value != null
      && !Array.isArray(prev)
      && !Array.isArray(value)
      && (typeof prev === "object" || typeof prev === "function")
      && (typeof value === "object" || typeof value === "function");
    if (prev == null || value == null || !bothObjects) {
      target[key] =
        Array.isArray(prev) && Array.isArray(value)
          ? Array.from(new Set(prev.concat(value)))
          : value;
    } else {
      deepAssign(prev, value);
    }
  }
  return target;
}

/**
 * 分流模式下生成一份完整配置：解析后的 yml + 版本/身份覆盖（与单跑模式的 extends
 * 生成物语义一致），再按模式替换 linux.extraResources。返回可 JSON 序列化的对象。
 */
export function buildLinuxPackagingConfig({ ymlConfig, overrides, archives, arch = process.arch }) {
  const config = deepAssign(structuredClone(ymlConfig), structuredClone(overrides));
  if (archives && config.linux?.extraResources) {
    config.linux = {
      ...config.linux,
      extraResources: deriveLinuxArchiveExtraResources(config.linux.extraResources),
    };
  }
  return config;
}
