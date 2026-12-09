/**
 * 目录身份（「两个路径是否同一个目录」）的唯一判定口径。
 *
 * 纯逻辑：**不 import 任何模块**（连 `node:` 都不用），因此渲染层（Vite bundle）与
 * `bun build --target node` 内联出来的 opencode 插件 bundle 都能安全引用；需要真实文件系统
 * 语义（符号链接解析）的调用方通过 `options.realpath` 注入自己的实现（server 侧注入
 * `realpathBestEffort`）。
 *
 * 三类必须分开的事实（见 `docs/designs/cold-hot-session-port.md` §3.28）：
 * - **身份键**：比较用，规范形 + 大小写折叠 → {@link directoryComparisonKey}；
 * - **传输拼写**：发给引擎/写登记表用，只做「剥扩展前缀」这类必需归一，**绝不折叠**；
 * - **包含/归属**：前缀 + 最长匹配，需要 `sep` 与 realpath → {@link directoryWithin} /
 *   {@link findLongestOwningIndex}。
 * 历史上三者混用或各写一份，造成过「释放屏障每次耗尽 25s」与「同一目录判成两个」两类事故。
 *
 * 另有第四件事：**HTTP 头传输形态**（`x-opencode-directory` 的编解码）→
 * {@link encodeOpencodeDirectoryHeader} / {@link decodeOpencodeDirectoryHeader}。它不属于身份
 * 判定，但同样只能有一份实现：非 ASCII 目录原样上头会让请求在构造 Headers 时直接失败。
 */

/** 运行时平台；浏览器（`process` 不存在）下返回 `""`，按「区分大小写」这一保守口径处理。 */
function currentPlatform() {
  if (typeof process === "undefined" || !process || typeof process.platform !== "string") return "";
  return process.platform;
}

/**
 * 该平台的路径比较是否区分大小写。
 *
 * macOS 默认卷（APFS/HFS+ 默认格式化）与 Windows 都不区分大小写，Linux 默认区分。未知平台按
 * 区分大小写处理（保守：宁可判成两个目录，也不把两个真实目录合并）。
 *
 * 代价（有意接受）：在**区分大小写**的 macOS 卷上，`/ws/Foo` 与 `/ws/foo` 会被当成同一目录。
 * 该卷形态需要用户手工格式化才会出现，而反过来的误判代价更高——2026-09-18 真机实测：桌面端登记的
 * 工作区路径是小写，引擎按磁盘真实大小写上报，大小写敏感的比较会让释放屏障永远等不到事件。
 */
export function directoryComparisonIsCaseSensitive(platform = currentPlatform()) {
  const value = platform ?? currentPlatform();
  return value !== "darwin" && value !== "win32";
}

const VERBATIM_UNC_RE = /^(?:\\\\\?\\|\/\/\?\/)UNC[\\/]/i;
const VERBATIM_DRIVE_RE = /^(?:\\\\\?\\|\/\/\?\/)[a-zA-Z]:[\\/]/;

/**
 * 去掉 Windows 扩展长度前缀（`\\?\` 与 `/ ? /` 两种写法）。
 *
 * UNC 形式归一回 `\\server\share`（网络路径语义不能丢）；盘符形式归一回 `C:\...`；
 * 其余只剥前缀。注意顺序：UNC 必须比盘符先判，否则 `\\?\UNC\...` 会被当成普通前缀。
 */
