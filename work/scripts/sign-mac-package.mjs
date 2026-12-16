#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { homedir } from 'node:os';
import { chooseArchitecture, selectPackages, processPackages } from './mac-signing-selection.mjs';
import { prepareSigningKeychain } from '../apps/desktop/scripts/libreoffice-sign.mjs';
import { desktopRoot, discoverPackages, preparePackage, run } from './mac-signing-artifacts.mjs';
import { createDashboard, notaryKinds, notaryLine } from './mac-signing-dashboard.mjs';
import { runPackageWorker } from './mac-signing-process.mjs';
import { chooseOutputDirectory, createOutputDirectory } from './mac-signing-output.mjs';

export const defaultNotaryProfile = 'mobilework-enterprise';
export const defaultSigningJobs = 4;
const help = `本地 macOS 双架构签名、公证（不重新编译）
用法：bash sign-mac-package.sh [--input 包目录或DMG/ZIP/APP] [--p12 证书路径]
       [--profile 钥匙串公证配置名] [--notary-keychain 钥匙串路径] [--out 输出目录]
       [--arch x64|arm64|both] [--jobs 1|2|3|4] [--zip] [--identity 证书SHA1] [--dry-run | --inspect]
--input 可重复指定；支持 Actions 下载的外层 ZIP，以及 x64、arm64 包和 LibreOffice 组件。
默认只生成 DMG；--zip 额外生成应用 ZIP、blockmap 和更新清单。
默认公证配置 mobilework-enterprise，回车接受；TTY 使用固定进度面板。
默认最多 ${defaultSigningJobs} 个包并行；同一包内依次处理。--jobs 1 可串行运行。
未提供的必填参数在终端询问；.p12 密码仅隐藏输入，不接受密码命令参数。
--dry-run 只列出待处理包；--inspect 解包、检查实际架构与内嵌代码，不签名、不联网。
默认输出到 ~/Downloads/版本号-yyyymmddhhmmss，交互回车接受或输入新路径。
--out 指定本次完整输出目录并跳过询问；已有目录不会覆盖。仅全部完成后报告成功。`;

export function parseOptions(args) {
  const options = { inputs: [] };
  const values = { '--input': 'inputs', '--p12': 'p12', '--profile': 'profile', '--out': 'out', '--notary-keychain': 'notaryKeychain', '--identity': 'identity', '--arch': 'arch', '--jobs': 'jobs' };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--inspect') options.inspect = true;
    else if (arg === '--zip') options.zip = true;
    else if (values[arg]) {
      const value = args[++index];
      if (!value || value.startsWith('--')) throw new Error(`${arg} 缺少值`);
      if (arg === '--input') options.inputs.push(inputPath(value));
      else options[values[arg]] = value;
    } else throw new Error(`未知参数：${arg}；查看 --help`);
  }
  if (options.dryRun && options.inspect) throw new Error('--dry-run 与 --inspect 不能同时使用');
  if (options.arch && !['x64', 'arm64', 'both'].includes(options.arch)) throw new Error('--arch 只能为 x64、arm64 或 both');
  options.jobs = Number(options.jobs ?? defaultSigningJobs);
  if (![1, 2, 3, 4].includes(options.jobs)) throw new Error(`--jobs 只能为 1、2、3、4，默认 ${defaultSigningJobs}`);
  return options;
}

export async function prompt(label, { secret = false, fallback = '', input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) throw new Error(`缺少 ${label}。请在本机终端交互运行；密码不要发到聊天或写入命令。`);
  let muted = false;
  const questionOutput = new Writable({ write(chunk, encoding, callback) { if (!muted) output.write(chunk, encoding); callback(); } });
  Object.defineProperty(questionOutput, 'columns', { get: () => output.columns });
  const terminal = createInterface({ input, output: secret ? questionOutput : output, terminal: true });
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  terminal.once('SIGINT', interrupt);
  try {
    // 中文说明单独一行，编辑行只保留短提示；普通输入直接使用真实 TTY 的宽度和 resize 事件。
    output.write(`${label}${fallback ? ` [${fallback}]` : ''}：\n`);
    const answer = terminal.question('> ', { signal: controller.signal });
    muted = secret;
    const value = await answer;
    return secret ? value : value.trim() || fallback;
  } finally {
    terminal.close();
    questionOutput.destroy();
    if (secret) output.write('\n');
  }
}

