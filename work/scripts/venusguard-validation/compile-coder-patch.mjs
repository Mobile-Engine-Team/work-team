import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, cp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { vendorRelease } from './vendor-release.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const requireApp = createRequire(path.join(root, 'apps/app/package.json'));
const ts = requireApp('typescript');

export async function compileCoderPatch(source) {
  // 输入 SHA 已由 build.mjs 校验；补丁只允许修改插件源码，拒绝逃出解包目录。
  const changedFiles = new Set();
  for (const patchName of vendorRelease.patches) {
    const content = (await readFile(path.join(here, patchName), 'utf8')).replaceAll('\r\n', '\n');
    const entries = [...content.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match => match[1]);
    assert(entries.length > 0);
    for (const header of content.matchAll(/^(?:--- a|\+\+\+ b)\/(.+)$/gm)) {
      assert(/^src\/[a-z/-]+\.ts$/.test(header[1]));
    }
    execFileSync('git', ['apply', '--unsafe-paths', '--directory', source.replaceAll('\\', '/'), '-'], { cwd: root, stdio: 'pipe', input: content });
    for (const file of entries) changedFiles.add(file);
  }
  const files = [...changedFiles];
  const versionFile = 'src/core/vendor-defaults.ts';
  const versionSource = await readFile(path.join(source, versionFile), 'utf8');
  assert(versionSource.includes(`export const VENDOR_VERSION = "${vendorRelease.version}"`));
  await writeFile(path.join(source, versionFile), versionSource.replace(
    `export const VENDOR_VERSION = "${vendorRelease.version}"`, `export const VENDOR_VERSION = "${vendorRelease.patchedVersion}"`));
  files.push(versionFile);
  // 对补丁源码做严格类型检查，未修改模块消费厂商随包声明，不伪造第三方类型。
  const check = path.join(source, '.coder-typecheck');
  await cp(path.join(source, 'dist'), check, { recursive: true,
    filter: entry => !path.extname(entry) || entry.endsWith('.d.ts') });
  for (const file of files) {
    const target = path.join(check, file.slice(4));
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(source, file), target);
  }
  const program = ts.createProgram(files.map(file => path.join(check, file.slice(4))), {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022, moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true, skipLibCheck: true, declaration: true, emitDeclarationOnly: true, esModuleInterop: true, types: ['node'],
    typeRoots: [path.dirname(path.dirname(requireApp.resolve('@types/node/package.json')))],
  });
  const diagnostics = ts.getPreEmitDiagnostics(program);
  assert.equal(diagnostics.length, 0, ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: name => name, getCurrentDirectory: () => source, getNewLine: () => '\n',
  }));
  // 仅重编译补丁涉及的模块；其余 dist 和运行依赖保持厂商原样。
  for (const file of files) {
    const input = await readFile(path.join(source, file), 'utf8');
    const result = ts.transpileModule(input, { fileName: file, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022,
        isolatedModules: true, sourceMap: true, esModuleInterop: true } });
    const errors = result.diagnostics?.filter(item => item.category === ts.DiagnosticCategory.Error) ?? [];
    assert.equal(errors.length, 0, ts.formatDiagnosticsWithColorAndContext(errors, {
      getCanonicalFileName: name => name, getCurrentDirectory: () => source, getNewLine: () => '\n',
    }));
    const output = path.join(source, file.replace(/^src\//, 'dist/').replace(/\.ts$/, '.js'));
    await writeFile(output, result.outputText);
    // 使用已通过严格检查的 Program 生成声明，支持厂商源码中的推导返回类型。
    const sourceFile = program.getSourceFile(path.join(check, file.slice(4)));
    assert(sourceFile, '缺少已检查源码: ' + file);
    const declarations = [];
    const emitted = program.emit(sourceFile, (name, text) => {
      assert(name.endsWith('.d.ts'), '非预期声明产物: ' + name);
      declarations.push(text);
    }, undefined, true);
    assert.equal(emitted.emitSkipped, false, '声明生成跳过: ' + file);
    assert.equal(emitted.diagnostics.length, 0, '声明生成失败: ' + file);
    assert.equal(declarations.length, 1, '声明产物数量异常: ' + file);
    await writeFile(output.replace(/\.js$/, '.d.ts'), declarations[0]);
    const map = JSON.parse(result.sourceMapText);
    map.sources = [path.relative(path.dirname(output), path.join(source, file)).replaceAll('\\', '/')];
    await writeFile(`${output}.map`, JSON.stringify(map));
  }
  for (const file of ['package.json', 'package-lock.json']) {
    const location = path.join(source, file);
    const data = JSON.parse(await readFile(location, 'utf8'));
    data.version = vendorRelease.patchedVersion;
    if (data.packages?.['']) data.packages[''].version = vendorRelease.patchedVersion;
    await writeFile(location, JSON.stringify(data, null, 2) + '\n');
  }
}
