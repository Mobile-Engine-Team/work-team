/**
 * AudioWorkletProcessor: mic stream → 16 kHz mono int16 PCM frames for ASR.
 *
 * Speech front-end (in order), all off the main thread:
 *   1) High-pass ~80 Hz — removes DC offset + low-frequency rumble (HVAC, desk
 *      vibration, plosives) that waste dynamic range and confuse the model.
 *   2) Anti-alias low-pass below the 16k Nyquist — required before downsampling,
 *      else >8 kHz content folds back as noise.
 *   3) Streaming linear resample to 16k (carries phase + previous sample across
 *      render quanta, so no per-block seam glitch).
 *   4) AGC: normalize toward a target RMS with fast-attack/slow-release gain and
 *      a limiter — cloud ASR is trained on phone/headset-level audio, so quiet
 *      or far-field mic input recognizes poorly without level normalization.
 *      We do AGC here (deterministic) and disable the browser's own AGC.
 *   5) int16 quantize, ~FRAME_MS frames.
 */
const TARGET_RATE = 16000;
// 160ms frames = 2560 samples = 5120 bytes per infer packet, matching the
// official JiuTian Python sample (asr_client_reconstruction…jiutian: CHUNK=2560).
const FRAME_MS = 160;
const FRAME_SAMPLES = (TARGET_RATE * FRAME_MS) / 1000; // 2560 samples per frame

// AGC parameters (operate on float [-1,1] at TARGET_RATE).
const AGC_TARGET_RMS = 0.16; // ≈ -16 dBFS RMS, a healthy speech level
const AGC_MAX_GAIN = 12; // up to ~21 dB boost for quiet/far speech
const AGC_NOISE_FLOOR = 0.005; // don't amplify near-silence (avoid pumping noise)
const AGC_LIMIT = 0.97; // hard ceiling to prevent clipping
// Per-sample smoothing coefficients at 16k (a = exp(-1/(tau*fs))).
const ENV_COEF = Math.exp(-1 / (0.05 * TARGET_RATE)); // 50ms envelope
const GAIN_ATTACK = Math.exp(-1 / (0.01 * TARGET_RATE)); // 10ms (gain down fast)
const GAIN_RELEASE = Math.exp(-1 / (0.4 * TARGET_RATE)); // 400ms (gain up slow)

/** RBJ-cookbook biquad (low-pass / high-pass). */
class Biquad {
  constructor() {
    this.b0 = 1;
    this.b1 = 0;
    this.b2 = 0;
    this.a1 = 0;
    this.a2 = 0;
    this.x1 = 0;
    this.x2 = 0;
    this.y1 = 0;
    this.y2 = 0;
  }

  _set(b0, b1, b2, a0, a1, a2) {
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  setLowpass(fc, fs, q) {
    const w0 = (2 * Math.PI * fc) / fs;
    const cosw = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    this._set((1 - cosw) / 2, 1 - cosw, (1 - cosw) / 2, 1 + alpha, -2 * cosw, 1 - alpha);
  }

  setHighpass(fc, fs, q) {
    const w0 = (2 * Math.PI * fc) / fs;
    const cosw = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * q);
    this._set((1 + cosw) / 2, -(1 + cosw), (1 + cosw) / 2, 1 + alpha, -2 * cosw, 1 - alpha);
  }

  process(x) {
    const y =
      this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

class AsrPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buf = new Int16Array(FRAME_SAMPLES);
    this._filled = 0;

    this._ratio = sampleRate / TARGET_RATE; // input samples per output sample
    this._needsResample = Math.abs(this._ratio - 1) > 1e-6;
    this._needsAntiAlias = sampleRate > TARGET_RATE + 1;

    // High-pass at source rate (DC/rumble removal).
    this._hp = new Biquad();
    this._hp.setHighpass(80, sampleRate, 0.707);

    // Cascaded 2-stage low-pass ≈ 4th-order anti-alias, cutoff below 8k Nyquist.
    this._lp1 = new Biquad();
    this._lp2 = new Biquad();
    if (this._needsAntiAlias) {
      const fc = TARGET_RATE * 0.45; // ~7.2 kHz
      this._lp1.setLowpass(fc, sampleRate, 0.707);
      this._lp2.setLowpass(fc, sampleRate, 0.707);
    }

    // Resampler state.
    this._prev = 0;
    this._phase = 0;
    this._primed = false;

    // AGC state.
    this._envSq = 0; // smoothed mean-square envelope
    this._gain = 1;
  }

  /** AGC + limiter on a float sample at 16k, then quantize + frame. */
  _emit(sample) {
    // Envelope (mean square) with smoothing.
    this._envSq = ENV_COEF * this._envSq + (1 - ENV_COEF) * sample * sample;
    const rms = Math.sqrt(this._envSq);

    // Desired gain to reach target RMS, only when above the noise floor.
    let desired = 1;
    if (rms > AGC_NOISE_FLOOR) {
      desired = AGC_TARGET_RMS / rms;
      if (desired > AGC_MAX_GAIN) desired = AGC_MAX_GAIN;
      if (desired < 1) desired = 1; // never attenuate (limiter handles peaks)
    }
    // Smooth gain: fast when reducing, slow when increasing.
    const coef = desired < this._gain ? GAIN_ATTACK : GAIN_RELEASE;
    this._gain = coef * this._gain + (1 - coef) * desired;

    let out = sample * this._gain;
    if (out > AGC_LIMIT) out = AGC_LIMIT;
    else if (out < -AGC_LIMIT) out = -AGC_LIMIT;

    let s = out * 0x7fff;
    if (s > 0x7fff) s = 0x7fff;
    else if (s < -0x8000) s = -0x8000;
    this._buf[this._filled++] = s | 0;
    if (this._filled >= FRAME_SAMPLES) {
      const frame = this._buf.slice(0, FRAME_SAMPLES);
      this.port.postMessage(frame, [frame.buffer]);
      this._buf = new Int16Array(FRAME_SAMPLES);
      this._filled = 0;
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    if (!this._needsResample) {
      for (let i = 0; i < channel.length; i += 1) this._emit(this._hp.process(channel[i]));
      return true;
    }

    const ratio = this._ratio;
    for (let i = 0; i < channel.length; i += 1) {
      let x = this._hp.process(channel[i]);
      if (this._needsAntiAlias) x = this._lp2.process(this._lp1.process(x));
      if (!this._primed) {
        this._prev = x;
        this._primed = true;
        this._phase = 0;
        continue;
      }
      while (this._phase < 1) {
        this._emit(this._prev * (1 - this._phase) + x * this._phase);
        this._phase += ratio;
      }
      this._phase -= 1;
      this._prev = x;
    }
    return true;
  }
}

registerProcessor("asr-pcm-processor", AsrPcmProcessor);
