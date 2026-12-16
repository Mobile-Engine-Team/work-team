import { chmodSync, copyFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

// 普通名是安装包入口；即使复用缓存，也必须从本次目标产物刷新，不能沿用另一架构的副本。
export function copySidecarBinary(source, destinations) {
  for (const destination of new Set(destinations.filter(Boolean))) {
    if (resolve(source) === resolve(destination)) continue;
    // 先断开旧文件，避免旧硬链接/符号链接把覆盖写入传播到源产物。
    rmSync(destination, { force: true });
    copyFileSync(source, destination);
    chmodSync(destination, 0o755);
  }
}
