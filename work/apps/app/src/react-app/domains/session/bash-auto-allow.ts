/**
 * bash 只读命令分级 —— 默认权限下「非变动类」命令免询问自动放行的判定核心
 * （产品需求①：脚本执行动作分级，危害性不大——信息获取 / 工具有效性确认等
 * 非系统操作/非变动类——取消询问）。
 *
 * 判定入口只有一个：`isSafeReadOnlyCommand(command)`。命中 = 该命令可由
 * permission-auto-resolver 后台 reply once、不进权限弹窗；不命中（含一切
 * 解析不了/拿不准的情况）= 照常弹窗 —— **fail-closed，出错方向永远是多问
 * 一次，不是漏放一个**。
 *
 * 名单与防伪装检查的来源（调研结论，见 PRD bash-permission-grading-whitelist）：
 * - 内置清单裁剪自 Claude Code 泄露源码的三份只读校验
 *   （utils/shell/readOnlyCommandValidation.ts 跨平台层、tools/BashTool/
 *   readOnlyValidation.ts Unix 层、tools/PowerShellTool/readOnlyValidation.ts
 *   PowerShell 层），并用官方文档 "Read-only commands" 一节交叉验证；
 *   专家预设（windows-sop-record-replay-expert）的 bash 前缀规则是内部先例。
 * - 防伪装检查（复合拆分 / `$` / 未引号 glob / 重定向 / UNC / cd+git）是
 *   Claude Code 威胁建模（bashPermissions.ts / readOnlyValidation.ts）的
 *   最小子集，防 `git status && rm -rf x` 这类伪装命令混进免询问通道。
 *
 * 与 Claude Code 的差异（刻意收窄）：
 * - 按需规 v1.0 建立命令 + 正向 flag 白名单；未知 flag 默认询问，find 的
 *   -delete/-exec、git diff 的 --ext-diff/--textconv 等变质形态不会漏放；
 *   git branch / tag、sed / sort / awk / xargs 等未进入需规的高歧义命令仍不收；
 * - 没有 AST 解析，用词法扫描（尊重引号）拆分顶层 && || ; | —— 解析不了
 *   一律拒绝（fail-closed），不追求「都能解析」。
 *
 * 纯函数模块：无 React / 无 IO / 无模块级可变状态，全量单测见
 * bash-auto-allow.test.ts。
 */

import { PRIVILEGE_COMMANDS } from "./shell-risk-rules";

/** 命令超过此长度一律弹窗（对齐 Claude Code 的 10000 字符上限）。 */
const MAX_COMMAND_LENGTH = 10_000;
/** 复合命令拆出的段数超过此值一律弹窗。 */
const MAX_SEGMENTS = 50;

/**
 * 安全名单条目。`words` 为小写命令词（首个词完成 .exe/.cmd/.bat/.com 归一），
 * 与段的前几个 token 逐词相等才算命中（词边界天然由分词保证：`ls` 不匹配 `lsof`）。
 */
type SafeEntry = {
  words: string[];
  /** exact：不允许任何额外 token（如 `node --version`）；缺省为前缀匹配，余下 token 是参数。 */
  exact?: boolean;
  /** 无值只读参数；未列出的参数默认拒绝。 */
  flags?: string[];
  /** 必须带值的只读参数，兼容 `--flag value` 与 `--flag=value`。 */
  valueFlags?: string[];
  /** 安全短参数可组合，例如 `ls -la`。 */
  shortFlagChars?: string;
  /** 安全的参数+值紧凑写法，例如 `head -5`、`cut -d,`。 */
  attachedValuePrefixes?: string[];
  /** 允许 `head -5` 这一类纯数字短参数。 */
  numericShortFlag?: boolean;
  /** 除 `-` 外，把 `/` 开头的 token 也按参数校验（Windows 原生命令）。 */
  slashFlags?: boolean;
  /** 该命令的参数不会产生持久副作用，可接受任意参数（仍受整条命令安检约束）。 */
  allowAnyArgs?: boolean;
  /** 是否允许普通位置参数，缺省允许。 */
  allowPositionals?: boolean;
  /** 参数非空时，首个参数须以其中之一开头（`git config` 只认查询形态）。 */
  requireFirstArgs?: string[];
  /** 参数中必须至少出现一个查询形态 flag。 */
  requireAnyArgs?: string[];
  /** 全部参数须精确落在该集合内（大小写不敏感，如 ipconfig 只许 /all）。 */
  argWhitelist?: string[];
  /** 位置参数（不以 `-` 开头）一律拒绝（hostname：带参即改主机名）。 */
  positionalNone?: boolean;
  /** 位置参数必须以 `+` 开头（date：裸数字串在 macOS 是设置系统时间）。 */
  positionalPlusFormat?: boolean;
  /**
   * 位置参数上限（缺省不限）。用于 `uniq` 这类「第二个位置参数是输出文件」的命令：
   * 只允许 `uniq -c file`，拒绝 `uniq file out`。
   */
  maxPositionals?: number;
  /**
   * 参数名大小写敏感（POSIX 命令）。缺省不敏感（PowerShell/Windows）。
   * 必须显式打开：`sort -s` 与 `-S` 是两个参数，大小写不敏感会让 `-s` 吞掉后面的 `-o`。
   */
  caseSensitiveFlags?: boolean;
};

const GIT_HISTORY_FLAGS = [
  "--oneline",
  "--stat",
  "--shortstat",
  "--numstat",
  "--name-only",
  "--name-status",
  "--summary",
  "--patch",
  "--no-patch",
  "--decorate",
  "--no-decorate",
  "--graph",
  "--all",
  "--branches",
  "--tags",
  "--remotes",
  "--reverse",
  "--date-order",
  "--author-date-order",
  "--topo-order",
  "--first-parent",
  "--merges",
  "--no-merges",
  "--walk-reflogs",
  "-p",
];

const GIT_HISTORY_VALUE_FLAGS = [
  "-n",
  "--max-count",
  "--since",
  "--after",
  "--until",
  "--before",
  "--author",
  "--committer",
  "--grep",
  "--format",
  "--pretty",
  "--date",
  "--skip",
];