export function inputPath(value) {
  // Finder 拖入路径会带引号或反斜线；只解路径转义，绝不 eval 用户输入。
  const stripped = value.trim().replace(/^(['"])(.*)\1$/, '$2').replace(/\\(.)/g, '$1');
  if (!stripped) throw new Error('路径不能为空');
  if (/[\r\n]/.test(stripped)) throw new Error('请一次输入一个完整路径');
  return resolve(stripped.startsWith('~/') ? join(homedir(), stripped.slice(2)) : stripped);
}

export async function main(args = process.argv.slice(2)) {
  const options = parseOptions(args);
  if (options.help) { console.log(help); return; }
  if (process.platform !== 'darwin') throw new Error('签名与公证必须在 macOS 上运行');
  if (!options.inputs.length) options.inputs.push(inputPath(await prompt('未签名包目录（可拖入包含两个架构的目录）')));
  const discovered = discoverPackages(options.inputs, { excludeRoots: [join(desktopRoot, 'dist-electron/local-signed'), ...(options.out ? [inputPath(options.out)] : [])] });
  const choose = async packages => {
    const available = [...new Set(packages.map(item => item.arch))];
    const arch = options.arch ?? (process.stdin.isTTY ? await chooseArchitecture(packages, prompt) : available.length === 1 ? available[0] : 'both');
    const selected = selectPackages(packages, arch);
    console.log(`待处理产物（选择 ${arch}，最多 ${options.jobs} 个包并行；同名 DMG/ZIP 合并）：`);
    for (const item of selected) console.log(`  ${item.kind.startsWith('component') ? '组件' : '应用'}：${item.source}`);
    return { selected, arch };
  };
  if (options.dryRun) { await choose(discovered); return; }
  const chosen = discovered.every(item => item.arch) ? await choose(discovered) : null;
  const output = await chooseOutputDirectory({ out: options.out, packages: chosen?.selected ?? discovered, ask: prompt, interactive: process.stdin.isTTY, pathFromInput: inputPath });
  process.umask(0o077);
  createOutputDirectory(output);
  console.log(`本次输出目录：${output}`);
  const workRoot = join(output, '.work');
  mkdirSync(workRoot);
  const manifest = { status: 'running', mode: options.inspect ? 'inspect' : 'sign-and-notarize', startedAt: new Date().toISOString(), packages: [], submissions: [] };
  const save = () => writeFileSync(join(output, 'signing-report.json'), JSON.stringify(manifest, null, 2) + '\n');
  let signing, dashboard;
  const cleanup = () => { signing?.cleanup(); };
  const controller = new AbortController();
  const interrupted = () => {
    if (controller.signal.aborted) return;
    controller.abort(); process.exitCode = 130;
    manifest.status = 'stopping'; dashboard?.update();
    if (!dashboard) console.error(`正在停止任务，等待在途操作结束后清理临时钥匙串；诊断目录：${output}`);
  };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  save();
  try {
    const preprepared = new Map();
    // 自定义文件名不能只猜架构，先检查实际应用；标准发布文件在选择后才解包。
    for (const [index, item] of discovered.entries()) {
      if (item.arch) continue;
      console.log(`识别输入架构：${item.name}`);
      const prepared = preparePackage(item, join(workRoot, `identify-${index}`));
      item.arch = prepared.arch; item.kind = prepared.item.kind;
      preprepared.set(item.source, prepared);
    }
    const { selected: packages, arch } = chosen ?? await choose(discovered);
    manifest.architecture = arch; manifest.jobs = options.jobs; save();
    if (!options.inspect) {
      options.p12 = inputPath(options.p12 ?? await prompt('.p12 证书路径'));
      if (!existsSync(options.p12)) throw new Error(`证书文件不存在：${options.p12}`);
      options.profile ??= await prompt('公证钥匙串配置名', { fallback: defaultNotaryProfile });
      if (!options.profile) throw new Error('公证配置名不能为空');
      run('/usr/bin/xcrun', ['--find', 'notarytool']);
      const credentials = ['--keychain-profile', options.profile, ...(options.notaryKeychain ? ['--keychain', options.notaryKeychain] : [])];
      console.log('检查钥匙串公证凭据…');
      run('/usr/bin/xcrun', ['notarytool', 'history', ...credentials], { timeout: 60_000 });
      let password = await prompt('.p12 密码（输入不回显，可为空）', { secret: true });
      try {
        signing = prepareSigningKeychain({
          env: { CSC_LINK: options.p12, CSC_KEY_PASSWORD: password },
          mkTempDir: () => mkdtempSync(join(workRoot, 'keychain-')),
          decodeLink: path => readFileSync(path),
          identityFilter: item => item.name.startsWith('Developer ID Application: ') && (!options.identity || item.hash === options.identity.toUpperCase()),
        });
      } finally { password = ''; }
      if (signing.identities.length !== 1) throw new Error('证书包含多个可用身份，请使用 --identity 指定 SHA1');
    }
    manifest.packages = packages.map(item => ({ source: item.source, label: `${item.arch} ${item.kind.startsWith('component') ? 'LibreOffice' : '主应用'}`, status: 'queued' }));
    if (!options.inspect) {
      for (const [index, item] of packages.entries()) {
        const keys = item.kind.startsWith('component') ? ['app'] : ['runtime', 'app', 'dmg'];
        for (const key of keys) manifest.submissions.push({ key: `${index}:${key}`, label: `${manifest.packages[index].label} / ${notaryKinds[key]}`, status: 'queued' });
      }
    }
    manifest.zip = Boolean(options.zip); save();
    const logFile = join(output, 'signing.log');
    writeFileSync(logFile, '');
    dashboard = createDashboard(manifest);
    await processPackages(packages, options.jobs, async (sourceItem, index) => {
      try {
        await runPackageWorker({
          sourceItem, index, output, workRoot, preprepared: preprepared.get(sourceItem.source),
          signing: signing && { identities: signing.identities, keychainFile: signing.keychainFile },
          options: { inspect: options.inspect, profile: options.profile, notaryKeychain: options.notaryKeychain, zip: options.zip },
        }, { signal: controller.signal, logFile, onEvent: event => {
          if (event.type === 'record') Object.assign(manifest.packages[index], event.value);
          else if (event.type === 'notary') {
            const submission = manifest.submissions.find(row => row.key === `${index}:${event.key}`);
            if (submission) { const { label, ...value } = event.value; Object.assign(submission, value); }
          }
          appendFileSync(logFile, `${new Date().toISOString()} [${index + 1}] ${event.type} ${event.value.status}\n`);
          save(); dashboard.update();
        } });
      } catch (error) {
        Object.assign(manifest.packages[index], { status: 'failed', error: error.message, finishedAt: new Date().toISOString() });
        save(); dashboard.update(); throw error;
      }
    }, controller.signal);
    manifest.status = options.inspect ? 'inspected' : 'complete';
    dashboard.stop();
    for (const submission of manifest.submissions) console.log(notaryLine(submission));
    console.log(`\n${options.inspect ? '解包检查通过（未执行签名、公证）' : '全部签名、公证及校验完成'}：${output}`);
  } catch (error) {
    dashboard?.stop();
    manifest.status = 'failed';
    manifest.error = error.message;
    console.error(`未完成，诊断记录：${output}/signing-report.json`);
    throw error;
  } finally {
    dashboard?.stop();
    cleanup();
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
    manifest.finishedAt = new Date().toISOString(); save();
    // 密钥由 cleanup 删除；保留失败时的包和公证提交 ID，便于诊断。
    if (manifest.status !== 'failed') rmSync(workRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`失败：${error.message}`); process.exitCode ??= 1; });
}
