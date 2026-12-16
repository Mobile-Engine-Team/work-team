// 把 macOS 的 .dmg 从 electron-builder 原产的 UDBZ 转成 ULMO（LZMA，约小 7%）。
// ULMO 不在 `dmg.format` 白名单里（写配置会被校验拒绝），只能在产物生成后转换。
//
// 顺序约束：转换会整体重写 dmg 文件，所以将来若启用 dmg 签名（`dmg.sign`），签名必须在转换之后。
// 失败处理：默认软失败（保留原 UDBZ 包并告警）；MOBILEWORK_DMG_ULMO_STRICT=1 改为硬失败。

const { execFileSync } = require("node:child_process");
const { renameSync, rmSync, statSync } = require("node:fs");

const MARK = "[dmg-ulmo]";
const STRICT = process.env.MOBILEWORK_DMG_ULMO_STRICT === "1";

/** 读 dmg 的压缩格式（读不到就返回 null，调用方按“未知”处理）。 */
function imageFormat(file) {
  try {
    // 只取 stdout：新版 macOS 对 hdiutil imageinfo 打弃用告警，别让它污染构建日志。
    const out = execFileSync("hdiutil", ["imageinfo", file], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.match(/^\s*Format:\s*(\S+)/m)?.[1] ?? null;
  } catch {
    return null;
  }
}

module.exports = async function afterAllArtifactBuild(buildResult) {
  // dmg 与 hdiutil 都只存在于 macOS；其他平台直接跳过（钩子挂在 .dmg 目标上，不是平台判断）。
  if (process.platform !== "darwin") return [];

  const dmgs = (buildResult?.artifactPaths ?? []).filter(
    (file) => typeof file === "string" && file.endsWith(".dmg"),
  );

  for (const dmg of dmgs) {
    const before = statSync(dmg).size;
    if (imageFormat(dmg) === "ULMO") {
      console.log(`${MARK} ${dmg}: 已是 ULMO，跳过（幂等）`);
      continue;
    }

    // ⚠️ hdiutil convert 会给不以 .dmg 结尾的输出名再补一个 .dmg，临时名必须带 .dmg。
    const tmp = `${dmg}.ulmo.tmp.dmg`;
    try {
      rmSync(tmp, { force: true });
      execFileSync("hdiutil", ["convert", dmg, "-format", "ULMO", "-o", tmp], { stdio: "inherit" });

      // 只有“格式确认为 ULMO 且确实更小”才替换，避免把好包换成坏包。
      const after = statSync(tmp).size;
      if (imageFormat(tmp) !== "ULMO") throw new Error("转换结果格式不是 ULMO");
      if (!(after > 0 && after < before)) {
        throw new Error(`转换结果没有更小（${after} vs ${before}），保留原 dmg`);
      }

      renameSync(tmp, dmg); // 同一目录内的原子替换
      // 旧 blockmap 已不对应新 dmg（mac 自动更新走 zip，无人消费它）。
      rmSync(`${dmg}.blockmap`, { force: true });
      console.log(
        `${MARK} ${dmg}: ${before} → ${after} B（-${((before - after) / 1048576).toFixed(1)} MB，ULMO）`,
      );
    } catch (error) {
      rmSync(tmp, { force: true });
      // 兜底清掉 hdiutil 可能创建出来的变体名，避免留下垃圾
      rmSync(`${dmg}.ulmo.tmp`, { force: true });
      rmSync(`${dmg}.ulmo.tmp.dmg.dmg`, { force: true });
      const message = `${MARK} ${dmg}: 转换 ULMO 失败，保留原 dmg（UDBZ）：${(error && error.message) || error}`;
      if (STRICT) throw new Error(message);
      console.warn(`⚠️ ${message}（设 MOBILEWORK_DMG_ULMO_STRICT=1 可让构建在此失败）`);
    }
  }

  return [];
};