/* ── 跨平台层：bash 与 PowerShell 行为一致（含 git 只读子命令与 --version 族） ── */
const CROSS_PLATFORM_ENTRIES: SafeEntry[] = [
  {
    words: ["git", "status"],
    flags: [
      "--short", "--branch", "--porcelain", "--long", "--verbose", "--show-stash",
      "--ahead-behind", "--no-ahead-behind", "--ignored", "--no-renames", "-s", "-b",
    ],
    valueFlags: ["--untracked-files", "-u", "--ignore-submodules", "--column", "--find-renames"],
  },
  {
    words: ["git", "diff"],
    flags: [
      "--stat", "--shortstat", "--numstat", "--name-only", "--name-status", "--summary",
      "--patch", "--no-patch", "--cached", "--staged", "--check", "--quiet", "--exit-code",
      "--no-color", "--no-prefix", "--minimal", "--patience", "--histogram", "--binary", "-p",
    ],
    valueFlags: ["--unified", "--color", "--word-diff", "--word-diff-regex", "--submodule", "--relative"],
    attachedValuePrefixes: ["-u"],
  },
  { words: ["git", "log"], flags: GIT_HISTORY_FLAGS, valueFlags: GIT_HISTORY_VALUE_FLAGS },
  { words: ["git", "show"], flags: GIT_HISTORY_FLAGS, valueFlags: GIT_HISTORY_VALUE_FLAGS },
  { words: ["git", "blame"], flags: ["--show-name", "--show-number", "--line-porcelain", "--porcelain", "--reverse"], valueFlags: ["-l", "-L"] },
  { words: ["git", "rev-parse"], flags: ["--git-dir", "--show-toplevel", "--is-inside-work-tree", "--is-bare-repository", "--verify", "--short"] },
  { words: ["git", "describe"], flags: ["--tags", "--always", "--dirty", "--all", "--long", "--exact-match"], valueFlags: ["--match", "--exclude", "--abbrev", "--candidates"] },
  { words: ["git", "stash", "list"] },
  // 只认查询形态：`git config --get x` / `--list`；`git config k v`（写）首参不匹配 → 弹窗。
  {
    words: ["git", "config"],
    flags: ["--list", "-l", "--show-origin", "--show-scope", "--name-only", "--global", "--system", "--local", "--worktree"],
    valueFlags: ["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--type"],
    requireAnyArgs: ["--get", "--get-all", "--get-regexp", "--get-urlmatch", "--list", "-l"],
  },
  // `git remote add` 会改配置 → 参数白名单只放 -v / --verbose。
  { words: ["git", "remote"], argWhitelist: ["-v", "--verbose"] },
  { words: ["git", "--version"], exact: true },
  { words: ["node", "--version"], exact: true },
  { words: ["node", "-v"], exact: true },
  { words: ["npm", "--version"], exact: true },
  { words: ["npm", "-v"], exact: true },
  { words: ["pnpm", "--version"], exact: true },
  { words: ["python", "--version"], exact: true },
  { words: ["python", "-v"], exact: true },
  { words: ["python3", "--version"], exact: true },
  { words: ["pip", "--version"], exact: true },
  { words: ["docker", "--version"], exact: true },
  { words: ["docker", "ps"], flags: ["-a", "--all", "--quiet", "-q", "--no-trunc", "--size"], valueFlags: ["--filter", "--format", "--last", "-n"] },
  { words: ["docker", "images"] },
  // rg 本体只读，但 --pre 会经外部命令过滤每个文件（参数即代码）→ 拒绝。
  {
    words: ["rg"],
    caseSensitiveFlags: true,
    flags: [
      "--pretty", "--hidden", "--no-hidden", "--files", "--files-with-matches",
      "--files-without-match", "--count", "--count-matches", "--line-number", "--no-line-number",
      "--ignore-case", "--case-sensitive", "--smart-case", "--fixed-strings", "--word-regexp",
      "--invert-match", "-i", "-n", "-l", "-c", "-f", "-s", "-w", "-v", "-F", "-u",
      "--no-ignore", "--no-ignore-vcs", "--no-ignore-dot", "--no-ignore-parent",
      "--no-ignore-global", "--follow", "--one-file-system", "--mmap", "--no-mmap",
      "--line-buffered", "--passthru", "--json", "--stats", "--no-stats", "--heading",
      "--no-heading", "--column", "--no-column", "--vimgrep", "--multiline",
      "--multiline-dotall", "--pcre2", "--no-unicode", "--unicode", "--no-messages",
      "--binary", "--text", "--search-zip", "--no-search-zip", "--trim", "--no-trim",
      "--crlf", "--null-data", "--max-columns-preview",
    ],
    valueFlags: [
      "--glob", "-g", "--type", "-t", "--type-not", "-T", "--max-count", "-m", "--max-depth",
      "--encoding", "--context", "-C", "--before-context", "-B", "--after-context", "-A",
      "--regexp", "-e", "--color", "--sort", "--sortr", "--replace", "--type-add",
      "--type-clear", "--max-columns", "--context-separator", "--field-context-separator",
      "--field-match-separator", "--path-separator", "--engine",
    ],
  },
  { words: ["rg", "--version"], exact: true },
  { words: ["wc"], shortFlagChars: "clmwL" },
  // 清单第 6 条：file 是只读的取类型工具。刻意不收 `-C`（编译 magic 文件，会落盘）。
  {
    words: ["file"],
    flags: ["-b", "-i", "-s", "-L", "-h", "-n", "-N", "-k", "-0", "-E", "-z", "--brief", "--mime", "--mime-type", "--mime-encoding"],
    valueFlags: ["-f", "--files-from", "-m", "--magic-file", "-e", "--exclude", "-P", "--parameter", "-d", "--debug"],
  },
  // 清单第 8 条：`command -v <名字>` 只查命令位置；首参不是 -v/-V 时（`command <命令>`）会执行它 → 拒绝。
  { words: ["command"], flags: ["-v", "-V"], requireFirstArgs: ["-v", "-V"], allowPositionals: true },
  // 清单第 36 条：lsof 是「列出已打开文件」的只读工具，参数不改变这个性质。
  { words: ["lsof"], allowAnyArgs: true },
];

