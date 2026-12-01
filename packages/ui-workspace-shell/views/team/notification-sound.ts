/** Soft two-tone chime for new collaboration messages. No asset file required. */
let context: AudioContext | null = null;
let unlocked = false;

function audioContext() {
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!Ctor) return null;
  context ??= new Ctor();
  return context;
}

/** Browsers mute AudioContext until a user gesture; unlock once after first interaction. */
export function unlockNotificationSound() {
  if (unlocked) return;
  unlocked = true;
  const ctx = audioContext();
  if (!ctx) return;
  if (ctx.state === "suspended") void ctx.resume().catch(() => {});
}

function tone(
  ctx: AudioContext,
  frequency: number,
  start: number,
  duration: number,
  peak: number,
) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

export function playMessageSound() {
  try {
    unlockNotificationSound();
    const ctx = audioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    tone(ctx, 880, now, 0.14, 0.07);
    tone(ctx, 1175, now + 0.11, 0.2, 0.055);
  } catch {
    // Autoplay / unsupported environments should stay silent.
  }
}