export function stripWindowsVerbatimPrefix(input) {
  const value = String(input ?? "");
  if (VERBATIM_UNC_RE.test(value)) return `\\\\${value.slice(8)}`;
  if (VERBATIM_DRIVE_RE.test(value)) return value.slice(4);
  return value.replace(/^\\\\\?\\/, "").replace(/^\/\/\?\//, "");
}

/**
 * 把路径的**每一层重拼成磁盘上的真实大小写**（readdir 由调用方注入，本体保持零依赖）。
 *
 * 为什么需要它：桌面端登记表把工作区路径归一小写（`normalizeWorkspaceKey`，为的是 mac/Linux
 * 上大写路径不被误拒），引擎上报的却是**磁盘真实大小写**。在不区分大小写的平台上，身份键折叠
 * 大小写就能对上；但在 Linux（大小写敏感，折叠会把两个真实目录合并，因此刻意不折）上两者仍不
 * 相等。按磁盘拼写归一让两侧在**任何平台**都收敛到同一个字符串，同时不必放弃「Linux 区分大小写」。
 *
 * best-effort：任一层读不到（权限、不存在、不是目录）或该层没有大小写不同的匹配项时，
 * **整条路径保持原拼写**（不做部分改写——部分改写会产生一个新的、两侧都不认的第三种拼写）。
 * 只处理 POSIX 绝对路径；Windows 盘符/UNC 形态由身份键的平台折叠覆盖，这里原样返回。
 */
export function onDiskDirectorySpellingBestEffort(input, readdir) {
  const value = String(input ?? "").trim();
  if (!value.startsWith("/") || typeof readdir !== "function") return value;
  const parts = value.split("/").filter((part) => part !== "");
  if (parts.length === 0) return value;
  const matchPart = (entries, part) => {
    if (!Array.isArray(entries)) return null;
    if (entries.includes(part)) return part;
    const folded = entries.find((entry) => typeof entry === "string" && entry.toLowerCase() === part.toLowerCase());
    return typeof folded === "string" ? folded : null;
  };
  let current = "/";
  for (const part of parts) {
    if (current === null) return value;
    let entries;
    try {
      entries = readdir(current);
    } catch {
      return value;
    }
    let match = matchPart(entries, part);
    if (match === null) {
      // 读一次缓存里没有：可能是**刚创建**的目录（调用方的 readdir 带缓存）或真的不存在。
      // 让调用方刷新一次再判；仍然没有才放弃（best-effort 保持原拼写）。
      try {
        entries = readdir(current, { refresh: true });
      } catch {
        return value;
      }
      match = matchPart(entries, part);
      if (match === null) return value;
    }
    current = current === "/" ? `/${match}` : `${current}/${match}`;
  }
  return current;
}

/** 目录的**规范形**：剥扩展前缀、按需统一分隔符、剥尾分隔符；**不折叠大小写**。
 *
 * `separators`：
 * - `"platform"`（缺省）：只在 win32 把 `\` 统一成 `/`。POSIX 上反斜杠是合法文件名字符，
 *   统一了就会把两个不同目录混成一个；
 * - `"forward"`：任何平台都统一成 `/`（渲染层/router 历来如此，且它们处理的是「传输拼写」）。
 *
 * 空输入返回 `""`；非空输入剥完尾分隔符后至少保留一个字符（`"/"`、`"//"` 都返回 `"/"`）。
 */
export function normalizedDirectoryPath(input, options = {}) {
  const platform = options.platform ?? currentPlatform();
  const separators = options.separators ?? "platform";
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return "";
  let value = stripWindowsVerbatimPrefix(trimmed);
  if (separators === "forward" || platform === "win32") value = value.replaceAll("\\", "/");
  const withoutTrailing = value.replace(/\/+$/, "");
  return withoutTrailing === "" ? "/" : withoutTrailing;
}

/**
 * 目录的**比较键**（身份键）：规范形之上再按大小写口径折叠。
 *
 * `caseSensitive` 显式给出时以它为准（渲染层拿不到 `process.platform`，用 `navigator` 判定后
 * 显式传入；server 侧 `directoryWithin` / `resolveOwningWorkspace` 本来就把 `caseSensitive`
 * 当参数透传）。缺省跟随平台。
 *
 * 与「符号链接」的关系：本函数只做字符串归一，**不解析符号链接**。`realpath` 也不会顺手折叠
 * 大小写——Node 的 `fs.realpathSync` 保留调用方大小写（`.native` 才归一），因此大小写折叠必须
 * 由比较键负责，不能指望调用方先做过 realpath。
 */
export function directoryComparisonKey(input, options = {}) {
  const spelling = options.spelling;
  const spelled = spelling ? spelling(String(input ?? "")) : input;
  const normalized = normalizedDirectoryPath(spelled, options);
  const platform = options.platform ?? currentPlatform();
  const caseSensitive = options.caseSensitive ?? directoryComparisonIsCaseSensitive(platform);
  return caseSensitive ? normalized : normalized.toLowerCase();
}

/**
 * HTTP 头上携带目录的**编解码唯一口径**（`x-opencode-directory` 的值）。
 *
 * 为什么必须编码：fetch 的 header 值是 ByteString，非 ASCII 字符（中文盘符/用户名、全角标点）
 * 在构造 Headers 时就抛 TypeError，请求**根本发不出去**。现场（2026-09-28 Linux 打包版）：
 * 工作区路径含 `数据盘1/2、mobilework`，`initializeOpencodeInstanceAndWait` 原样塞头 ⇒
 * `Cannot convert argument to a ByteString` ⇒ 实例初始化永远失败 ⇒ 技能永不生效。
 * 百分号编码后头值是纯 ASCII，跨 HTTP 与二级代理都安全；读侧解码回原路径。
 *
 * Windows 处理：引擎**原样**读这个头，而反斜杠在 header 传输中会被剥掉（`C:\Users\x` 到达时是
 * `C:Usersx`，引擎的 `absolute()` 判 "Path is not absolute"）。统一换成 `/`——引擎在 win32 上
 * 直接接受 `C:/...`；这个函数只服务于「发给引擎的目录头」，POSIX 平台上的输入不会带反斜杠，
 * 因此**不按平台分支**，两侧行为一致、测试也不必依赖宿主平台。
 *
 * 两种传输形态都接受：opencode SDK 自己就是 `encodeURIComponent`（`createOpencodeClient`），
 * 渲染层与代理沿用同一形态；早期实现曾原样发送，所以读侧不能假设一定带百分号。
 */
export function encodeOpencodeDirectoryHeader(directory) {
  const trimmed = String(directory ?? "").trim();
  if (!trimmed) return "";
  const normalized = trimmed.replaceAll("\\", "/");
  // 落单代理项（非 UTF-8 文件名在 Node 里会变成这种字符串）会让 encodeURIComponent 抛 URIError：
  // 折叠成 U+FFFD 也要把请求发出去，让引擎的目录比较去判不一致。
  const wellFormed = typeof normalized.toWellFormed === "function" ? normalized.toWellFormed() : normalized;
  return /[^\x00-\x7F]/.test(wellFormed) ? encodeURIComponent(wellFormed) : wellFormed;
}

/**
 * 解码 `x-opencode-directory` 头值。只在该值**确实像**百分号编码时才解码：
 * 裸路径（如目录名里含字面量 `%`）原样返回；解码失败（半截转义序列，旧口径会抛 URIError
 * 打断整个代理）也原样返回。
 */
export function decodeOpencodeDirectoryHeader(value) {
  const trimmed = String(value ?? "").trim();
  if (!/%[0-9A-Fa-f]{2}/.test(trimmed)) return trimmed;
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

/**
 * 按调用方给定的 `sep` 循环剥尾分隔符（与只认 `/` 的 {@link normalizedDirectoryPath} 不同：
 * 这里 `sep` 由调用方按平台提供，比如 win32 传 `"\\"`）。
 */
export function stripTrailingSeparator(input, sep) {
  let end = input.length;
  while (end > 0 && input.slice(end - sep.length, end) === sep) end -= sep.length;
  return input.slice(0, end);
}

/**
 * `directory` 是否就是 `root` 或落在 `root` 子树内（`sep` 前缀比较，防 `/ws/root-other`
 * 被误判成 `/ws/root` 的子目录）。
 *
 * - `realpath`：注入的归一化/解析函数（server 传 `realpathBestEffort`；渲染层可直接传自己的
 *   目录归一函数）。两侧都会过它，避免「一侧解析、另一侧原样」的不对称。
 * - `onMismatch`：**未命中**时以原始 `directory` 回调（调用方用于按目录去重的告警），
 *   不改变返回值。
 */
export function directoryWithin(directory, root, sep, options = {}) {
  if (!directory) return false;
  const realpath = options.realpath;
  const platform = options.platform ?? currentPlatform();
  const caseSensitive = options.caseSensitive ?? directoryComparisonIsCaseSensitive(platform);
  const spelling = options.spelling;
  const normalize = (input) => {
    const stripped = stripWindowsVerbatimPrefix(input);
    const spelled = spelling ? spelling(stripped) : stripped;
    const resolved = realpath ? realpath(spelled) : spelled;
    const value = String(resolved ?? "");
    const withoutTrailing = stripTrailingSeparator(value, sep);
    const normalized = withoutTrailing || (value.startsWith(sep) ? sep : "");
    return caseSensitive ? normalized : normalized.toLowerCase();
  };
  const normalizedRoot = normalize(root);
  if (!normalizedRoot) return false;
  const normalizedDirectory = normalize(directory);
  const rootPrefix = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;
  const within =
    normalizedDirectory === normalizedRoot ||
    normalizedDirectory.startsWith(rootPrefix);
  if (!within && options.onMismatch) options.onMismatch(directory);
  return within;
}

/**
 * 在 `roots` 中找**最具体**（归一化后最长）的包含 `directory` 的根，返回下标；没有则 -1。
 *
 * 长度比较必须与包含判定用同一套归一化：只比裸路径长度时，带多余尾分隔符或扩展前缀的登记根会
 * 凭长度赢过嵌套子工作区（2026-09-18 实测 `/ws/root////` 赢过 `/ws/root/a`）。
 * 空串根不参与（纯远程工作区）。
 */
export function findLongestOwningIndex(directory, roots, sep, options = {}) {
  if (!directory) return -1;
  const realpath = options.realpath;
  let bestIndex = -1;
  let bestLength = -1;
  for (let index = 0; index < roots.length; index += 1) {
    const root = typeof roots[index] === "string" ? roots[index].trim() : "";
    if (!root) continue;
    if (!directoryWithin(directory, root, sep, options)) continue;
    const stripped = stripWindowsVerbatimPrefix(root);
    const resolved = realpath ? realpath(stripped) : stripped;
    const comparable = directoryComparisonKey(resolved, {
      platform: options.platform,
      caseSensitive: options.caseSensitive,
      spelling: options.spelling,
    });
    if (comparable.length > bestLength) {
      bestLength = comparable.length;
      bestIndex = index;
    }
  }
  return bestIndex;
}

/** 同 {@link findLongestOwningIndex}，返回命中的根（原拼写）；没有则 `null`。 */
export function findLongestOwningRoot(directory, roots, sep, options = {}) {
  const index = findLongestOwningIndex(directory, roots, sep, options);
  return index < 0 ? null : roots[index];
}
