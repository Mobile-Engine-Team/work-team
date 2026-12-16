// electron-builder `afterAllArtifactBuild` 的唯一入口（该配置项只接受单个路径）。
// 按顺序分发：deb 去硬链接（Linux）→ dmg 转 ULMO（macOS）；各钩子自行判断平台并软失败。

const debDereferenceHardLinks = require("./deb-dereference-hardlinks.cjs");
const dmgUlmoArtifacts = require("./electron-ulmo-artifacts.cjs");

module.exports = async function afterAllArtifactBuild(buildResult) {
  const artifacts = [];
  for (const hook of [debDereferenceHardLinks, dmgUlmoArtifacts]) {
    const result = await hook(buildResult);
    if (Array.isArray(result)) artifacts.push(...result);
  }
  return artifacts;
};
