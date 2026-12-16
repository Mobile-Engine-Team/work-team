/**
 * LibreOffice sidecar 裁剪 + 冒烟校验。
 *
 * 我们只用 soffice 做一件事:headless `--convert-to pdf`(工作区 ppt/pptx/pptm 预览,
 * 见 apps/server/src/office-pdf-converter.ts)。官方安装包是给交互式办公套件用的,
 * 离线帮助、词典扩展、剪贴画、模板向导、内置 Python 脚本引擎、21 套 UI 图标主题
 * 全都跟这条路径无关。
 *
 * 之所以值得删,不是为了省磁盘,而是为了 **macOS 打包时间**:`@electron/osx-sign`
 * 的 walkAsync() 要递归 stat 整棵 .app 树,codesign 要逐个 Mach-O 签名,公证还要把
 * 整包上传给 Apple 扫描 —— 这些成本按 **文件数** 走,不按体积走。完整包是
 * 20538 个文件 / 772 MB,其中 help(8298) + Python.framework(5647) + extensions(2107)
 * 就占了 78%,而这三项一个都用不上。裁剪后约 3800 个文件 / 435 MB。
 *
 * 实测(macOS aarch64,25.8.7):裁剪前后把同一份 pptx 转成 PDF,输出字节数完全一致,
 * 内嵌字体(FontFile2)照常,保真度没有变化。
 */
import { spawnSync } from "child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "fs";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import { pathToFileURL } from "url";

/** 冒烟转换超时:CI runner 上首次冷启动(建 profile)可能要十几秒。 */
const SMOKE_TIMEOUT_MS = 120_000;
/** soffice 返回后再等 PDF 落盘的上限(Windows launcher 会提前返回)。 */
const PDF_WAIT_MS = 60_000;

/**
 * 裁剪清单修订号。改 `libreofficeTrimEntries` 时递增,写入 sidecar marker
 * (`…-trim<N>`),避免本地/缓存命中旧目录、留下已从清单拿掉的残留
 * (例如删 firebird 后悬空的 Frameworks/intl/fbintl.conf)。
 */
export const LIBREOFFICE_TRIM_REVISION = 2;

/**
 * 裁剪清单,路径相对 sidecar 根(`<sidecars>/libreoffice`)。
 *
 * macOS 是 .app 包布局,win/linux 是同一套 program|share|help 布局,对应关系:
 *   Contents/Resources/<x>                  ↔ share/<x>
 *   Contents/Resources/help                 ↔ help
 *   Contents/Frameworks/LibreOfficePython…  ↔ program/python-core-*
 *   Contents/Resources/java                 ↔ program/classes
 *
 * 基名里的 `*` 按同级目录内的通配展开(`python-core-<版本号>`、`images_*.zip`)。
 * 不存在的条目直接跳过,所以两套布局共用一张表也无妨 —— 真正删掉了什么以
 * `[prepare-sidecar] trimmed …` 日志为准。
 *
 * **没有**裁剪的东西及原因:
 * - `share/fonts`(53 MB):PDF 导出要内嵌字形,删了中西文都会掉字。
 * - `share/config/soffice.cfg`(36 MB)、`share/registry`:配置 schema,启动即读。
 * - `LICENSE` / `NOTICE` / `CREDITS.fodt`:MPL/AGPL 归属声明,合规要留。
 * - `program/` 下的 .so/.dylib:libmergedlo 等是转换主体,依赖关系不透明,不碰。
 */
export function libreofficeTrimEntries(isDarwinTarget) {
  const share = isDarwinTarget ? "LibreOffice.app/Contents/Resources" : "share";
  return [
    // 离线帮助。mac 8298 个文件 / 60 MB,linux 5496 个 / 25 MB,headless 永远读不到。
    isDarwinTarget ? `${share}/help` : "help",
    // 词典 / 断词 / 同义词 + nlpsolver 等捆绑扩展。拼写检查只作用于交互式编辑,
    // 不参与 PDF 导出;Impress 默认也不开自动断词,故不影响排版。
    `${share}/extensions`,
    // 剪贴画、演示模板、文档向导:只有交互式「新建文档」才用得到。
    `${share}/gallery`,
    `${share}/template`,
    `${share}/wizards`,
    // Base 的嵌入式数据库引擎。
    `${share}/firebird`,
    // mac 上 Firebird 字符集库落在 Frameworks/intl/;删掉 Resources/firebird 后会留下
    // 指向它的悬空 symlink(fbintl.conf → ../../Resources/firebird/fbintl.conf)。
    // @electron/osx-sign 递归 stat 跟随链接 → ENOENT,mac 签名失败(Action 30895635023)。
    // win/linux 的 fbintl 已在 share/firebird 里一并删掉,无对应残留。
    ...(isDarwinTarget ? ["LibreOffice.app/Contents/Frameworks/intl"] : []),
    // 随包 README。
    isDarwinTarget ? `${share}/readmes` : "readmes",
    // 21 套 UI 图标主题(71 MB)。headless 不画界面。
    `${share}/config/images_*.zip`,
    // 内置 Python 脚本引擎。mac 单这一项就 5647 个文件 / 111 MB,只服务宏与 UNO 脚本。
    isDarwinTarget ? "LibreOffice.app/Contents/Frameworks/LibreOfficePython.framework" : "program/python-core-*",
    // Java 类库(报表构建器、部分向导宏)。LibreOffice 没有 JRE 也能正常转换。
    isDarwinTarget ? `${share}/java` : "program/classes",
  ];
}