/* ── Unix 层：Git Bash / Linux / macOS（PowerShell 里 ls/cat/pwd/echo/type 为只读别名，天然复用） ── */
const UNIX_ENTRIES: SafeEntry[] = [
  {
    words: ["ls"],
    shortFlagChars: "1ABCFLNRSTUWZabcdfghiklmnopqrstuwx",
    flags: [
      "--all", "--almost-all", "--directory", "--classify", "--file-type", "--full-time",
      "--group-directories-first", "--human-readable", "--inode", "--numeric-uid-gid",
      "--recursive", "--reverse", "--size", "--time", "--no-color", "--literal", "--quote-name",
      "--author", "--group", "--dereference", "--no-dereference", "--hide-control-chars",
      "--show-control-chars", "--zero",
    ],
    valueFlags: [
      "--color", "--sort", "--time", "--time-style", "--hide", "--ignore", "--block-size",
      "--format", "--indicator-style", "--quoting-style", "--tabsize", "--width",
    ],
  },
  { words: ["ll"], allowPositionals: true },
  { words: ["dir"] },
  // cat 的输出格式参数全部只影响显示（编号/显示不可见字符/压缩空行），不写盘；
  // 不登记它们会把 `cat -n file` 判成未收录 → L3（用户实际会看到高风险卡）。
  {
    words: ["cat"],
    shortFlagChars: "AbEenstTuv",
    flags: [
      "--show-all", "--number-nonblank", "--show-ends", "--number",
      "--squeeze-blank", "--show-tabs", "--show-nonprinting",
    ],
  },
  { words: ["type"] },
  { words: ["head"], caseSensitiveFlags: true, flags: ["-q", "--quiet", "--silent", "-v", "--verbose"], valueFlags: ["-n", "--lines", "-c", "--bytes"], attachedValuePrefixes: ["-n", "-c"], numericShortFlag: true },
  { words: ["tail"], caseSensitiveFlags: true, flags: ["-f", "--follow", "-F", "-q", "--quiet", "--silent", "-v", "--verbose"], valueFlags: ["-n", "--lines", "-c", "--bytes", "--pid", "--max-unchanged-stats", "-s", "--sleep-interval"], attachedValuePrefixes: ["-n", "-c", "-s"], numericShortFlag: true },
  { words: ["pwd"], caseSensitiveFlags: true, flags: ["-L", "-P", "--logical", "--physical"] },
  { words: ["pushd"] },
  { words: ["popd"], allowPositionals: false },
  { words: ["dirs"], flags: ["-c", "-l", "-p", "-v"], allowPositionals: false },
  { words: ["chdir"] },
  { words: ["tree"], flags: ["-a", "-d", "-f", "-i", "-s", "-h", "--du", "--prune", "-x"], valueFlags: ["-L", "-P", "-I", "--filelimit", "--timefmt", "-o"] },
  { words: ["echo"], allowAnyArgs: true },
  {
    words: ["stat"],
    caseSensitiveFlags: true,
    flags: ["-L", "--dereference", "-f", "--file-system", "-t", "--terse"],
    valueFlags: ["-c", "--format", "--printf"],
  },
  { words: ["du"], caseSensitiveFlags: true, shortFlagChars: "abchkLmPsSx0", flags: ["--apparent-size", "--total", "--inodes", "--summarize", "--one-file-system", "--dereference", "--no-dereference", "--human-readable", "--si", "--null", "--time"], valueFlags: ["-d", "--max-depth", "-t", "--threshold", "-B", "--block-size", "--exclude", "--exclude-from", "--time-style"] },
  { words: ["df"], shortFlagChars: "ahHiklmPT" },
  {
    words: ["diff"],
    caseSensitiveFlags: true,
    flags: [
      "-u", "--unified", "-c", "--context", "-q", "--brief", "-r", "--recursive", "-N",
      "--new-file", "-w", "--ignore-all-space", "-b", "--ignore-space-change", "-B",
      "--ignore-blank-lines", "-i", "--ignore-case", "-a", "--text", "-s",
      "--report-identical-files", "-y", "--side-by-side", "-t", "--expand-tabs", "-T",
      "--initial-tab", "--color", "-p", "--show-c-function", "-H", "--speed-large-files",
      "-d", "--minimal", "-E", "--ignore-tab-expansion", "-Z", "--ignore-trailing-space",
      "--strip-trailing-cr", "--suppress-common-lines",
    ],
    valueFlags: ["-U", "-C", "-L", "--label", "-I", "--ignore-matching-lines", "-x", "--exclude", "-X", "--exclude-from", "-S", "--starting-file", "-W", "--width", "--tabsize", "--from-file", "--to-file", "--unchanged-line-format", "--old-line-format", "--new-line-format", "--line-format", "--unified", "--context", "--color"],
    attachedValuePrefixes: ["-U", "-C", "-L", "-I", "-x", "-X", "-S", "-W"],
  },
  { words: ["which"], shortFlagChars: "as", flags: ["--all", "--silent"] },
  { words: ["whereis"] },
  { words: ["uname"], shortFlagChars: "amnrsvpio" },
  {
    words: ["id"],
    shortFlagChars: "aAgnGruZz",
    flags: ["--all", "--group", "--groups", "--name", "--real", "--user", "--zero", "--context"],
  },
  { words: ["whoami"] },
  // hostname 带位置参数 = 设置主机名（Linux/macOS）→ 只放 flag。
  { words: ["hostname"], flags: ["-a", "--alias", "-A", "--all-fqdns", "-b", "--boot", "-d", "--domain", "-f", "--fqdn", "--long", "-F", "-i", "--ip-address", "-I", "--all-ip-addresses", "-s", "--short", "-y", "--yp", "--nis"], positionalNone: true },
  // date 裸数字串在 macOS 是设置系统时间；-s/--set 是 GNU 设置 → 只放 flag 与 +FORMAT。
  {
    words: ["date"],
    positionalPlusFormat: true,
    flags: ["-u", "--utc", "--universal", "-R", "--rfc-email"],
    valueFlags: ["-d", "--date", "-I", "--iso-8601", "--rfc-3339", "--resolution"],
  },
  { words: ["sleep"], allowPositionals: true },
  {
    words: ["grep"],
    caseSensitiveFlags: true,
    shortFlagChars: "EFGHhIiJLlnqRrsvVwxyzabcdoPDUT",
    flags: [
      "--line-buffered", "--with-filename", "--no-filename", "--byte-offset", "--null",
      "--null-data", "--only-matching", "--perl-regexp", "--basic-regexp", "--extended-regexp",
      "--fixed-strings", "--word-regexp", "--line-regexp", "--invert-match", "--count",
      "--files-with-matches", "--files-without-match", "--quiet", "--silent", "--recursive",
      "--dereference-recursive", "--no-messages", "--text", "--binary", "--unix-byte-offsets",
      "--initial-tab",
    ],
    valueFlags: [
      "-A", "--after-context", "-B", "--before-context", "-C", "--context", "-e", "--regexp",
      "-f", "--file", "-m", "--max-count", "--include", "--exclude", "--exclude-dir",
      "--exclude-from", "--color", "--binary-files", "--directories", "--devices", "--label",
      "--group-separator", "--no-group-separator",
    ],
  },
  {
    words: ["zgrep"],
    caseSensitiveFlags: true,
    shortFlagChars: "EFGHhIiJLlnqRrsvVwxyzabcdoPDUT",
    valueFlags: ["-A", "-B", "-C", "-e", "-f", "-m", "--color"],
  },
  { words: ["find"], flags: ["-empty", "-readable", "-writable", "-executable", "-print", "-print0", "-ls", "-xdev", "-mount", "-daystart", "-depth", "-ignore_readdir_race", "-noignore_readdir_race"], valueFlags: ["-maxdepth", "-mindepth", "-name", "-iname", "-path", "-ipath", "-regex", "-iregex", "-type", "-xtype", "-size", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-user", "-group", "-uid", "-gid", "-perm", "-newer", "-newermt", "-links", "-inum", "-printf"] },
  { words: ["cut"], valueFlags: ["-b", "--bytes", "-c", "--characters", "-d", "--delimiter", "-f", "--fields", "--complement", "-s", "--only-delimited", "--output-delimiter"], attachedValuePrefixes: ["-b", "-c", "-d", "-f"] },
  { words: ["paste"] },
  { words: ["tr"] },
  { words: ["nl"] },
  { words: ["strings"] },
  { words: ["od"] },
  { words: ["hexdump"] },
  { words: ["cmp"] },
  { words: ["comm"] },
  { words: ["column"] },
  { words: ["tac"] },
  { words: ["rev"] },
  { words: ["fold"] },
  { words: ["fmt"] },
  { words: ["expand"] },
  { words: ["unexpand"] },
  { words: ["seq"] },
  { words: ["basename"] },
  { words: ["dirname"] },
  { words: ["readlink"] },
  { words: ["realpath"] },
  { words: ["mdls"] },
  { words: ["plutil"], flags: ["-p"], allowPositionals: true },
  { words: ["cal"] },
  { words: ["uptime"] },
  { words: ["free"] },
  { words: ["nproc"] },
  { words: ["groups"] },
  { words: ["ps"], shortFlagChars: "aAcdefHjlmNrsSTuvwxX", valueFlags: ["-p", "--pid", "-C", "--command", "-G", "--Group", "-g", "--group", "-U", "--User", "-u", "--user", "-t", "--tty", "-o", "--format", "--sort"] },
  { words: ["top"], flags: ["-b", "-H", "-i", "-S"], valueFlags: ["-n", "-d", "-p", "-u", "-U", "-l", "-s", "-o"] },
  { words: ["who"] },
  { words: ["w"] },
  { words: ["last"] },
  { words: ["mount"], exact: true },
  { words: ["sysctl", "-a"], exact: true },
  { words: ["csrutil", "status"], exact: true },
  { words: ["sw_vers"] },
  { words: ["system_profiler"] },
  { words: ["ioreg"], flags: ["-l", "-p", "-c", "-n", "-r", "-w", "-d", "-k", "-a"], valueFlags: ["-p", "-c", "-n", "-w", "-d", "-k"] },
  { words: ["pmset", "-g"] },
  { words: ["netstat"], shortFlagChars: "AaBbCcDdFfGgIiLlMmNnOoPpQqRrSsTtUuVvWwXxy" },
  { words: ["ifconfig"], flags: ["-a", "-s", "-l", "-u", "-d"], allowPositionals: false },
  { words: ["ip", "addr"], requireFirstArgs: ["show", "list"] },
  { words: ["ip", "address"], requireFirstArgs: ["show", "list"] },
  { words: ["ping"], flags: ["-a", "-n", "-q"], valueFlags: ["-c", "-i", "-s", "-t", "-W", "-w"] },
  { words: ["traceroute"], flags: ["-d", "-I", "-n", "-T", "-U"], valueFlags: ["-f", "-g", "-i", "-m", "-p", "-q", "-s", "-t", "-w", "-z"] },
  { words: ["nslookup"] },
  { words: ["dig"], flags: ["+short", "+trace", "+stats", "+comments", "+answer", "+authority", "+additional", "+noall"] },
  { words: ["arp"], argWhitelist: ["-a"] },
  { words: ["route", "-n", "get"] },
  { words: ["env"], exact: true },
  { words: ["printenv"] },
  { words: ["alias"], allowAnyArgs: true },
  { words: ["locale"] },
  { words: ["history"] },
  { words: ["man"] },
  // cd 单独成段（供 `cd dir && git status` 这类复合逐段判定）；
  // cd+git / 多 cd 的组合在段间校验里拒绝。
  { words: ["cd"], flags: ["-L", "-P", "-e", "-@"] },
];

/* ── PowerShell 层：Get-* 命名空间天然只读 + Windows 原生只读 exe ── */
const POWERSHELL_ENTRIES: SafeEntry[] = [
  { words: ["set-location"] },
  { words: ["push-location"] },
  { words: ["pop-location"], allowPositionals: false },
  { words: ["get-childitem"], flags: ["-Recurse", "-Force", "-Name", "-Directory", "-File", "-Hidden", "-ReadOnly", "-System", "-Attributes"], valueFlags: ["-Path", "-LiteralPath", "-Filter", "-Include", "-Exclude", "-Depth", "-ErrorAction"] },
  { words: ["get-content"], flags: ["-Raw", "-ReadCount", "-Wait"], valueFlags: ["-Path", "-LiteralPath", "-TotalCount", "-Tail", "-Encoding", "-Filter", "-Include", "-Exclude", "-ErrorAction"] },
  { words: ["get-item"], flags: ["-Force"], valueFlags: ["-Path", "-LiteralPath", "-Filter", "-Include", "-Exclude", "-ErrorAction"] },
  { words: ["get-itemproperty"], valueFlags: ["-Path", "-LiteralPath", "-Name", "-Filter", "-Include", "-Exclude", "-ErrorAction"] },
  { words: ["test-path"], valueFlags: ["-Path", "-LiteralPath", "-PathType", "-Filter", "-Include", "-Exclude", "-IsValid", "-ErrorAction"] },
  { words: ["resolve-path"], flags: ["-Relative", "-RelativeBasePath"], valueFlags: ["-Path", "-LiteralPath"] },
  { words: ["get-filehash"], valueFlags: ["-Path", "-LiteralPath", "-Algorithm", "-InputStream"] },
  { words: ["select-string"], flags: ["-SimpleMatch", "-CaseSensitive", "-Quiet", "-List", "-NotMatch", "-AllMatches", "-Raw"], valueFlags: ["-Pattern", "-Path", "-LiteralPath", "-Encoding", "-Context", "-Include", "-Exclude"] },
  { words: ["get-command"], flags: ["-All", "-Syntax", "-ShowCommandInfo"], valueFlags: ["-Name", "-Verb", "-Noun", "-Module", "-CommandType", "-ParameterName", "-ParameterType"] },
  { words: ["get-process"], flags: ["-Module", "-FileVersionInfo", "-IncludeUserName"], valueFlags: ["-Name", "-Id", "-InputObject"] },
  { words: ["get-service"], valueFlags: ["-Name", "-DisplayName", "-InputObject", "-DependentServices", "-RequiredServices"] },
  { words: ["get-date"], flags: ["-AsUTC", "-UFormat"], valueFlags: ["-Date", "-Year", "-Month", "-Day", "-Hour", "-Minute", "-Second", "-Millisecond", "-DisplayHint", "-Format", "-UnixTimeSeconds"] },
  { words: ["get-location"] },
  { words: ["get-psdrive"] },
  { words: ["get-member"], flags: ["-Static", "-Force", "-View"], valueFlags: ["-InputObject", "-Name", "-MemberType"] },
  { words: ["get-alias"] },
  { words: ["get-history"] },
  { words: ["get-netipaddress"] },
  { words: ["get-netadapter"] },
  { words: ["get-netroute"] },
  { words: ["get-dnsclientcache"] },
  { words: ["get-computerinfo"] },
  { words: ["get-uptime"], flags: ["-Since"] },
  { words: ["get-wmiobject"], flags: ["-List", "-Recurse"], valueFlags: ["-Class", "-Namespace", "-Filter", "-Property", "-Query", "-ComputerName"] },
  { words: ["get-ciminstance"], valueFlags: ["-ClassName", "-Namespace", "-Filter", "-Property", "-Query", "-ComputerName", "-InputObject"] },
  { words: ["get-host"] },
  { words: ["get-timezone"] },
  { words: ["test-connection"], flags: ["-Quiet", "-Traceroute", "-ResolveDestination", "-IPv4", "-IPv6"], valueFlags: ["-TargetName", "-ComputerName", "-Count", "-Delay", "-MaxHops", "-TimeoutSeconds", "-BufferSize"] },
  { words: ["get-netipconfiguration"] },
  { words: ["resolve-dnsname"], flags: ["-DnsOnly", "-CacheOnly", "-NoHostsFile", "-NoIdn", "-NoRecursion", "-QuickTimeout", "-TcpOnly"], valueFlags: ["-Name", "-Type", "-Server"] },
  { words: ["get-variable"], flags: ["-ValueOnly"], valueFlags: ["-Name", "-Scope", "-Include", "-Exclude"] },
  { words: ["get-executionpolicy"], valueFlags: ["-Scope"] },
  { words: ["select-object"], flags: ["-Unique", "-Last", "-Wait"], valueFlags: ["-Property", "-InputObject", "-First", "-Skip", "-SkipLast", "-ExpandProperty"] },
  { words: ["sort-object"] },
  { words: ["where-object"], flags: ["-eq", "-ne", "-gt", "-ge", "-lt", "-le", "-like", "-notlike", "-match", "-notmatch", "-contains", "-notcontains", "-in", "-notin", "-is", "-isnot"] },
  { words: ["measure-object"], flags: ["-Sum", "-Average", "-Maximum", "-Minimum", "-StandardDeviation", "-AllStats", "-Word", "-Line", "-Character", "-IgnoreWhiteSpace"], valueFlags: ["-Property", "-InputObject"] },
  { words: ["compare-object"] },
  { words: ["convertto-json"] },
  { words: ["convertfrom-json"] },
  { words: ["format-table"], flags: ["-AutoSize", "-HideTableHeaders", "-Wrap", "-Force"], valueFlags: ["-Property", "-GroupBy", "-View", "-DisplayError", "-ShowError", "-InputObject"] },
  { words: ["format-list"], flags: ["-Force"], valueFlags: ["-Property", "-GroupBy", "-View", "-DisplayError", "-ShowError", "-InputObject"] },
  { words: ["format-wide"], flags: ["-AutoSize", "-Force"], valueFlags: ["-Property", "-GroupBy", "-View", "-Column", "-InputObject"] },
  { words: ["format-custom"], flags: ["-Depth", "-Force"], valueFlags: ["-Property", "-GroupBy", "-View", "-InputObject"] },
  { words: ["format-hex"] },
  { words: ["out-string"] },
  { words: ["write-output"], allowAnyArgs: true },
  { words: ["write-host"], allowAnyArgs: true },
  { words: ["tasklist"], slashFlags: true, flags: ["/SVC", "/V", "/NH"], valueFlags: ["/FI", "/FO", "/S", "/U", "/P"] },
  { words: ["findstr"], slashFlags: true, flags: ["/B", "/E", "/L", "/R", "/S", "/I", "/X", "/V", "/N", "/M", "/O", "/P", "/OFFLINE"], valueFlags: ["/A", "/F", "/C", "/G", "/D"] },
  // 刻意保留 .exe 后缀：不带后缀的 where 是 Where-Object（管道段命令），
  // 与 Unix 的 which 语义不同，不收录。
  { words: ["where.exe"] },
  { words: ["systeminfo"] },
  // /release /renew /flushdns 是变动操作 → 参数白名单只放 /all。
  { words: ["ipconfig"], argWhitelist: ["/all"] },
  { words: ["ver"], exact: true },
  { words: ["driverquery"], slashFlags: true, flags: ["/SI", "/V", "/NH"], valueFlags: ["/FO", "/S", "/U", "/P"] },
  { words: ["wmic", "os", "get"], slashFlags: true, flags: ["/VALUE"] },
  { words: ["wmic", "cpu", "get"], slashFlags: true, flags: ["/VALUE"] },
  { words: ["query", "session"] },
  { words: ["query", "user"] },
  { words: ["tracert"], flags: ["-d", "-4", "-6"], valueFlags: ["-h", "-j", "-w", "-R", "-S"] },
  { words: ["route", "print"] },
  { words: ["path"], exact: true },
  { words: ["set"], allowAnyArgs: true },
  { words: ["color"], allowAnyArgs: true },
  { words: ["title"], allowAnyArgs: true },
  { words: ["cls"], exact: true },
  { words: ["help"] },
  // 清单第 60 条：`schtasks /query` 只查计划任务；`/create`、`/delete` 等首参不是 /query → 拒绝。
  { words: ["schtasks"], requireFirstArgs: ["/query"], allowAnyArgs: true },
  // 清单第 59 条同族（读注册表）：`reg query` 只读；`reg add` / `reg delete` 首参不是 query → 按系统级判高。
  { words: ["reg"], requireFirstArgs: ["query"], allowAnyArgs: true },
  // 清单第 61 条：`netsh show <…>` 只读；`netsh advfirewall set` 这类首参不是 show → 拒绝后按系统级判高。
  { words: ["netsh"], requireFirstArgs: ["show"], allowAnyArgs: true },
  // 只读的系统/网络清单（2026-10-27 P3）：Get-* 只查不改；写入类 cmdlet（Set-/New-/Remove-…）不在名单内。
  {
    words: ["get-help"],
    flags: ["-Detailed", "-Full", "-Examples", "-Parameter", "-Online", "-ShowWindow"],
    valueFlags: ["-Name", "-Category", "-Component", "-Functionality", "-Role", "-Command", "-ParameterType", "-ErrorAction"],
    allowPositionals: true,
  },
  {
    words: ["get-winevent"],
    flags: ["-Oldest", "-Force"],
    valueFlags: ["-LogName", "-FilterXPath", "-FilterXml", "-MaxEvents", "-ComputerName", "-Credential", "-ProviderName", "-Path"],
    allowPositionals: false,
  },
  {
    words: ["get-eventlog"],
    flags: ["-AsBaseObject", "-List", "-AsString"],
    valueFlags: ["-LogName", "-Newest", "-After", "-Before", "-EntryType", "-Index", "-InstanceId", "-Message", "-Source", "-UserName", "-ComputerName", "-Credential"],
    allowPositionals: false,
  },
  {
    words: ["get-volume"],
    valueFlags: ["-DriveLetter", "-FileSystemLabel", "-Path", "-UniqueId", "-CimSession", "-ThrottleLimit"],
    allowPositionals: false,
  },
  {
    words: ["get-disk"],
    valueFlags: ["-Number", "-UniqueId", "-Path", "-Partition", "-CimSession", "-ThrottleLimit"],
    allowPositionals: false,
  },
  {
    words: ["get-partition"],
    valueFlags: ["-DriveLetter", "-Number", "-DiskNumber", "-UniqueId", "-Offset", "-CimSession", "-ThrottleLimit"],
    allowPositionals: false,
  },
  {
    words: ["get-nettcpconnection"],
    valueFlags: ["-LocalAddress", "-LocalPort", "-RemoteAddress", "-RemotePort", "-State", "-OwningProcess", "-AppliedSetting", "-CreationTime", "-CimSession"],
    allowPositionals: false,
  },
  {
    words: ["get-netudpendpoint"],
    valueFlags: ["-LocalAddress", "-LocalPort", "-OwningProcess", "-CimSession"],
    allowPositionals: false,
  },
  {
    words: ["get-netfirewallrule"],
    valueFlags: ["-DisplayName", "-Name", "-Group", "-Direction", "-Action", "-Enabled", "-Profile", "-PolicyStore", "-CimSession"],
    allowPositionals: false,
  },
  {
    words: ["get-localuser"],
    valueFlags: ["-Name", "-SID", "-CimSession"],
    allowPositionals: false,
  },
  {
    words: ["get-localgroup"],
    valueFlags: ["-Name", "-SID", "-CimSession"],
    allowPositionals: false,
  },
  {
    words: ["get-smbshare"],
    valueFlags: ["-Name", "-ScopeName", "-CimSession"],
    allowPositionals: false,
  },
  {
    words: ["get-smbsession"],
    valueFlags: ["-ClientComputerName", "-ClientUserName", "-SessionId", "-CimSession"],
    allowPositionals: false,
  },
  { words: ["get-mpcomputerstatus"], allowPositionals: false },
];

/* ── macOS 层：只读清单里 macOS 专属的一批（与 Unix 层分开，便于按平台对照清单） ── */
const MACOS_ENTRIES: SafeEntry[] = [
  // 清单第 80 条。
  { words: ["mdfind"] },
  // 清单第 83 条：`defaults read` 只读；`defaults write` 首参不是 read → 拒绝后按系统级判高（清单第 95 条）。
  { words: ["defaults"], requireFirstArgs: ["read"], allowAnyArgs: true },
];

/**
 * 只读文本处理（2026-10-27 P0/P1）。
 *
 * 共同原则：只写 stdout，不提供写用户文件的参数；写形态（`sort -o`、`uniq in out`、
 * `yq -i`、`xmllint --output`）不在正向白名单里，命中即照常弹窗。
 */
const CHECKSUM_ENTRIES: SafeEntry[] = ["sha256sum", "sha1sum", "sha512sum", "md5sum"].map(
  (command) => ({
    words: [command],
    caseSensitiveFlags: true,
    flags: [
      "-b", "--binary", "-c", "--check", "--tag", "--quiet", "--status", "--strict",
      "--warn", "--ignore-missing", "-z", "--zero",
    ],
  }),
);

const TEXT_READ_ENTRIES: SafeEntry[] = [
  {
    // jq 只写 stdout；`--arg` 等取值参数按「一个值」消费，剩余位置参数是 filter/输入文件。
    words: ["jq"],
    flags: [
      "-c", "--compact-output", "-r", "--raw-output", "-j", "--join-output", "-a", "--ascii-output",
      "-S", "--sort-keys", "-C", "--color-output", "-M", "--monochrome-output", "-n", "--null-input",
      "-e", "--exit-status", "-s", "--slurp", "-R", "--raw-input", "--args", "--jsonargs", "--tab",
      "--seq", "--stream", "--stream-errors", "--unbuffered",
    ],
    valueFlags: ["-f", "--from-file", "--arg", "--argjson", "--slurpfile", "--rawfile", "-L", "--indent", "--argfile"],
  },
  {
    // 不登记 -o/--output/--compress-program/-T：前两个写用户文件，后两个会执行外部程序/指定临时目录。
    words: ["sort"],
    shortFlagChars: "bdfghiMmnrRsuVzCc",
    flags: [
      "--ignore-leading-blanks", "--dictionary-order", "--ignore-case", "--general-numeric-sort",
      "--human-numeric-sort", "--ignore-nonprinting", "--month-sort", "--numeric-sort",
      "--random-sort", "--reverse", "--version-sort", "--zero-terminated", "--check", "--merge",
      "--stable", "--unique", "--debug",
    ],
    valueFlags: [
      "-k", "--key", "-t", "--field-separator", "-S", "--buffer-size", "--batch-size",
      "--random-source", "--sort", "--parallel", "--files0-from",
    ],
    attachedValuePrefixes: ["-k", "-t", "-S"],
  },
  ...CHECKSUM_ENTRIES,
  { words: ["cksum"], flags: ["--base64"], valueFlags: ["-a", "--algorithm"] },
  {
    words: ["shasum"],
    flags: ["-b", "--binary", "-c", "--check", "-p", "--portable", "-t", "--text", "-0", "--zero"],
    valueFlags: ["-a", "--algorithm"],
  },
  { words: ["base64"], flags: ["-d", "--decode", "-i", "--ignore-garbage"], valueFlags: ["-w", "--wrap"] },
  {
    words: ["join"],
    flags: ["-i", "--ignore-case", "--check-order", "--nocheck-order", "--header", "--zero-terminated"],
    valueFlags: ["-a", "-e", "-j", "-o", "-t", "-v", "-1", "-2", "--field-separator"],
    attachedValuePrefixes: ["-a", "-e", "-j", "-o", "-t", "-v", "-1", "-2"],
  },
  {
    words: ["comm"],
    shortFlagChars: "123",
    flags: ["--check-order", "--nocheck-order", "--total", "--zero-terminated"],
    valueFlags: ["--output-delimiter"],
  },
  {
    words: ["column"],
    flags: [
      "-t", "-x", "-n", "-e", "-N", "-R", "-W", "-J", "-d", "-H", "-L", "-T",
      "--table", "--fillrows", "--json", "--tree", "--keep-empty-lines", "--table-right",
      "--table-truncate", "--table-wrap", "--table-noheadings", "--table-empty-lines",
    ],
    valueFlags: [
      "-s", "-o", "-c", "-l", "-C", "--separator", "--output-separator", "--output-width",
      "--table-columns", "--table-columns-limit", "--table-hide", "--table-order", "--table-name",
    ],
    attachedValuePrefixes: ["-s", "-o", "-c", "-l", "-C"],
  },
  {
    words: ["tr"],
    flags: ["-d", "--delete", "-s", "--squeeze-repeats", "-c", "-C", "--complement", "-t", "--truncate-set1"],
  },
  {
    words: ["paste"],
    flags: ["-s", "--serial", "-z", "--zero-terminated"],
    valueFlags: ["-d", "--delimiters"],
    attachedValuePrefixes: ["-d"],
  },
  {
    words: ["nl"],
    flags: ["-p", "--no-renumber"],
    valueFlags: [
      "-b", "--body-numbering", "-d", "--section-delimiter", "-f", "--footer-numbering",
      "-h", "--header-numbering", "-i", "--line-increment", "-l", "--join-blank-lines",
      "-n", "--number-format", "-s", "--number-separator", "-v", "--starting-line-number",
      "-w", "--number-width",
    ],
    attachedValuePrefixes: ["-b", "-d", "-f", "-h", "-i", "-l", "-n", "-s", "-v", "-w"],
  },
  {
    words: ["od"],
    flags: ["-a", "-b", "-c", "-d", "-f", "-i", "-l", "-o", "-s", "-x", "-v", "--output-duplicates"],
    valueFlags: [
      "-A", "--address-radix", "-j", "--skip-bytes", "-N", "--read-bytes", "-t", "--format",
      "-w", "--width", "-S", "--strings",
    ],
    attachedValuePrefixes: ["-A", "-j", "-N", "-t", "-w", "-S"],
  },
  {
    words: ["hexdump"],
    flags: ["-b", "-c", "-C", "-d", "-o", "-x", "-v"],
    valueFlags: ["-e", "-f", "-n", "-s", "--format", "--format-file", "--length", "--skip"],
    attachedValuePrefixes: ["-n", "-s"],
  },
  {
    words: ["strings"],
    flags: ["-a", "-f", "--all", "--print-file-name"],
    valueFlags: ["-n", "--bytes", "-t", "--radix", "-e", "--encoding"],
    numericShortFlag: true,
    attachedValuePrefixes: ["-n", "-t", "-e"],
  },
  {
    words: ["cmp"],
    flags: ["-s", "--silent", "--quiet", "-l", "--verbose", "-b", "--print-bytes", "-z", "--zero-terminated"],
    valueFlags: ["-i", "--ignore-initial", "-n", "--bytes"],
    attachedValuePrefixes: ["-i", "-n"],
  },
  // uniq 的第二个位置参数是输出文件：只允许一个位置参数（输入），`uniq in out` 继续弹窗。
  {
    words: ["uniq"],
    flags: ["-c", "--count", "-d", "--repeated", "-D", "--all-repeated", "-u", "--unique", "-i", "--ignore-case", "-z", "--zero-terminated"],
    valueFlags: ["-f", "--skip-fields", "-s", "--skip-chars", "-w", "--check-chars"],
    attachedValuePrefixes: ["-f", "-s", "-w"],
    maxPositionals: 1,
  },
  {
    // yq 只登记不写文件的参数；-i/--inplace、-s/--split-exp 刻意不登记。
    words: ["yq"],
    flags: ["-e", "--exit-status", "-M", "--no-colors", "-C", "--colors", "-N", "--no-doc", "-P", "--prettyPrint", "-r", "--unwrapScalar", "-j", "--tojson", "-n", "--null-input", "--header-preprocess", "--verbose"],
    // 大小写敏感（下方 map 统一设置）：-I 是缩进，-i 是写文件，不会互相匹配。
    valueFlags: ["-I", "--indent", "-o", "--output-format", "--front-matter", "--expression", "--from-file", "--arg", "--argjson", "--slurpfile", "--rawfile"],
  },
  {
    // xmllint 的 --output/--shell 会写文件/进交互 shell，刻意不登记。
    words: ["xmllint"],
    flags: ["--format", "--html", "--xmlout", "--noout", "--recover", "--huge", "--nonet", "--nowarning", "--nodtdattr", "--noent", "--loaddtd", "--valid", "--debug", "--repeat", "--c14n", "--c14n11", "--exc-c14n"],
    valueFlags: ["--xpath", "--dtdvalid", "--schema", "--relaxng", "--schematron", "--pattern", "--pretty", "--encode", "--path"],
  },
  // 纯输出/判断类：不写文件、不执行外部命令。`[`/`[[` 不收录：词法扫描把未引号
  // 的 `[` 当成 glob（展开结果不可见），与 `test` 同义时用 `test` 即可。
  { words: ["printf"], allowAnyArgs: true },
  { words: ["test"], allowAnyArgs: true },
  { words: ["true"], allowAnyArgs: true },
  { words: ["false"], allowAnyArgs: true },
  { words: [":"], allowAnyArgs: true },
].map((entry) => ({ ...entry, caseSensitiveFlags: true }));

/** git 只读子命令（2026-10-27 P0/P2）。写形态（branch/tag 创建、commit、push、reset 等）不在名单内。 */
const GIT_READ_ENTRIES: SafeEntry[] = [
  {
    words: ["git", "ls-files"],
    shortFlagChars: "cdmosuz",
    flags: [
      "--cached", "--deleted", "--modified", "--others", "--ignored", "--stage", "--unmerged",
      "--killed", "--directory", "--no-empty-directory", "--eol", "--full-name",
      "--recurse-submodules", "--error-unmatch", "--exclude-standard", "--debug", "--sparse",
      "--deduplicate",
    ],
    valueFlags: ["--exclude", "--exclude-from", "--exclude-per-directory", "--with-tree", "--abbrev", "--format", "-x", "-X"],
  },
  {
    words: ["git", "ls-tree"],
    shortFlagChars: "drtlz",
    flags: ["--name-only", "--name-status", "--object-only", "--long", "--full-name", "--full-tree"],
    valueFlags: ["--abbrev", "--format"],
  },
  {
    words: ["git", "rev-list"],
    flags: [
      "--all", "--count", "--objects", "--no-objects", "--reverse", "--first-parent", "--merges",
      "--no-merges", "--left-right", "--boundary", "--parents", "--children", "--topo-order",
      "--date-order", "--author-date-order", "--tags", "--branches", "--remotes", "--stdin",
      "--not", "--all-match", "--abbrev-commit", "--cherry-pick", "--cherry-mark", "--right-only",
      "--left-only", "--quiet", "--objects-edge", "--disk-usage", "--use-bitmap-index",
      "--no-walk", "--do-walk", "--missing",
    ],
    valueFlags: [
      "-n", "--max-count", "--since", "--until", "--after", "--before", "--author", "--committer",
      "--grep", "--grep-reflog", "--min-age", "--max-age", "--skip", "--abbrev", "--pretty",
      "--format", "--date", "--exclude", "--glob", "--exclude-hidden",
    ],
    attachedValuePrefixes: ["-n"],
  },
  {
    words: ["git", "show-ref"],
    flags: ["-d", "--dereference", "-s", "--hash", "-q", "--quiet", "--verify", "--exists", "--head", "--tags", "--branches", "--remotes"],
  },
  {
    words: ["git", "worktree", "list"],
    flags: ["--porcelain", "-z", "--verbose", "-v"],
  },
  {
    words: ["git", "submodule", "status"],
    flags: ["--cached", "--recursive", "--quiet"],
  },
  {
    words: ["git", "submodule", "summary"],
    flags: ["--cached", "--files", "--recursive", "--quiet"],
    valueFlags: ["--summary-limit", "-n"],
  },
  {
    words: ["git", "check-ignore"],
    flags: ["-v", "--verbose", "-q", "--quiet", "-n", "--non-matching", "--stdin", "-z", "--no-index", "--index"],
  },
  {
    // --textconv/--filters 会执行过滤器，刻意不登记。
    words: ["git", "cat-file"],
    flags: ["-t", "-s", "-e", "-p", "--batch", "--batch-check", "--batch-all-objects", "--buffer", "--follow-symlinks", "--allow-unknown-type", "--unordered"],
  },
  {
    words: ["git", "merge-base"],
    flags: ["--all", "--octopus", "--independent", "--is-ancestor", "--fork-point"],
  },
  {
    words: ["git", "for-each-ref"],
    flags: ["--shell", "--perl", "--python", "--tcl", "--omit-empty"],
    valueFlags: ["--count", "--format", "--sort", "--points-at", "--merged", "--no-merged", "--contains", "--no-contains"],
  },
  {
    words: ["git", "name-rev"],
    flags: ["--tags", "--all", "--stdin", "--name-only", "--no-undefined", "--always", "--peel-tag"],
    valueFlags: ["--refs", "--exclude"],
  },
  {
    words: ["git", "count-objects"],
    flags: ["-v", "--verbose", "-H", "--human-readable"],
  },
  {
    // 只读 grep；--open-files-in-pager/--textconv 会执行外部程序，刻意不登记。
    words: ["git", "grep"],
    flags: [
      "-n", "--line-number", "-i", "--ignore-case", "-w", "--word-regexp", "-l", "--files-with-matches",
      "-L", "--files-without-match", "-c", "--count", "-p", "--show-function", "--and", "--or",
      "--not", "-E", "--extended-regexp", "-G", "--basic-regexp", "-F", "--fixed-strings", "-P",
      "--perl-regexp", "--all-match", "--untracked", "--no-index", "--recurse-submodules", "--cached",
      "--tree", "--heading", "--break", "--full-name", "--column", "--null", "-z", "--quiet",
    ],
    valueFlags: ["-A", "-B", "-C", "--context", "-e", "--regexp", "-f", "--file", "--max-depth", "--threads", "--color"],
  },
  {
    // 列表形态：无位置参数（`git branch`、`-a`、`--show-current` 等）。
    words: ["git", "branch"],
    flags: [
      "-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--show-current", "--color",
      "--no-color", "--column", "--no-column", "--omit-empty", "--list", "-l",
    ],
    valueFlags: ["--contains", "--no-contains", "--points-at", "--sort", "--format", "--abbrev", "--merged", "--no-merged"],
    allowPositionals: false,
  },
  {
    // `git branch --list <pattern>` / `git branch -l <pattern>`；创建/删除/移动仍被拒绝。
    words: ["git", "branch"],
    requireFirstArgs: ["--list", "-l"],
    flags: ["--list", "-l", "--color", "--no-color", "--column", "--no-column", "--omit-empty", "--verbose"],
    valueFlags: ["--contains", "--no-contains", "--points-at", "--sort", "--format", "--abbrev", "--merged", "--no-merged"],
    allowPositionals: true,
  },
  {
    // 列表形态：`git tag`、`git tag -n`、`git tag --list` 等。
    words: ["git", "tag"],
    flags: ["-l", "--list", "-n", "--color", "--no-color", "--column", "--no-column", "--omit-empty", "--verbose", "-v", "--verify"],
    valueFlags: ["--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--sort", "--format", "--abbrev"],
    attachedValuePrefixes: ["-n"],
    allowPositionals: false,
  },
  {
    // `git tag -l <pattern>` / `git tag --list <pattern>`；创建/删除/签名仍被拒绝。
    words: ["git", "tag"],
    requireFirstArgs: ["--list", "-l"],
    flags: ["--list", "-l", "--color", "--no-color", "--column", "--no-column", "--omit-empty", "--verbose", "-v", "--verify"],
    valueFlags: ["--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--sort", "--format", "--abbrev"],
    allowPositionals: true,
  },
].map((entry) => ({ ...entry, caseSensitiveFlags: true }));

/** Linux 系统状态查询（P2）：只读子命令/参数；restart/start/stop、--vacuum、dmesg -C 等仍走系统级高危害。 */
const LINUX_STATUS_ENTRIES: SafeEntry[] = [
  {
    words: ["systemctl"],
    requireFirstArgs: [
      "status", "is-active", "is-enabled", "is-failed", "list-units", "list-unit-files",
      "list-sockets", "list-timers", "list-jobs", "list-dependencies", "show", "cat", "help",
    ],
    flags: [
      "--no-pager", "--full", "--plain", "--all", "--recursive", "--value", "--no-legend",
      "--no-block", "--quiet", "-q", "--user", "--system", "--global", "--timestamp", "--no-hostname",
    ],
    valueFlags: ["--property", "-p", "--type", "-t", "--state", "--lines", "-n", "--output", "-o", "--machine", "--host", "--json"],
  },
  {
    words: ["journalctl"],
    flags: [
      "-f", "--follow", "-e", "--pager-end", "-x", "--catalog", "--no-pager", "-b", "--boot",
      "-k", "--dmesg", "--reverse", "-r", "--utc", "-q", "--quiet", "--no-hostname", "--no-full",
      "--full", "--show-cursor", "--disk-usage", "--header", "--list-boots", "--list-catalogs",
      "--fields", "--verify", "--case-sensitive", "--no-tail",
    ],
    valueFlags: [
      "-u", "--unit", "-n", "--lines", "--since", "--until", "-o", "--output", "-p", "--priority",
      "-t", "--identifier", "--facility", "--grep", "--after-cursor", "--cursor", "--field",
      "--root", "--directory", "--file", "--namespace", "--output-fields",
    ],
    attachedValuePrefixes: ["-n", "-u", "-p", "-t", "-o"],
    numericShortFlag: true,
  },
  {
    words: ["dmesg"],
    allowPositionals: false,
    flags: [
      "-T", "--ctime", "-t", "--notime", "-k", "--kernel", "-u", "--userspace", "-f", "--follow",
      "-w", "--follow-new", "-x", "--decode", "-H", "--human", "-L", "--color", "--nopager",
      "--no-pager", "--show-delta", "--raw", "--noescape", "--force-prefix",
    ],
    valueFlags: ["-n", "--level", "--console-level", "--time-format", "--since", "--until", "-l", "--reltime"],
  },
].map((entry) => ({ ...entry, caseSensitiveFlags: true }));

/** macOS 只读系统查询（P2）：eraseDisk/load/delete/签名/--forget 等写形态不在名单内。 */
const MACOS_STATUS_ENTRIES: SafeEntry[] = [
  { words: ["diskutil", "list"], flags: ["-plist", "--plist", "-json"], allowPositionals: true },
  { words: ["diskutil", "info"], flags: ["-plist", "--plist", "-json", "-all"], allowPositionals: true },
  { words: ["launchctl", "list"], flags: ["-x", "--json"], allowPositionals: true },
  { words: ["launchctl", "print"], flags: ["--json"], allowPositionals: true },
  { words: ["launchctl", "print-disabled"], flags: ["--json"], allowPositionals: true },
  { words: ["tmutil", "listbackups"], allowPositionals: true },
  { words: ["tmutil", "latestbackup"], allowPositionals: true },
  // xattr 只放列出/读取；-w/-d/-c 写/删/清空继续走应用属性类（L2 卡片）。
  {
    words: ["xattr"],
    flags: ["-l", "--list", "-r", "--recursive", "-x", "--hex", "-s", "--sort"],
    valueFlags: ["-p", "--print"],
  },
  // codesign 只放展示/校验；-s 签名、--entitlements 写文件不在名单内。
  {
    words: ["codesign"],
    shortFlagChars: "dv",
    flags: ["-d", "--display", "-v", "--verbose", "--verify", "--deep", "--strict", "--continue", "--all-architectures"],
    valueFlags: ["--arch"],
  },
  // pkgutil 只放查询；--forget/--export 等写形态不在名单内。
  {
    words: ["pkgutil"],
    flags: ["--pkgs", "--files", "--pkg-info", "--pkg-info-plist", "--only-files", "--only-dirs", "--regexp", "--strict", "--verbose"],
    valueFlags: ["--volume", "--match"],
  },
].map((entry) => ({ ...entry, caseSensitiveFlags: true }));

const SAFE_ENTRIES: SafeEntry[] = [
  ...CROSS_PLATFORM_ENTRIES,
  ...UNIX_ENTRIES,
  ...POWERSHELL_ENTRIES,
  ...MACOS_ENTRIES,
  ...TEXT_READ_ENTRIES,
  ...GIT_READ_ENTRIES,
  ...LINUX_STATUS_ENTRIES,
  ...MACOS_STATUS_ENTRIES,
];

/** 首词 .exe/.cmd/.bat/.com 归一白名单：仅这些命令认无路径的后缀形态（防 scripts\git.exe 伪装的对称面）。 */
const EXE_NORMALIZED_COMMANDS = new Set([
  "git",
  "node",
  "npm",
  "pnpm",
  "python",
  "python3",
  "pip",
  "docker",
  "rg",
]);

/** 归一命令词（小写 + 白名单内的 .exe/.cmd/... 后缀剥离）。风险分级共用同一口径。 */
export function normalizeCommandWord(raw: string): string {
  const lower = raw.toLowerCase();
  const match = /^([a-z0-9_.-]+)\.(exe|cmd|bat|com)$/.exec(lower);
  if (match && EXE_NORMALIZED_COMMANDS.has(match[1] ?? "")) return match[1] ?? lower;
  return lower;
}

/** 会切换后续命令解析基准目录的命令（段间关联校验与风险分级共用）。 */
export const PATH_CHANGING_COMMANDS = new Set([
  "cd",
  "chdir",
  "pushd",
  "set-location",
  "push-location",
]);

/* ── 词法扫描：尊重引号，拆顶层 && || ; |，识别一切「看不清」的构造 ── */

type SegmentToken = { text: string; unquotedGlob: boolean };
export type ParsedSegment = { tokens: SegmentToken[] };

/**
 * 扫描拒绝原因。只读判定只关心「拒没拒」（任何原因都照常弹窗），风险分级要区分
 * 形态——重定向是「覆盖写」而不是「看不懂」，见 shell-risk。
 */
export type ScanRefusal =
  | "multiline"
  | "unclosed_quote"
  | "command_substitution"
  | "redirect"
  | "subshell"
  | "background"
  | "glob"
  | "unc";

type ScanResult = { ok: true; segments: ParsedSegment[] } | { ok: false; refusal: ScanRefusal };

/**
 * 扫描整条命令。拒绝（ok:false = fail-closed 弹窗）的构造：
 * - 未闭合引号、换行、单个 `&`（后台执行）、`(` `)` `{` `}`（子 shell / 花括号）；
 * - 引号外的 `$` 与反引号（变量 / 命令替换 —— 双引号内同样展开，一并拒绝；
 *   单引号内是字面量，放行）；
 * - 引号外的 `<` `>`（重定向即文件写；独立的 `2>&1` 预先摘除豁免）；
 * - 相邻 `\\`（UNC 网络路径，Windows 下会触发 SMB 凭据外发）。
 * 未引号包裹的 `*` `?` `[` 标记为 unquotedGlob（展开结果不可见 → 段级拒绝）。
 */
export function scanCommand(raw: string): ScanResult {
  // 多行命令（引擎 bash 工具可能整段下发脚本）超出词法扫描能力 → fail-closed。
  // 必须在空白归一化之前检查：\s+ 折叠会吞掉换行，事后就看不出来了。
  if (/[\r\n]/.test(raw)) return { ok: false, refusal: "multiline" };
  // 摘除独立的 `2>&1`（stderr 并入 stdout，无文件副作用）后再扫描，
  // 剩余任何 `>` `<` 都是文件重定向。
  const command = raw.replace(/(^|\s)2>&1(?=\s|$)/g, "$1").replace(/\s+/g, " ").trim();
  const segments: ParsedSegment[] = [];
  let tokens: SegmentToken[] = [];
  let text = "";
  let unquotedGlob = false;
  let quote: "'" | '"' | null = null;

  const endToken = () => {
    if (text.length > 0) tokens.push({ text, unquotedGlob });
    text = "";
    unquotedGlob = false;
  };
  const endSegment = () => {
    endToken();
    if (tokens.length > 0) segments.push({ tokens });
    tokens = [];
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i] as string;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && (ch === "$" || ch === "`")) {
        // 双引号内变量/命令替换照样展开 —— 看不清，拒绝。
        return { ok: false, refusal: "command_substitution" };
      } else {
        text += ch;
      }
      continue;
    }
    switch (ch) {
      case " ":
      case "\t":
        endToken();
        break;
      case "'":
      case '"':
        endToken();
        quote = ch;
        break;
      case "&":
        if (command[i + 1] === "&") {
          i += 1;
          endSegment();
        } else {
          return { ok: false, refusal: "background" }; // 单 & = 后台执行 / 非常规
        }
        break;
      case "|":
        if (command[i + 1] === "|") i += 1;
        endSegment();
        break;
      case ";":
        endSegment();
        break;
      case "<":
      case ">":
        return { ok: false, refusal: "redirect" }; // 重定向即文件写
      case "(":
      case ")":
      case "{":
      case "}":
        return { ok: false, refusal: "subshell" };
      case "$":
      case "`":
        return { ok: false, refusal: "command_substitution" };
      case "\n":
      case "\r":
        return { ok: false, refusal: "multiline" };
      case "*":
      case "?":
      case "[":
        unquotedGlob = true;
        text += ch;
        break;
      case "\\": {
        if (command[i + 1] === "\\") return { ok: false, refusal: "unc" }; // UNC
        text += ch;
        break;
      }
      default:
        text += ch;
    }
  }
  if (quote) return { ok: false, refusal: "unclosed_quote" }; // 未闭合引号
  endSegment();
  return { ok: true, segments };
}

