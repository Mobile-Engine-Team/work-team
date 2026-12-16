import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { LIBREOFFICE_TRIM_REVISION, smokeTestSoffice, trimLibreofficeSidecar } from "./libreoffice-trim.mjs";
import { readDirectory } from "./read-directory.mjs";
import { curlDownloadToFile } from "./ripgrep-sidecar.mjs";
import { resolveTargetTriple } from "./target-triple.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const constantsPath = resolve(scriptDir, "..", "..", "..", "constants.json");

/**
 * 准备随包工具树 <sidecars>/libreoffice：按目标三元组下载官方包 → 解包 → 裁剪 → 真实
 * pptx→PDF 冒烟。LibreOffice 已外置、不进安装包，本模块只服务"LibreOffice 组件包"构建
 * （scripts/build-libreoffice-component.mjs 打包上传，客户端按需下载）。
 * 失败仅告警（原 prepare-sidecar 语义），调用方据 ok 判定是否可用。
 * @returns {{ ok: boolean, entry: string, marker: string }}
 */
export function prepareLibreofficeSidecar({
  sidecarDir,
  targetTriple = resolveTargetTriple(),
  force = false,
  platform = process.platform,
}) {
  const isWindowsTarget = platform === "win32" || targetTriple?.includes("windows") === true;
    const libreofficeVersion = (() => {
      try {
        const parsed = JSON.parse(readFileSync(constantsPath, "utf8"));
        const value = typeof parsed.libreofficeVersion === "string" ? parsed.libreofficeVersion.trim() : "";
        return value || "25.8.7";
      } catch {
        return "25.8.7";
      }
    })();

    // 构建目标三元组 → 官方 stable 目录资产(子目录 + 文件名 + 解包方式)。
    const loAsset = (() => {
      const v = libreofficeVersion;
      switch (targetTriple) {
        case "aarch64-apple-darwin":
          return { subdir: "mac/aarch64", name: `LibreOffice_${v}_MacOS_aarch64.dmg`, kind: "dmg" };
        case "x86_64-apple-darwin":
          return { subdir: "mac/x86_64", name: `LibreOffice_${v}_MacOS_x86-64.dmg`, kind: "dmg" };
        case "x86_64-pc-windows-msvc":
          return { subdir: "win/x86_64", name: `LibreOffice_${v}_Win_x86-64.msi`, kind: "msi" };
        case "aarch64-pc-windows-msvc":
          return { subdir: "win/aarch64", name: `LibreOffice_${v}_Win_aarch64.msi`, kind: "msi" };
        case "x86_64-unknown-linux-gnu":
          return { subdir: "deb/x86_64", name: `LibreOffice_${v}_Linux_x86-64_deb.tar.gz`, kind: "deb" };
        case "aarch64-unknown-linux-gnu":
          return { subdir: "deb/aarch64", name: `LibreOffice_${v}_Linux_aarch64_deb.tar.gz`, kind: "deb" };
        default:
          return null;
      }
    })();

    const isDarwinTarget = targetTriple?.includes("darwin") === true;
    const loDir = join(sidecarDir, "libreoffice");
    const loEntry = isWindowsTarget
      ? join(loDir, "program", "soffice.exe")
      : isDarwinTarget
        ? join(loDir, "LibreOffice.app", "Contents", "MacOS", "soffice")
        : join(loDir, "program", "soffice");
    const loMarker = join(loDir, ".mobilework-libreoffice-version");
    // 排查保真度问题时可以 MOBILEWORK_LIBREOFFICE_NO_TRIM=1 打一个完整包对照。裁剪状态
    // + 清单修订号进 marker,否则切换开关或改清单后会命中上一次的缓存目录。
    const loTrim = process.env.MOBILEWORK_LIBREOFFICE_NO_TRIM?.trim() !== "1";
    const loWantMarker = `${libreofficeVersion}-${targetTriple ?? "unknown"}-${loTrim ? `trim${LIBREOFFICE_TRIM_REVISION}` : "full"}`;
    const loOk =
      existsSync(loEntry) && existsSync(loMarker) && readFileSync(loMarker, "utf8").trim() === loWantMarker;

    // 解包依赖构建机平台工具(dmg→hdiutil、msi→msiexec、deb→ar/tar),跨平台构建
    // 目标与宿主不一致时只能跳过(prepare-sidecar 本就跑在 per-OS runner 上)。
    const loSupportedHost =
      (loAsset?.kind === "dmg" && process.platform === "darwin") ||
      (loAsset?.kind === "msi" && process.platform === "win32") ||
      (loAsset?.kind === "deb" && process.platform === "linux");

    if (loOk && !force) {
      console.log(`[libreoffice] LibreOffice already present (${loWantMarker})`);
    } else if (!loAsset) {
      console.warn(
        `[libreoffice] no LibreOffice asset mapping for triple '${targetTriple}' — skipping libreoffice sidecar`,
      );
    } else if (!loSupportedHost) {
      console.warn(
        `[libreoffice] LibreOffice ${loAsset.kind} extraction needs a matching host (current: ${process.platform}) — skipping libreoffice sidecar`,
      );
    } else {
      const stamp = Date.now();
      const archivePath = join(tmpdir(), `mw-lo-${stamp}-${loAsset.name}`);
      try {
        mkdirSync(sidecarDir, { recursive: true });
        // 下载源约定与其他 sidecar 一致:国内默认走清华 TUNA 镜像,CI(海外 runner)
        // 用 MOBILEWORK_LIBREOFFICE_MIRROR 覆盖为官方源。base 后统一拼
        // stable/<ver>/<subdir>/<asset>(TUNA 与官方 stable 目录结构一致)。
        const loMirrors = [
          process.env.MOBILEWORK_LIBREOFFICE_MIRROR?.trim(),
          "https://mirrors.tuna.tsinghua.edu.cn/libreoffice/libreoffice/",
          "https://download.documentfoundation.org/libreoffice/",
        ]
          .filter(Boolean)
          .map((mirror) => mirror.replace(/\/?$/, ""))
          .filter((mirror, index, self) => self.indexOf(mirror) === index);
        let downloadOk = false;
        let lastLoUrl = "";
        for (const loMirror of loMirrors) {
          const loUrl = `${loMirror}/stable/${libreofficeVersion}/${loAsset.subdir}/${loAsset.name}`;
          lastLoUrl = loUrl;
          console.log(`[libreoffice] downloading LibreOffice from ${loUrl}`);
          const dlr = curlDownloadToFile(loUrl, archivePath);
          if (dlr.status === 0 && existsSync(archivePath)) {
            downloadOk = true;
            break;
          }
          try {
            unlinkSync(archivePath);
          } catch {
            /* ignore */
          }
        }
        if (!downloadOk) {
          throw new Error(`download failed (last url: ${lastLoUrl}, tried ${loMirrors.length} mirror(s))`);
        }

        if (loAsset.kind === "dmg") {
          const mountPoint = join(tmpdir(), `mw-lo-dmg-${stamp}`);
          mkdirSync(mountPoint, { recursive: true });
          const attach = spawnSync(
            "hdiutil",
            ["attach", "-nobrowse", "-readonly", "-mountpoint", mountPoint, archivePath],
            { stdio: "inherit" },
          );
          if (attach.status !== 0) throw new Error("hdiutil attach failed");
          try {
            const appSrc = join(mountPoint, "LibreOffice.app");
            if (!existsSync(appSrc)) throw new Error("LibreOffice.app not found in dmg");
            if (existsSync(loDir)) rmSync(loDir, { recursive: true, force: true });
            mkdirSync(loDir, { recursive: true });
            // verbatimSymlinks: 保持 .app 内相对符号链接,避免被解析成临时挂载点下的
            // 绝对路径(挂载点随后被 detach+删除,链接会悬空,同 CPython/Node 段教训)。
            cpSync(appSrc, join(loDir, "LibreOffice.app"), { recursive: true, verbatimSymlinks: true });
          } finally {
            spawnSync("hdiutil", ["detach", mountPoint, "-force"], { stdio: "inherit" });
            rmSync(mountPoint, { recursive: true, force: true });
          }
        } else if (loAsset.kind === "msi") {
          const extractDir = join(tmpdir(), `mw-lo-msi-${stamp}`);
          mkdirSync(extractDir, { recursive: true });
          // 管理安装(/a)把 msi 负载解到 TARGETDIR。**布局不固定**:实测 CI 上 25.8.7 的
          // Win x86-64 包直接产出 "<TARGETDIR>\program\soffice.exe"(无中间目录),而早前
          // 假设的是 "<TARGETDIR>\LibreOffice <ver>\program\"。层级由 MSI 的 Directory 表
          // 决定、随版本可变,故两种都认:先看根,再看下一层。
          // 加 /L*v 详细日志:msiexec 在 CI 上会出现「退出码 0 但负载没落盘」的情况,
          // 只看 status 无法区分它与「解出来了但布局和预期不同」。日志刻意写在
          // TARGETDIR **之外** —— msiexec 会重建 TARGETDIR,写在里面可能被它清掉。
          const msiLogPath = join(tmpdir(), `mw-lo-msi-${stamp}.log`);
          const admin = spawnSync(
            "msiexec",
            ["/a", archivePath, "/qn", `TARGETDIR=${extractDir}`, "/L*v", msiLogPath],
            { stdio: "inherit" },
          );
          if (admin.status !== 0) throw new Error(`msiexec /a failed (status ${admin.status})`);
          const hasSoffice = (dir) => existsSync(join(dir, "program", "soffice.exe"));
          const extractedRoot = hasSoffice(extractDir)
            ? extractDir
            : readdirSync(extractDir, { withFileTypes: true })
                .filter((item) => item.isDirectory())
                .map((item) => join(extractDir, item.name))
                .find(hasSoffice);
          if (!extractedRoot) {
            // 诊断:把 TARGETDIR 的真实布局打出来再抛。此前只报「没找到」,无法判断到底是
            // (a) 目录层级与假设不符(soffice.exe 可能直接在 TARGETDIR 根下)、
            // (b) msiexec 异步返回导致读取时还没落盘、还是 (c) 解包整体失败。
            console.warn(`[libreoffice] LibreOffice msi payload layout under ${extractDir}:`);
            const dumpTree = (dir, depth, prefix) => {
              if (depth > 3) return;
              let names;
              try {
                names = readdirSync(dir, { withFileTypes: true });
              } catch (error) {
                console.warn(`${prefix}<unreadable: ${error?.message ?? error}>`);
                return;
              }
              if (names.length === 0) console.warn(`${prefix}<empty>`);
              for (const item of names.slice(0, 40)) {
                console.warn(`${prefix}${item.name}${item.isDirectory() ? "/" : ""}`);
                if (item.isDirectory()) dumpTree(join(dir, item.name), depth + 1, `${prefix}  `);
              }
              if (names.length > 40) console.warn(`${prefix}… ${names.length - 40} more`);
            };
            dumpTree(extractDir, 1, "  ");
            // soffice.exe 究竟在哪一层:递归找一次并报告,供下一步据实修正查找逻辑。
            const found = [];
            const scan = (dir, depth) => {
              if (depth > 4 || found.length >= 5) return;
              let names;
              try {
                names = readdirSync(dir, { withFileTypes: true });
              } catch {
                return;
              }
              for (const item of names) {
                const full = join(dir, item.name);
                if (item.isDirectory()) scan(full, depth + 1);
                else if (item.name.toLowerCase() === "soffice.exe") found.push(full);
              }
            };
            scan(extractDir, 1);
            console.warn(
              found.length
                ? `[libreoffice] soffice.exe actually found at: ${found.join(", ")}`
                : "[libreoffice] soffice.exe not present anywhere under TARGETDIR (payload likely not extracted)",
            );
            if (existsSync(msiLogPath)) {
              const msiLog = readFileSync(msiLogPath, "utf8");
              console.warn(`[libreoffice] msiexec log tail:\n${msiLog.slice(-4000)}`);
            } else {
              console.warn(`[libreoffice] msiexec wrote no log at ${msiLogPath}`);
            }
            throw new Error("program/soffice.exe not found after msiexec admin install");
          }
          if (existsSync(loDir)) rmSync(loDir, { recursive: true, force: true });
          cpSync(extractedRoot, loDir, { recursive: true, verbatimSymlinks: true });
          // 负载直接落在 TARGETDIR 根时,`msiexec /a` 自己留下的那份精简 MSI 也在同一层,
          // 会被上面的 cpSync 一并拷进 sidecar(白白多出几十 MB,且是个能被双击执行的
          // 安装包)。嵌套布局下 loDir 里不会有 .msi,这次删除是无害的。
          for (const name of readdirSync(loDir)) {
            if (!name.toLowerCase().endsWith(".msi")) continue;
            rmSync(join(loDir, name), { force: true });
            console.log(`[libreoffice] dropped admin-install leftover ${name} from LibreOffice sidecar`);
          }
          rmSync(extractDir, { recursive: true, force: true });
        } else {
          // deb 包没有现成解包器,手工解:tar 解出 DEBS/*.deb,逐个 ar x 解出
          // data.tar.* 再 tar 合并到同一目录,最终取 opt/libreoffice<ver>/ 内容
          // (program/soffice 在其下)。
          const extractDir = join(tmpdir(), `mw-lo-deb-${stamp}`);
          const mergeDir = join(extractDir, "merged");
          mkdirSync(mergeDir, { recursive: true });
          const untar = spawnSync("tar", ["-xzf", archivePath, "-C", extractDir], { stdio: "inherit" });
          if (untar.status !== 0) throw new Error("tar extract of deb bundle failed");
          const debs = readDirectory(extractDir).filter((file) => file.endsWith(".deb"));
          if (!debs.length) throw new Error("no .deb files found in deb bundle");
          for (const [index, deb] of debs.entries()) {
            const debWork = join(extractDir, `deb-${index}`);
            mkdirSync(debWork, { recursive: true });
            const arResult = spawnSync("ar", ["x", deb], { cwd: debWork, stdio: "inherit" });
            if (arResult.status !== 0) throw new Error(`ar x failed for ${deb}`);
            const dataTar = readdirSync(debWork).find((name) => name.startsWith("data.tar."));
            if (!dataTar) throw new Error(`data.tar.* missing in ${deb}`);
            const dataResult = spawnSync("tar", ["-xf", join(debWork, dataTar), "-C", mergeDir], {
              stdio: "inherit",
            });
            if (dataResult.status !== 0) throw new Error(`tar xf ${dataTar} failed`);
          }
          const optDir = join(mergeDir, "opt");
          const loRootName = readdirSync(optDir).find((name) => name.startsWith("libreoffice"));
          if (!loRootName) throw new Error("opt/libreoffice* not found after merging debs");
          if (existsSync(loDir)) rmSync(loDir, { recursive: true, force: true });
          cpSync(join(optDir, loRootName), loDir, { recursive: true, verbatimSymlinks: true });
          rmSync(extractDir, { recursive: true, force: true });
        }

        if (!existsSync(loEntry)) {
          throw new Error(`soffice entry not found at ${loEntry} after extraction`);
        }
        if (!isWindowsTarget) {
          try {
            chmodSync(loEntry, 0o755);
          } catch {
            /* non-fatal */
          }
        }

        if (loTrim) {
          const trimmed = trimLibreofficeSidecar(loDir, { isDarwinTarget });
          console.log(
            `[libreoffice] trimmed LibreOffice sidecar: -${trimmed.files} files / ` +
              `-${(trimmed.bytes / 1024 / 1024).toFixed(0)} MB (${trimmed.removed.join(", ") || "nothing matched"})`,
          );
          if (!existsSync(loEntry)) {
            throw new Error(`soffice entry disappeared at ${loEntry} after trimming`);
          }
        }

        // 裁剪后立刻用真实 pptx 验证转换仍然可用。跳过没意义:prepare-sidecar 只在
        // 宿主 == 目标时才走到这里(loSupportedHost),所以这里的 soffice 一定能跑。
        const smoke = smokeTestSoffice(loEntry, join(scriptDir, "fixtures", "soffice-smoke.pptx"));
        console.log(`[libreoffice] soffice smoke conversion ok (${smoke.bytes} byte pdf)`);

        writeFileSync(loMarker, loWantMarker, "utf8");
        console.log(`[libreoffice] bundled LibreOffice -> ${loDir} (${loWantMarker})`);
      } catch (error) {
        console.warn(
          `[libreoffice] LibreOffice setup errored: ${error} — libreoffice not bundled` +
            (loTrim ? " (若怀疑是裁剪导致,用 MOBILEWORK_LIBREOFFICE_NO_TRIM=1 复现对照)" : ""),
        );
      } finally {
        try {
          unlinkSync(archivePath);
        } catch {
          /* ignore */
        }
      }

  }

  return { ok: existsSync(loEntry), entry: loEntry, marker: loWantMarker };
}
