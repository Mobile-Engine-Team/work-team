import assert from 'node:assert/strict';

// Coder 专用包：厂商第三次交付为不可变基线，源码补丁单独留档。
export const vendorRelease = {
  archive: "out/xuqiu/security/venustech-venusguard-1.0.7-Mo-Win-x64-20261023-001-vendor3-source.tgz",
  sha256: "c1ffd50feedcddd271eb35066b6295d0d1c9db45224651f630dcdf23c0a04b9b",
  version: "1.0.7-Mo-20261023-001",
  // 厂商附件补丁：attachment-nonblock.zip，2026-10-29 交付。
  attachmentPatchSha256: "f0241072f7db0b89a8b263603ec276876728125ad1c68a5d77e71187f22ef94c",
  patches: ["coder-approval.patch", "attachment-nonblock.patch"],
  patchedVersion: "1.0.7-Mo-20261029-001",
};

// 厂商上报协议最多接受 32 字符；在构建及验证脚本导入时阻止超长版本交付。
assert(vendorRelease.patchedVersion.length <= 32, "Guard 上报版本号不得超过 32 字符");