/* ── 段级判定：词边界匹配 + 参数约束 ── */

/** 参数名比较：POSIX 命令区分大小写（`-s` ≠ `-S`），PowerShell/Windows 不区分。 */
function entryFlagEquals(entry: SafeEntry, candidate: string, target: string): boolean {
  return entry.caseSensitiveFlags
    ? candidate === target
    : candidate.toLowerCase() === target.toLowerCase();
}

function entryIncludes(entry: SafeEntry, values: string[] | undefined, value: string): boolean {
  return values?.some((item) => entryFlagEquals(entry, value, item)) ?? false;
}

function entryFlagWithInlineValue(entry: SafeEntry, arg: string, flag: string): boolean {
  if (entry.caseSensitiveFlags) {
    return arg.startsWith(`${flag}=`) && arg.length > flag.length + 1;
  }
  const lowerArg = arg.toLowerCase();
  const lowerFlag = flag.toLowerCase();
  return lowerArg.startsWith(`${lowerFlag}=`) && lowerArg.length > lowerFlag.length + 1;
}

function argsMatchEntry(args: string[], entry: SafeEntry): boolean {
  if (entry.allowAnyArgs) return true;
  if (entry.argWhitelist) {
    return args.every((arg) => entryIncludes(entry, entry.argWhitelist, arg));
  }
  if (entry.requireAnyArgs) {
    const foundRequired = entry.requireAnyArgs.some((required) =>
      args.some(
        (arg) =>
          entryFlagEquals(entry, arg, required) ||
          entryFlagWithInlineValue(entry, arg, required),
      ),
    );
    if (!foundRequired) return false;
  }

  let positionalCount = 0;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--") continue;
    if (entryIncludes(entry, entry.flags, arg)) continue;

    const valueFlag = entry.valueFlags?.find(
      (flag) =>
        entryFlagEquals(entry, arg, flag) || entryFlagWithInlineValue(entry, arg, flag),
    );
    if (valueFlag) {
      if (entryFlagWithInlineValue(entry, arg, valueFlag)) continue;
      if (index + 1 >= args.length) return false;
      index += 1;
      continue;
    }

    if (
      entry.attachedValuePrefixes?.some((prefix) => {
        const candidate = entry.caseSensitiveFlags ? arg : arg.toLowerCase();
        const target = entry.caseSensitiveFlags ? prefix : prefix.toLowerCase();
        return candidate.startsWith(target) && candidate.length > target.length;
      })
    ) {
      continue;
    }
    if (entry.numericShortFlag && /^-\d+$/.test(arg)) continue;
    if (
      entry.shortFlagChars &&
      /^-[A-Za-z0-9]+$/.test(arg) &&
      [...arg.slice(1)].every((character) => entry.shortFlagChars?.includes(character))
    ) {
      continue;
    }

    const isFlag =
      arg.startsWith("-") ||
      (arg.startsWith("+") && !entry.positionalPlusFormat) ||
      (entry.slashFlags === true && arg.startsWith("/"));
    if (isFlag) return false;
    if (entry.positionalNone) return false;
    if (entry.positionalPlusFormat && !arg.startsWith("+")) return false;
    if (entry.allowPositionals === false) return false;
    positionalCount += 1;
  }
  return entry.maxPositionals === undefined || positionalCount <= entry.maxPositionals;
}

