import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createRequire } from 'node:module';

import identity from '../electron/app-identity.cjs';
import { materializeSandboxInstallerFlag } from './prepare-mobile-coder-sandbox.mjs';
import { sandboxProduct } from './sandbox-product.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const cache = join(process.env.LOCALAPPDATA ?? '', 'electron-builder/Cache/nsis');
const compiler = existsSync(cache)
  ? readdirSync(cache).map(name => join(cache, name, 'makensis.exe')).find(existsSync)
  : undefined;

for (const buildEnv of ['prod', 'uat']) test(`NSIS ${buildEnv} 沙箱启动使用 Unicode 路径并等待真实子进程退出码`, {
  skip: process.platform !== 'win32' ? '仅 Windows 执行 NSIS' : !compiler && '需要 electron-builder 下载的 NSIS 编译器',
}, () => {
  const root = mkdtempSync(join(scriptDir, '.sandbox-launch-test-'));
  try {
    const product = sandboxProduct(buildEnv).windows;
    materializeSandboxInstallerFlag({ desktopRoot: root, platform: 'win32', arch: 'x64', buildEnv });
    const install = join(root, "中文 安装's #目录");
    const supplier = join(install, 'resources/mobile-coder-sandbox/win32-x64/sandbox');
    mkdirSync(supplier, { recursive: true });
    const source = readFileSync(join(scriptDir, '../build/mobile-coder-sandbox.nsh'), 'utf8');
    const start = source.indexOf('  StrCpy $2 ');
    const end = source.indexOf('  DetailPrint "沙箱供方安装器已完成');
    assert.ok(start > 0 && end > start, '必须执行生产宏的完整启动、等待和退出码检查');
    // 仅将权限提示替换为普通启动；结构布局、Unicode API、参数及等待逻辑使用生产源码。
    const runner = source.match(/!macro RunMobileCoderSandboxInstaller[\s\S]*?!macroend/)[0];
    const launch = `${runner}\n${source.slice(start, end)}`.replace('t "runas"', 't "open"');
    function compile(path, content) {
      writeFileSync(path, '\ufeff' + content, 'utf8');
      const result = spawnSync(compiler, ['/V2', path], { encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    compile(join(root, 'host.nsi'), `Unicode true
Name "沙箱启动回归"
OutFile "${join(root, 'host.exe')}"
RequestExecutionLevel user
SilentInstall silent
!include "LogicLib.nsh"
!include "${join(root, 'build/installer-sandbox.nsh')}"
Section
StrCpy $INSTDIR "${install}"
StrCpy $0 "install"
${launch}
SectionEnd
`);
    for (const exitCode of [0, 7]) {
      compile(join(root, 'child.nsi'), `Unicode true
Name "沙箱子进程夹具"
OutFile "${join(supplier, `${product}Install.exe`)}"
RequestExecutionLevel user
SilentInstall silent
!include "FileFunc.nsh"
Section
\${GetParameters} $0
FileOpen $1 "$EXEDIR\\arguments.txt" w
FileWriteUTF16LE $1 "$0"
FileClose $1
SetErrorLevel ${exitCode}
SectionEnd
`);
      const result = spawnSync(join(root, 'host.exe'), ['/S'], { timeout: 10000, windowsHide: true });
      assert.ifError(result.error);
      assert.equal(result.status, exitCode === 0 ? 0 : 2, '必须根据子安装器实际退出码判定成功或失败');
      assert.equal(readFileSync(join(supplier, 'arguments.txt'), 'utf16le'), `install --source "${supplier}" --silent`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const buildEnv of ['prod', 'uat']) test(`真实 NSIS ${buildEnv} 卸载：先调用供方，失败保留应用，升级/同环境共享时跳过`, {
  skip: process.platform !== 'win32' ? '仅 Windows 执行 NSIS' : !compiler && '需要 NSIS 编译器',
}, () => {
  const root = mkdtempSync(join(scriptDir, '.sandbox-uninstall-test-'));
  const registry = `Software\\MobileWorkUninstallTest-${basename(root)}`;
  const owner = `MobileWorkOwnerTest-${basename(root)}`;
  try {
    const req = createRequire(import.meta.url);
    const builderReq = createRequire(req.resolve('electron-builder/package.json'));
    const template = readFileSync(join(dirname(builderReq.resolve('app-builder-lib/package.json')), 'templates/nsis/uninstaller.nsh'), 'utf8');
    assert.ok(template.indexOf('!insertmacro customBeforeUnInstall') > 0);
    assert.ok(template.indexOf('!insertmacro customBeforeUnInstall') < template.indexOf('# delete the installed files'));
    const product = sandboxProduct(buildEnv).windows;
    // 与 materializeSandboxInstallerFlag 写入的 MW_SANDBOX_APP_NAME 同源。卸载扫描只认这个安装名。
    const appName = identity.resolveAppIdentity({ buildEnv }).productName;
    const otherEnvName = identity.resolveAppIdentity({ buildEnv: buildEnv === 'uat' ? 'prod' : 'uat' }).productName;
    materializeSandboxInstallerFlag({ desktopRoot: root, platform: 'win32', arch: 'x64', buildEnv });
    writeFileSync(join(root, 'installer-sandbox.nsh'), readFileSync(join(root, 'build/installer-sandbox.nsh')));
    const errorMessage = join(root, 'error-message.txt');
    const production = readFileSync(join(scriptDir, '../build/mobile-coder-sandbox.nsh'), 'utf8');
    // 一条 Call 替换一条 Abort，不改变生产宏中相对跳转的指令数。
    const observers = [];
    const observed = production.replace(/Abort "([^"]+)"/g, (_, message) => {
      const name = `un.ObserveSandboxAbort${observers.length}`;
      const text = message.replaceAll('${OPERATION}', '卸载');
      observers.push(`Function ${name}\nFileOpen $9 "${errorMessage}" w\nFileWriteUTF16LE $9 "${text}"\nFileClose $9\nAbort "${text}"\nFunctionEnd`);
      return `Call ${name}`;
    });
    writeFileSync(join(root, 'sandbox.nsh'), '\ufeff' + observed.replace('t "runas"', 't "open"').replace('i 0x140', 'i 0x540').replaceAll('$SYSDIR\\sc.exe', join(root, 'query.exe')).replaceAll('$WINDIR\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', join(root, 'process-query.exe')) + '\n' + observers.join('\n'));
    const app = join(root, "中文 安装's #目录");
    const vendor = join(app, 'resources/mobile-coder-sandbox/win32-x64/sandbox');
    const outcome = join(root, 'outcome.txt');
    const receipt = join(root, 'receipt.txt');
    function compile(name, source) {
      const file = join(root, `${name}.nsi`);
      writeFileSync(file, '\ufeff' + source);
      const result = spawnSync(compiler, ['/V2', file], { encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stdout + result.stderr);
    }
    compile('query', `Unicode true
Name "服务状态夹具"
OutFile "${join(root, 'query.exe')}"
RequestExecutionLevel user
SilentInstall silent
Section
ReadEnvStr $0 MW_TEST_SERVICE_QUERY_ERROR
StrCmp $0 "1" query_error
ReadEnvStr $0 MW_TEST_SERVICE_REMAINS
StrCmp $0 "1" remains
ReadEnvStr $0 MW_TEST_ALREADY_REMOVED
StrCmp $0 "1" removed
IfFileExists "${receipt}" removed remains
removed:
SetErrorLevel 1060
Goto done
remains:
SetErrorLevel 0
Goto done
query_error:
SetErrorLevel 5
done:
SectionEnd
`);
    compile('process-query', `Unicode true
Name "沙箱进程查询夹具"
OutFile "${join(root, 'process-query.exe')}"
RequestExecutionLevel user
SilentInstall silent
Section
ReadEnvStr $0 MW_TEST_PROCESS_QUERY_ERROR
StrCmp $0 "1" query_error
ReadEnvStr $0 MW_TEST_PROCESS_REMAINS
StrCmp $0 "1" remains
SetErrorLevel 0
Goto done
remains:
SetErrorLevel 1
Goto done
query_error:
SetErrorLevel 2
done:
SectionEnd
`);
    compile('host', `Unicode true
Name "卸载回归"
OutFile "${join(root, 'host.exe')}"
RequestExecutionLevel user
SilentInstall silent
SilentUnInstall silent
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!define BUILD_UNINSTALLER
!define MW_PRODUCT_FAMILY "MobileWork"
!define MW_UNINSTALL_SCAN_KEY "${registry}"
!include "${join(root, 'sandbox.nsh')}"
Section
WriteUninstaller "${join(root, 'uninstall.exe')}"
SectionEnd
Function un.onInit
StrCpy $INSTDIR "${app}"
SetRegView 64
WriteRegStr HKCU "${registry}\\${owner}" "DisplayName" "${appName}"
WriteRegStr HKCU "Software\\${owner}" "InstallLocation" "$INSTDIR"
ReadEnvStr $0 MW_TEST_OTHER
StrCmp $0 "1" 0 +2
WriteRegStr HKCU "${registry}\\other" "DisplayName" "${appName}"
StrCmp $0 "2" 0 +2
WriteRegStr HKCU "${registry}\\other" "DisplayName" "MobileCoder"
StrCmp $0 "3" 0 +2
WriteRegStr HKCU "${registry}\\other" "DisplayName" "${otherEnvName}"
FunctionEnd
Function un.onUninstSuccess
DeleteRegKey HKCU "${registry}"
DeleteRegKey HKCU "Software\\${owner}"
FileOpen $0 "${outcome}" w
FileWrite $0 "success"
FileClose $0
FunctionEnd
Function un.onUninstFailed
DeleteRegKey HKCU "${registry}"
DeleteRegKey HKCU "Software\\${owner}"
FileOpen $0 "${outcome}" w
FileWrite $0 "failed"
FileClose $0
FunctionEnd
Section "Uninstall"
!insertmacro UninstallMobileCoderSandbox
RMDir /r "$INSTDIR"
SectionEnd
`);
    assert.equal(spawnSync(join(root, 'host.exe'), ['/S'], { timeout: 10000 }).status, 0);
    for (const scenario of ['success', 'failure', 'residual', 'residual-running', 'residual-process-running', 'usage', 'updated', 'shared', 'shared-coder', 'other-env', 'missing', 'remaining', 'absent', 'absent-missing', 'process-running', 'process-query-error', 'service-query-error']) {
      mkdirSync(vendor, { recursive: true });
      rmSync(outcome, { force: true }); rmSync(receipt, { force: true });
      rmSync(errorMessage, { force: true });
      compile('supplier', `Unicode true
Name "卸载子程序夹具"
OutFile "${join(vendor, `${product}Install.exe`)}"
RequestExecutionLevel user
SilentInstall silent
!include "FileFunc.nsh"
Section
\${GetParameters} $0
FileOpen $1 "${receipt}" w
FileWrite $1 "$0"
FileClose $1
SetErrorLevel ${scenario === 'failure' ? 7 : scenario.startsWith('residual') ? 9 : scenario === 'usage' ? 18 : 0}
SectionEnd
`);
      if (scenario === 'missing' || scenario === 'absent-missing') rmSync(join(vendor, `${product}Install.exe`));
      // 在独立夹具目录直接运行卸载器，避免 NSIS 自复制子进程晚于父进程退出。
      const run = spawnSync(join(root, 'uninstall.exe'), ['/S', ...(scenario === 'updated' ? ['--updated'] : []), `_?=${root}`], {
        timeout: 15000, windowsHide: true, windowsVerbatimArguments: true, env: { ...process.env, MW_TEST_OTHER: scenario === 'shared' ? '1' : scenario === 'shared-coder' ? '2' : scenario === 'other-env' ? '3' : '0', MW_TEST_SERVICE_REMAINS: ['remaining', 'residual-running'].includes(scenario) ? '1' : '0', MW_TEST_ALREADY_REMOVED: scenario.startsWith('absent') ? '1' : '0', MW_TEST_PROCESS_REMAINS: ['process-running', 'residual-process-running'].includes(scenario) ? '1' : '0', MW_TEST_PROCESS_QUERY_ERROR: scenario === 'process-query-error' ? '1' : '0', MW_TEST_SERVICE_QUERY_ERROR: scenario === 'service-query-error' ? '1' : '0' },
      });
      assert.ifError(run.error);
      const deadline = Date.now() + 15000;
      while (!existsSync(outcome) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30);
      const failed = ['failure', 'residual-running', 'residual-process-running', 'usage', 'missing', 'remaining', 'process-running', 'process-query-error', 'service-query-error'].includes(scenario);
      assert.equal(readFileSync(outcome, 'utf8'), failed ? 'failed' : 'success', scenario);
      assert.equal(existsSync(app), failed, `${scenario}: 失败必须保留应用载荷`);
      assert.equal(existsSync(receipt), !['updated', 'shared', 'missing', 'absent', 'absent-missing'].includes(scenario), scenario);
      if (scenario === 'residual') assert.equal(existsSync(errorMessage), false, '已确认移除活动组件后允许继续卸载客户端');
      if (scenario === 'residual-running' || scenario === 'residual-process-running') assert.match(readFileSync(errorMessage, 'utf16le'), /无法确认已移除.*退出码 9/);
      if (scenario === 'usage') assert.match(readFileSync(errorMessage, 'utf16le'), /返回 exit 18/);
      if (existsSync(receipt)) assert.equal(readFileSync(receipt, 'utf8'), 'uninstall --silent');
    }
  } finally {
    for (const key of [registry, `Software\\${owner}`]) spawnSync('reg.exe', ['delete', `HKCU\\${key}`, '/f'], { windowsHide: true });
    assert.equal(dirname(root), scriptDir);
    rmSync(root, { recursive: true, force: true });
  }
});

test('NSIS 首次安装读取目录时不越过字符串所在的可读内存页', {
  skip: process.platform !== 'win32' ? '仅 Windows 执行 NSIS' : !compiler && '需要 electron-builder 下载的 NSIS 编译器',
}, () => {
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve('electron-builder/package.json'));
  const builderRoot = dirname(builderRequire.resolve('app-builder-lib/package.json'));
  const source = readFileSync(join(builderRoot, 'templates/nsis/multiUser.nsh'), 'utf8');
  const copy = source.match(/\$\{If\} \$1 == 0\s*([\s\S]*?)\s*System::Call 'OLE32::CoTaskMemFree/);
  assert.ok(copy, '必须执行打包依赖中实际的目录字符串复制代码');
  const root = mkdtempSync(join(scriptDir, '.sandbox-launch-test-'));
  try {
    const script = join(root, 'folder.nsi');
    const executable = join(root, 'folder.exe');
    writeFileSync(script, '\ufeff' + `Unicode true
Name "安装目录读取回归"
OutFile "${executable}"
RequestExecutionLevel user
SilentInstall silent
Section
; 将短字符串放在可读页末尾，下一页禁止访问，使越界读取确定性失败。
System::Call 'kernel32::VirtualAlloc(p 0, p 8192, i 0x3000, i 4) p.r7'
IntCmp $7 0 failed
IntOp $6 $7 + 4096
System::Call 'kernel32::VirtualProtect(p r6, p 4096, i 1, *i .r5) i.r4'
IntCmp $4 0 failed
IntOp $2 $6 - 32
System::Call '*$2(&w8 "目录 abc")'
${copy[1]}
StrCmp $0 "目录 abc" 0 failed
System::Call 'kernel32::VirtualFree(p r7, p 0, i 0x8000)'
SetErrorLevel 0
Goto done
failed:
SetErrorLevel 7
done:
SectionEnd
`, 'utf8');
    const compiled = spawnSync(compiler, ['/V2', script], { encoding: 'utf8', windowsHide: true });
    assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
    const run = spawnSync(executable, ['/S'], { timeout: 10000, windowsHide: true });
    assert.ifError(run.error);
    assert.equal(run.status, 0, '短目录字符串不得触发 System.dll 越界读取或损坏路径');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
