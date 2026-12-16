import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const BOOTSTRAP = join('node_modules', '@mobile-coder', 'engine', 'src', 'sandbox', 'bootstrap.ts');
const REQUIRED = ['MOBILE_WORK_PUB_PROC', 'MOBILE_WORKUAT_PUB_PROC', 'pub ? 34261', 'uatPub ? 34262'];

/**
 * 供方 mc-sdk-1109-v1 仍把公众生产 MOBILE_WORK_PUB_PROC 映到 34261、
 * 公众 UAT MOBILE_WORKUAT_PUB_PROC 映到 34262。原包字节不改。
 * 这里只核对已展开源码仍有这两档；缺任一档就拒绝安装，避免 UAT 落到 34258。
 */
export function applySandboxIdentityPatch(runtimeDir) {
  const file = join(runtimeDir, BOOTSTRAP);
  if (!existsSync(file)) {
    const manifest = join(runtimeDir, 'node_modules', '@mobile-coder', 'engine', 'package.json');
    if (!existsSync(manifest)) return 'skipped';
    throw new Error('已安装的引擎缺少 sandbox/bootstrap.ts，无法核对公众版端口');
  }
  const source = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  const missing = REQUIRED.filter((needle) => !source.includes(needle));
  if (missing.length > 0) {
    throw new Error(`引擎沙箱身份与 mc-sdk-1109-v1 不一致，缺少 ${missing.join(', ')}`);
  }
  return 'already';
}