function segmentMatchesEntry(segment: ParsedSegment, entry: SafeEntry): boolean {
  const tokens = segment.tokens;
  if (tokens.length < entry.words.length) return false;
  if (normalizeCommandWord(tokens[0]!.text) !== entry.words[0]) return false;
  for (let i = 1; i < entry.words.length; i += 1) {
    if (tokens[i]!.text.toLowerCase() !== entry.words[i]) return false;
  }
  const args = tokens.slice(entry.words.length).map((token) => token.text);
  if (entry.exact && args.length > 0) return false;
  if (args.length > 0 && entry.requireFirstArgs) {
    const first = args[0]!.toLowerCase();
    if (!entry.requireFirstArgs.some((prefix) => first === prefix.toLowerCase())) {
      return false;
    }
  }
  return argsMatchEntry(args, entry);
}

/**
 * 只认「整条段只有版本/帮助参数」的调用形态（清单第 9 条：`xxx --version / --help` 判低）。
 *
 * 三条边界：
 * - 只接受 `--version` / `-V` / `--help` / `-h`：`-v` 在多数工具里是「啰嗦输出」，
 *   语义不唯一，不收（node/npm/python 的 `-v` 另有单列条目管着）；
 * - 首词必须是常规命令名（不含路径分隔符），避免把 `./x --help` 这类包装脚本收进来；
 * - 提权命令不收：`sudo --help` 属清单第 42 条「sudo 任意命令」判高，不能被只读档吞掉。
 */
