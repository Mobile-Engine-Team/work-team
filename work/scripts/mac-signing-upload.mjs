// 百分比来自 notarytool，字节数和近 10 秒平均速度为基于文件大小的估算，不是网卡线速。
export function createUploadTracker(totalBytes, { now = Date.now } = {}) {
  let samples = [];
  return percent => {
    const at = now();
    const bytes = Math.round(totalBytes * percent / 100);
    if (samples.length && bytes < samples.at(-1).bytes) samples = [];
    samples.push({ at, bytes });
    while (samples.length > 2 && samples[1].at < at - 10_000) samples.shift();
    const first = samples[0];
    const rate = at > first.at ? (bytes - first.bytes) * 1000 / (at - first.at) : null;
    return {
      percent, uploadedBytes: bytes, totalBytes, bytesPerSecond: rate,
      remainingSeconds: rate > 0 ? Math.ceil((totalBytes - bytes) / rate) : null,
      updatedAt: new Date(at).toISOString(),
    };
  };
}
