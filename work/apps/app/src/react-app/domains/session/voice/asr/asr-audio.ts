/**
 * Microphone capture for ASR: getUserMedia → AudioContext → AudioWorklet that
 * emits 16 kHz mono int16 PCM frames. The worklet runs the downsample/quantize
 * off the main thread (see asr-pcm-worklet.js). Each frame is delivered to the
 * caller as an Int16Array via `onFrame`.
 */
// `new URL(..., import.meta.url)` is the Vite-recognized form that emits the
// worklet as a SEPARATE asset file (so AudioWorklet.addModule can fetch it),
// with correct base rewriting for dev and the packaged (base: "./") build.
// A plain `?url` import inlines it into the chunk and addModule would fail.
const workletUrl = new URL("./asr-pcm-worklet.js", import.meta.url).href;

export type AsrAudioCapture = {
  stop: () => Promise<void>;
};

/** Ask for macOS mic permission via the Electron bridge (no-op on web). */
async function ensureMicPermission(): Promise<void> {
  const bridge = (
    globalThis as {
      __MOBILEWORK_ELECTRON__?: { system?: { askMicrophoneAccess?: () => Promise<unknown> } };
    }
  ).__MOBILEWORK_ELECTRON__;
  try {
    await bridge?.system?.askMicrophoneAccess?.();
  } catch {
    // Permission prompt failures fall through to getUserMedia, which will reject.
  }
}

/**
 * Start mic capture. Returns a handle whose `stop()` tears down the worklet,
 * AudioContext and MediaStream (so the OS mic indicator turns off). `onFrame`
 * receives 16k mono int16 frames; `onError` is called on capture failure.
 */
export async function startAsrAudioCapture(opts: {
  onFrame: (frame: Int16Array) => void;
  onError?: (error: Error) => void;
}): Promise<AsrAudioCapture> {
  await ensureMicPermission();

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        // Echo cancellation off (no speaker loop, and it can clip speech).
        // Noise suppression on (helps in noisy rooms). Auto gain off — we run a
        // deterministic AGC in the worklet (browser AGC is a black box that
        // fights our normalization and varies per platform).
        echoCancellation: false,
        noiseSuppression: true,
        autoGainControl: false,
      },
      video: false,
    });
  } catch (error) {
    // eslint-disable-next-line no-console
    console.warn("[asr-audio] getUserMedia failed:", error);
    throw error instanceof Error ? error : new Error("无法访问麦克风");
  }

  // Use the device's DEFAULT sample rate — do NOT force 16k. Forcing a 16k
  // AudioContext while the audio processing module runs at the hardware rate is
  // a known Chromium/Electron source of silent/empty capture. The worklet
  // resamples to 16k from the actual `sampleRate`, so any input rate is fine.
  const Ctx: typeof AudioContext =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    try {
      for (const track of stream.getTracks()) track.stop();
    } catch {
      /* ignore */
    }
    try {
      await ctx.close();
    } catch {
      /* ignore */
    }
  };

  try {
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "asr-pcm-processor");
    node.port.onmessage = (event: MessageEvent) => {
      const data = event.data;
      if (data instanceof Int16Array) opts.onFrame(data);
    };
    source.connect(node);
    // Keep the graph pulling without audibly playing back: a zero-gain sink.
    const sink = ctx.createGain();
    sink.gain.value = 0;
    node.connect(sink);
    sink.connect(ctx.destination);
    if (ctx.state === "suspended") await ctx.resume();
  } catch (error) {
    await stop();
    const err = error instanceof Error ? error : new Error("音频管线初始化失败");
    opts.onError?.(err);
    throw err;
  }

  return { stop };
}