const VERSION_OR_HELP_ARGS = new Set(["--version", "-V", "--help", "-h"]);

function isVersionOrHelpInvocation(segment: ParsedSegment): boolean {
  const [first, second, ...rest] = segment.tokens;
  if (!first || !second || rest.length > 0) return false;
  if (!VERSION_OR_HELP_ARGS.has(second.text)) return false;
  const word = normalizeCommandWord(first.text);
  if (PRIVILEGE_COMMANDS.has(word)) return false;
  return /^[a-z0-9][a-z0-9._-]*$/.test(word);
}

function segmentIsSafe(segment: ParsedSegment): boolean {
  // 未引号包裹的 glob：展开结果不可见（可能展开成危险 flag）→ 该段拒绝。
  if (segment.tokens.some((token) => token.unquotedGlob)) return false;
  if (isVersionOrHelpInvocation(segment)) return true;
  return SAFE_ENTRIES.some((entry) => segmentMatchesEntry(segment, entry));
}

/**
 * 判定一条 bash 命令是否属于「非变动类」可免询问自动放行。
 * 任何解析不了 / 拿不准 / 超长 / 超段数的情况都返回 false（照常弹窗）。
 */
export function isSafeReadOnlyCommand(command: string): boolean {
  if (!command || command.length > MAX_COMMAND_LENGTH) return false;
  const scanned = scanCommand(command);
  if (!scanned.ok || scanned.segments.length === 0) return false;
  if (scanned.segments.length > MAX_SEGMENTS) return false;
  if (!scanned.segments.every(segmentIsSafe)) return false;

  // 段间关联：切换目录后跑 git 会执行目标目录的 hooks（裸仓库利用面）→ 拒绝；
  // 多次切换目录的复合去向难判定 → 拒绝。
  const words = scanned.segments.map(
    (segment) => normalizeCommandWord(segment.tokens[0]!.text),
  );
  const pathChangeCount = words.filter((word) => PATH_CHANGING_COMMANDS.has(word)).length;
  if (pathChangeCount > 1) return false;
  if (pathChangeCount > 0 && words.some((word) => word === "git")) return false;
  return true;
}
