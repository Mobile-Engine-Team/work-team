import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, copyFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import test from 'node:test';

const scripts = dirname(fileURLToPath(import.meta.url));
const cache = join(process.env.LOCALAPPDATA ?? '', 'electron-builder/Cache/nsis');
const compiler = existsSync(cache) ? readdirSync(cache).map(name => join(cache, name, 'makensis.exe')).find(existsSync) : undefined;
const skip = process.platform !== 'win32' ? '仅 Windows 执行 NSIS' : !compiler && '需要 NSIS 编译器';
const cleanup = readFileSync(join(scripts, '../build/installer.nsh'), 'utf8').match(/!macro KillInstallDirProcesses[\s\S]*?!macroend/)[0];
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function compile(root, name, body) {
  const script = join(root, `${name}.nsi`);
  writeFileSync(script, '\ufeff' + body);
  const result = spawnSync(compiler, ['/V2', script], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
}

function run(file, args = ['/S']) {
  const result = spawnSync(file, args, { windowsHide: true, windowsVerbatimArguments: true, timeout: 70000 });
  assert.ifError(result.error);
  return result.status;
}

for (const directory of ['app', "中文 app's #目录"]) test(`NSIS 清理保留自身、父进程与邻接安装，支持 ${directory}`, { skip }, async () => {
  const root = mkdtempSync(join(scripts, '.nsis-upgrade-test-'));
  const app = join(root, directory);
  const other = `${app}-other`;
  mkdirSync(app); mkdirSync(other);
  const children = [];
  try {
    compile(root, 'sleeper', `Unicode true
Name "测试子进程"
OutFile "${join(root, 'sleeper.exe')}"
RequestExecutionLevel user
SilentInstall silent
Section
FileOpen $0 "$EXEDIR\\ready.txt" w
FileWrite $0 "ready"
FileClose $0
Sleep 60000
SectionEnd
`);
    for (const dir of [app, other]) {
      const executable = join(dir, 'sleeper.exe');
      copyFileSync(join(root, 'sleeper.exe'), executable);
      children.push(spawn(executable, ['/S'], { windowsHide: true, stdio: 'ignore' }));
    }
    for (let i = 0; i < 100 && ![app, other].every(dir => existsSync(join(dir, 'ready.txt'))); i++) await wait(50);
    assert.ok([app, other].every(dir => existsSync(join(dir, 'ready.txt'))));
    const receipt = join(root, 'cleaned.txt');
    compile(root, 'host', `Unicode true
Name "测试原地卸载"
OutFile "${join(root, 'host.exe')}"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
${cleanup}
Section
WriteUninstaller "${join(app, 'uninstall.exe')}"
SectionEnd
Section "Uninstall"
StrCpy $INSTDIR "${app}"
!insertmacro KillInstallDirProcesses
FileOpen $1 "${receipt}" w
FileWrite $1 "$0"
FileClose $1
SectionEnd
`);
    assert.equal(run(join(root, 'host.exe')), 0);
    compile(root, 'parent', `Unicode true
Name "安装目录内的启动进程"
OutFile "${join(app, 'parent.exe')}"
RequestExecutionLevel user
SilentInstall silent
Section
ExecWait \`"${join(app, 'uninstall.exe')}" /S _?=${app}\` $0
SetErrorLevel $0
SectionEnd
`);
    assert.equal(run(join(app, 'parent.exe')), 0, '不能杀掉当前卸载器及其安装目录内的父进程');
    assert.equal(readFileSync(receipt, 'utf8'), '0');
    await wait(100);
    assert.notEqual(children[0].exitCode, null, '清理本安装的后台进程');
    assert.equal(children[1].exitCode, null, '不清理相同前缀的邻接安装');
  } finally {
    for (const child of children) {
      if (child.exitCode === null) {
        const exited = new Promise(resolve => child.once('exit', resolve));
        child.kill();
        await exited;
      }
    }
    assert.equal(dirname(root), scripts);
    rmSync(root, { recursive: true, force: true });
  }
});

test('临时目录执行失败后，用安装目录外的副本运行旧卸载器', { skip }, () => {
  const root = mkdtempSync(join(scripts, '.nsis-upgrade-test-'));
  const app = join(root, 'app'); mkdirSync(app);
  try {
    const require = createRequire(import.meta.url);
    const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
    const source = readFileSync(join(dirname(builderRequire.resolve('app-builder-lib/package.json')), 'templates/nsis/include/installUtil.nsh'), 'utf8');
    const fallback = source.slice(source.indexOf('    TryInPlace:'), source.indexOf('    CheckResult:'));
    assert.ok(fallback.includes('GetTempFileName'), '必须运行当前已应用补丁的模板');
    assert.ok(!fallback.includes('ExecWait \'"$uninstallerFileName"'), '不能原地运行旧卸载器');
    assert.ok(!source.slice(source.indexOf('  UninstallLoop:')).includes('$(appCannotBeClosed)'), '文件迁移失败不能误报客户端未退出');
    // 旧版的真实危险行为：按安装目录无差别终止进程。其余安装与注册表操作用隔离载荷代替。
    const legacyCleanup = `nsExec::ExecToLog '"$WINDIR\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $$_.ExecutablePath -and $$_.ExecutablePath.StartsWith($\\\'${app}\\$\\\') } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force }"'
Pop $0`;
    const receipt = join(root, 'legacy.txt');
    compile(root, 'legacy-host', `Unicode true
Name "旧卸载器夹具"
OutFile "${join(root, 'legacy-host.exe')}"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
!include "FileFunc.nsh"
Section
WriteUninstaller "${join(app, 'uninstall.exe')}"
SectionEnd
Section "Uninstall"
${legacyCleanup}
\${un.GetParameters} $0
FileOpen $1 "${receipt}" w
FileWrite $1 "$EXEPATH$\\r$\\n$0"
FileClose $1
SectionEnd
`);
    assert.equal(run(join(root, 'legacy-host.exe')), 0);
    assert.notEqual(run(join(app, 'uninstall.exe'), ['/S', `_?=${app}`]), 0, '旧卸载器夹具必须能复现自杀');
    const copyMacro = source.match(/!macro copyFile FROM TO[\s\S]*?!macroend/)[0]
      .replace('${StdUtils.GetParentPath} $R5 `${TO}`', '${GetParent} `${TO}` $R5');
    compile(root, 'fallback', `Unicode true
Name "覆盖安装兜底回归"
OutFile "${join(root, 'fallback.exe')}"
RequestExecutionLevel user
SilentInstall silent
!include "FileFunc.nsh"
${copyMacro}
Var installationDir
Var uninstallerFileName
Var uninstallerFileNameTemp
Section
StrCpy $installationDir "${app}"
StrCpy $uninstallerFileName "${join(app, 'uninstall.exe')}"
StrCpy $0 "/currentuser --updated"
StrCpy $R5 4
SetErrors
${fallback}
CheckResult:
StrCmp $R5 "4" +2 0
Abort "兜底复制不能覆盖重试计数"
SetErrorLevel $R0
Goto done
DoesNotExist:
Abort "不能启动旧卸载器"
done:
SectionEnd
`);
    assert.equal(run(join(root, 'fallback.exe')), 0);
    const content = readFileSync(receipt, 'utf8');
    assert.ok(!content.split('\r\n')[0].startsWith(app + '\\'));
    assert.match(content, /--updated/);
    assert.match(content, /KEEP_APP_DATA/);
    assert.equal(readdirSync(root).filter(name => /^ns.*\.tmp(?:\.exe)?$/i.test(name)).length, 0, '清理临时副本');
    assert.ok(existsSync(join(app, 'uninstall.exe')), '保留原始卸载器');
  } finally {
    assert.equal(dirname(root), scripts);
    rmSync(root, { recursive: true, force: true });
  }
});