/** 统计一个路径下的文件数与字节数(不跟随符号链接,链接自身算 1 个文件)。 */
function measurePath(target) {
  let stats;
  try {
    stats = statSync(target, { throwIfNoEntry: false });
  } catch {
    return { files: 0, bytes: 0 };
  }
  if (!stats) return { files: 0, bytes: 0 };
  if (!stats.isDirectory()) return { files: 1, bytes: stats.size };

  let files = 0;
  let bytes = 0;
  const stack = [target];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const next = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(next);
        continue;
      }
      files += 1;
      try {
        bytes += statSync(next, { throwIfNoEntry: false })?.size ?? 0;
      } catch {
        /* 悬空链接等,按 0 计 */
      }
    }
  }
  return { files, bytes };
}

/** 把可能含 `*` 的相对条目展开成实际存在的绝对路径列表。 */
export function expandTrimEntry(loDir, relative) {
  const absolute = join(loDir, relative);
  const base = basename(relative);
  if (!base.includes("*")) return existsSync(absolute) ? [absolute] : [];

  const parent = dirname(absolute);
  // `*` 只做同级通配,不跨目录;其余字符按字面量转义。
  const pattern = new RegExp(`^${base.split("*").map(escapeRegExp).join(".*")}$`);
  let names;
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  return names.filter((name) => pattern.test(name)).map((name) => join(parent, name));
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 同步轮询等文件出现**并写完**。prepare-sidecar.mjs 通篇是同步脚本(没有一处 await),
 * 所以这里用 Atomics.wait 做同步 sleep,而不是把整条调用链改成 async。
 *
 * 只等「存在」不够:soffice 提前返回时 PDF 可能才写了一半,后面的大小校验会误判成
 * 「字体被裁没了」。要求连续两次采样大小一致且非 0,才算写完。
 */
function waitForFile(path, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  let lastSize = -1;
  for (;;) {
    const size = statSync(path, { throwIfNoEntry: false })?.size ?? -1;
    if (size > 0 && size === lastSize) return true;
    lastSize = size;
    if (Date.now() >= deadline) return false;
    Atomics.wait(sleeper, 0, 0, 250);
  }
}

/**
 * 就地裁剪已解包的 LibreOffice sidecar,返回删了什么、省了多少。
 *
 * 注意:在 macOS 上删 .app 内的文件会让 LibreOffice 自带的 TDF 签名失效。这没问题,
 * electron-builder/osx-sign 的应用级签名随后会用我们自己的证书重签全部二进制内容
 * （按内容嗅探，含嵌套 Mach-O），`--force` 会直接替换 `_CodeSignature`。
 */
export function trimLibreofficeSidecar(loDir, { isDarwinTarget }) {
  const removed = [];
  let files = 0;
  let bytes = 0;

  for (const relative of libreofficeTrimEntries(isDarwinTarget)) {
    for (const target of expandTrimEntry(loDir, relative)) {
      const measured = measurePath(target);
      rmSync(target, { recursive: true, force: true });
      removed.push(target.slice(loDir.length + 1));
      files += measured.files;
      bytes += measured.bytes;
    }
  }

  return { removed, files, bytes };
}

/**
 * 探一次随包 soffice 能不能在这台机器上跑起来（架构 / glibc / 依赖库是否匹配）。
 *
 * 冒烟本身是「裁剪有没有删错」的安全网，但它只能证明**本机可运行**的 sidecar 没被裁坏。
 * 飞腾 aarch64（glibc 2.28）上随包 25.8.7 本来就跑不起来：
 * `/lib/aarch64-linux-gnu/libc.so.6: version 'GLIBC_2.34' not found (required by program/soffice.bin)`。
 * 那不是裁剪回归，不该把整次出包判失败。
 */
export function probeSoffice(sofficeBin, { run = spawnSync } = {}) {
  const result = run(sofficeBin, ["--version"], { encoding: "utf8", timeout: 30_000 });
  if (result?.error) {
    return { canRun: false, reason: `soffice --version 无法启动：${result.error.message}` };
  }
  if (result?.status !== 0) {
    const detail = `${(result.stderr ?? "").trim() || (result.stdout ?? "").trim()}`.slice(-500);
    return {
      canRun: false,
      reason: `soffice --version 退出码 ${result.status ?? "unknown"}${detail ? `：${detail}` : ""}`,
    };
  }
  return { canRun: true, version: String(result.stdout ?? "").trim() };
}

/**
 * 冒烟执行策略，唯一判定点：
 * - `MOBILEWORK_LIBREOFFICE_SMOKE=1`：用户显式要求校验，必须真跑，失败即失败；
 * - `MOBILEWORK_LIBREOFFICE_TRUST_TREE=1`：信任已有 sidecar 树，跳过冒烟（原本的复用语义）；
 * - 其余：先探测本机能否运行随包 soffice，跑不起来就跳过并打印原因（不算失败）。
 */
export function decideSofficeSmoke({ sofficeBin, env = process.env, run = spawnSync } = {}) {
  if (env.MOBILEWORK_LIBREOFFICE_SMOKE?.trim() === "1") {
    return { shouldRun: true, reason: "MOBILEWORK_LIBREOFFICE_SMOKE=1：显式要求校验" };
  }
  if (env.MOBILEWORK_LIBREOFFICE_TRUST_TREE?.trim() === "1") {
    return {
      shouldRun: false,
      skipReason: "MOBILEWORK_LIBREOFFICE_TRUST_TREE=1：复用已有 sidecar 树，跳过 LibreOffice 冒烟",
    };
  }
  if (!sofficeBin) return { shouldRun: false, skipReason: "未找到随包 soffice，跳过 LibreOffice 冒烟" };
  const probe = probeSoffice(sofficeBin, { run });
  if (!probe.canRun) {
    return {
      shouldRun: false,
      skipReason: `随包 LibreOffice 在本机无法运行（${probe.reason}），跳过冒烟校验；`
        + "设 MOBILEWORK_LIBREOFFICE_SMOKE=1 可强制校验",
    };
  }
  return { shouldRun: true, version: probe.version };
}

/**
 * 冒烟校验:用裁剪后的 soffice 把最小 pptx 夹具转成 PDF。
 *
 * 这是裁剪唯一的安全网 —— 我们在删第三方运行时的文件,靠人肉 review 判断「这个目录
 * 用不到」是不够的。每个平台的 runner 在打包前跑一次真实转换,删错了立刻暴露,而不是
 * 等到用户预览 pptx 才发现。失败时抛错,由调用方按「LibreOffice 不打包」降级处理。
 */
export function smokeTestSoffice(sofficeBin, fixturePath) {
  if (!existsSync(fixturePath)) {
    throw new Error(`soffice smoke fixture missing at ${fixturePath}`);
  }

  const workDir = mkdtempSync(join(tmpdir(), "mw-lo-smoke-"));
  try {
    const outDir = join(workDir, "out");
    const profileDir = join(workDir, "profile");
    mkdirSync(outDir, { recursive: true });
    // 独立 UserInstallation,避免撞上构建机上已有的 soffice profile 锁
    // (与 apps/server/src/office-pdf-converter.ts 的做法一致)。
    const result = spawnSync(
      sofficeBin,
      [
        "--headless",
        "--norestore",
        `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
        "--convert-to",
        "pdf",
        "--outdir",
        outDir,
        fixturePath,
      ],
      { encoding: "utf8", timeout: SMOKE_TIMEOUT_MS },
    );

    if (result.error) throw new Error(`soffice smoke spawn failed: ${result.error.message}`);

    // 以产物为准而不是以退出码为准:Windows 的 soffice.exe 是个 launcher,某些调用下会
    // 先于转换完成返回。退出码只在 PDF 始终没出现时才拿来做错误信息。
    const pdfPath = join(outDir, `${basename(fixturePath).replace(/\.pptx$/i, "")}.pdf`);
    if (!waitForFile(pdfPath, PDF_WAIT_MS)) {
      throw new Error(
        `soffice smoke produced no PDF at ${pdfPath} (exit ${result.status}): ` +
          `${(result.stderr ?? "").trim().slice(-2000)}`,
      );
    }
    const pdf = readFileSync(pdfPath);
    if (!pdf.subarray(0, 5).toString("latin1").startsWith("%PDF-")) {
      throw new Error(`soffice smoke output is not a PDF (${pdf.length} bytes)`);
    }
    // 一页带文字的幻灯片导出后必然内嵌字形子集;远小于此说明字体资源被删过头,
    // 转换「成功」了但页面是空的。
    if (pdf.length < 4096) {
      throw new Error(`soffice smoke output suspiciously small (${pdf.length} bytes) — fonts likely trimmed away`);
    }
    return { bytes: pdf.length };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
