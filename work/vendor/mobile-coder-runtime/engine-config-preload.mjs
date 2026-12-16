import { syncGlobalLegacyConfig, workspaceConfigDiscovery } from './engine-config-compat.mjs';

if (process.env.MOBILEWORK_MC_SDK_COMPAT_CONFIG === '1') {
  const directory = process.env.MOBILE_CODER_CONFIG_DIR;
  await syncGlobalLegacyConfig(directory);
  const { Filesystem } = await import('@mobile-coder/engine/util/filesystem');
  const { Instance } = await import('@mobile-coder/engine/project/instance');
  // 宿主工作区标记限定配置与资源发现范围；SDK 支持该契约后可移除此发现适配。
  Object.assign(Filesystem, workspaceConfigDiscovery(Filesystem));
  const provide = Instance.provide;
  Instance.provide = input => provide({ ...input, init: async () => {
    await syncGlobalLegacyConfig(directory);
    await input.init?.();
  } });
}

await import("./skill-policy-runtime.mjs");

await import("./model-config-runtime.mjs");
