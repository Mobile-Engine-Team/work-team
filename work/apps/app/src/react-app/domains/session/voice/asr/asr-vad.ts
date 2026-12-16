/**
 * Client-side fallback VAD (voice activity detection) over 16k int16 frames.
 *
 * The ASR server provides VAD via the `interrupt` flag, but it can be unstable
 * or absent — so we also compute RMS energy locally and OR the two signals. A
 * speech segment starts when energy crosses the on-threshold and ends after a
 * sustained silence gap. Used to drive 连续聆听 (auto start/segment/send).
 */

export type VadEvent = "speech-start" | "speech-end";

export type VadOptions = {
  /** RMS (0..1) above which a frame is considered speech. */
  onThreshold?: number;
  /** RMS below which a frame is considered silence (hysteresis). */
  offThreshold?: number;
  /** Silence duration (ms) after speech to declare the utterance ended. */
  silenceMs?: number;
  /** Minimum speech duration (ms) before a start is reported (debounce blips). */
  minSpeechMs?: number;
};

const DEFAULTS: Required<VadOptions> = {
  onThreshold: 0.02,
  offThreshold: 0.012,
  silenceMs: 800,
  minSpeechMs: 150,
};

/** Root-mean-square energy of an int16 frame, normalized to 0..1. */
export function frameRms(frame: Int16Array): number {
  if (frame.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < frame.length; i += 1) {
    const v = frame[i] / 0x8000;
    sum += v * v;
  }
  return Math.sqrt(sum / frame.length);
}

/**
 * Stateful VAD. Feed frames (with their wall-clock time) and/or the server's
 * interrupt signal; it emits "speech-start"/"speech-end" via the callback.
 */
export function createVad(opts: VadOptions & { onEvent: (event: VadEvent) => void }) {
  const cfg = { ...DEFAULTS, ...opts };
  let speaking = false;
  let serverSpeaking = false;
  let speechStartAt = 0;
  let lastVoiceAt = 0;
  let pendingStart = false;
  let pendingStartAt = 0;

  /** Combine local energy + server VAD; advance the state machine. */
  const evaluate = (localVoice: boolean, nowMs: number) => {
    const voice = localVoice || serverSpeaking;
    if (voice) {
      lastVoiceAt = nowMs;
      if (!speaking) {
        if (!pendingStart) {
          pendingStart = true;
          pendingStartAt = nowMs;
        } else if (nowMs - pendingStartAt >= cfg.minSpeechMs) {
          speaking = true;
          pendingStart = false;
          speechStartAt = pendingStartAt;
          opts.onEvent("speech-start");
        }
      }
    } else {
      pendingStart = false;
      if (speaking && nowMs - lastVoiceAt >= cfg.silenceMs) {
        speaking = false;
        opts.onEvent("speech-end");
      }
    }
  };

  return {
    /** Feed one audio frame at time `nowMs`. */
    pushFrame: (frame: Int16Array, nowMs: number) => {
      const rms = frameRms(frame);
      // Hysteresis: while speaking, stay in voice until below offThreshold.
      const localVoice = speaking ? rms >= cfg.offThreshold : rms >= cfg.onThreshold;
      evaluate(localVoice, nowMs);
    },
    /** Update the server VAD signal (interrupt). */
    setServerSpeaking: (value: boolean, nowMs: number) => {
      serverSpeaking = value;
      evaluate(false, nowMs); // re-evaluate; localVoice folded via OR inside
    },
    /** Force a silence flush (e.g. on stop) so a trailing segment ends. */
    flush: (nowMs: number) => {
      if (speaking) {
        speaking = false;
        opts.onEvent("speech-end");
      } else {
        pendingStart = false;
      }
      void speechStartAt;
      void nowMs;
    },
    isSpeaking: () => speaking,
  };
}
