/**
 * Diagnostic WAV recorder — accumulates the EXACT 16k mono int16 frames we send
 * to the ASR server, and exports them as a downloadable .wav on stop. Lets us
 * listen to precisely what the server receives, to tell capture-side problems
 * apart from server-side recognition. Diagnostic only; gated by a flag.
 */
const SAMPLE_RATE = 16000;

export type AsrWavRecorder = {
  push: (frame: Int16Array) => void;
  /** Build a WAV blob from everything pushed so far (null if empty). */
  toBlob: () => Blob | null;
  /** Trigger a browser download of the recorded WAV (no-op if empty). */
  download: (filename?: string) => void;
  reset: () => void;
  sampleCount: () => number;
};

/** Whether the diagnostic recorder is enabled (localStorage flag). */
export function isAsrWavDebugEnabled(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem("asr.debugWav") === "1";
  } catch {
    return false;
  }
}

function encodeWav(samples: Int16Array, sampleRate: number): Blob {
  const dataBytes = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  // RIFF header
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  // fmt chunk (PCM)
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // chunk size
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits/sample
  // data chunk
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(offset, samples[i], true);
    offset += 2;
  }
  return new Blob([buffer], { type: "audio/wav" });
}

export function createAsrWavRecorder(sampleRate = SAMPLE_RATE): AsrWavRecorder {
  let chunks: Int16Array[] = [];
  let total = 0;

  const collect = (): Int16Array => {
    const merged = new Int16Array(total);
    let pos = 0;
    for (const c of chunks) {
      merged.set(c, pos);
      pos += c.length;
    }
    return merged;
  };

  return {
    push: (frame) => {
      // Copy — the frame's ArrayBuffer is transferred from the worklet and the
      // client may also read it; keep our own owned copy.
      chunks.push(Int16Array.from(frame));
      total += frame.length;
    },
    toBlob: () => (total === 0 ? null : encodeWav(collect(), sampleRate)),
    download: (filename = `asr-capture-${total}.wav`) => {
      if (total === 0 || typeof document === "undefined") return;
      const blob = encodeWav(collect(), sampleRate);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    reset: () => {
      chunks = [];
      total = 0;
    },
    sampleCount: () => total,
  };
}
