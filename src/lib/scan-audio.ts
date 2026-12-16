//
// Browser-only scan feedback sounds. No dependencies, no side effects on import.

export type ScanSound = "ok" | "warn" | "error";

/** Peak gain for every tone. Kept below 0.2 to stay quiet. */
const MAX_PEAK = 0.15;

/** Small lead so the first automation event is always in the future. */
const START_LEAD = 0.01;

const ATTACK = 0.01;
const RELEASE = 0.04;

let audioContext: AudioContext | null = null;
let silentBufferPrimed = false;

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;

  const scope = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };

  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** Lazily create and cache the single module-level AudioContext. */
function getAudioContext(): AudioContext | null {
  if (audioContext) return audioContext;

  const AudioContextCtor = getAudioContextConstructor();
  if (!AudioContextCtor) return null;

  try {
    audioContext = new AudioContextCtor();
  } catch {
    audioContext = null;
  }

  return audioContext;
}

/**
 * Resume a suspended context.
 * Returns the pending resume promise, or null when no resume was needed/possible.
 */
function resumeContext(context: AudioContext): Promise<void> | null {
  try {
    if (context.state !== "suspended") return null;

    const result = context.resume();
    if (!result || typeof result.then !== "function") return null;

    // Mark as handled so callers that ignore the promise cannot cause noise.
    result.catch(() => {});
    return result;
  } catch {
    return null;
  }
}

/** Play a tiny silent buffer to unlock audio on iOS. */
function playSilentBuffer(context: AudioContext): void {
  try {
    const frameCount = Math.max(1, Math.ceil(context.sampleRate * 0.001));
    const buffer = context.createBuffer(1, frameCount, context.sampleRate);
    const source = context.createBufferSource();

    source.buffer = buffer;
    source.connect(context.destination);
    source.start(0);

    source.onended = () => {
      try {
        source.disconnect();
      } catch {
        // ignore cleanup failures
      }
    };
  } catch {
    // ignore unlock failures
  }
}

/**
 * Call from a user gesture to prepare audio.
 * Safe to call repeatedly.
 */
export function primeScanAudio(): void {
  try {
    const context = getAudioContext();
    if (!context) return;

    if (context.state === "suspended") {
      resumeContext(context);
    }

    if (!silentBufferPrimed) {
      playSilentBuffer(context);
      silentBufferPrimed = true;
    }
  } catch {
    // never throw
  }
}

function scheduleTone(
  context: AudioContext,
  type: OscillatorType,
  frequency: number,
  startsAt: number,
  duration: number
): void {
  const attack = Math.min(ATTACK, duration / 4);
  const release = Math.min(RELEASE, duration / 3);
  const sustainUntil = startsAt + Math.max(attack, duration - release);

  const oscillator = context.createOscillator();
  const gain = context.createGain();

  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, startsAt);

  // Gain envelope: fade in/out to avoid clicks, never above MAX_PEAK.
  gain.gain.setValueAtTime(0, startsAt);
  gain.gain.linearRampToValueAtTime(MAX_PEAK, startsAt + attack);
  gain.gain.setValueAtTime(MAX_PEAK, sustainUntil);
  gain.gain.linearRampToValueAtTime(0, startsAt + duration);

  oscillator.connect(gain);
  gain.connect(context.destination);

  oscillator.start(startsAt);
  oscillator.stop(startsAt + duration + 0.02);

  oscillator.onended = () => {
    try {
      oscillator.disconnect();
      gain.disconnect();
    } catch {
      // ignore cleanup failures
    }
  };
}

function scheduleScanSound(context: AudioContext, kind: ScanSound): void {
  const start = context.currentTime + START_LEAD;

  switch (kind) {
    case "ok":
      // Short, bright single tone.
      scheduleTone(context, "sine", 880, start, 0.15);
      break;

    case "warn":
      // Longer, softer single tone.
      scheduleTone(context, "triangle", 660, start, 0.25);
      break;

    case "error": {
      // Two short harsh beeps: clearly different from "ok".
      const beepDuration = 0.15;
      const gap = 0.08;

      scheduleTone(context, "square", 330, start, beepDuration);
      scheduleTone(
        context,
        "square",
        330,
        start + beepDuration + gap,
        beepDuration
      );
      break;
    }
  }
}

/** Play a scan feedback sound. Never throws. */
export function playScanSound(kind: ScanSound): void {
  try {
    const context = getAudioContext();
    if (!context) return;

    const play = () => {
      try {
        scheduleScanSound(context, kind);
      } catch {
        // never throw from a sound attempt
      }
    };

    // Resume first when suspended; schedule once the context is running.
    const pendingResume = resumeContext(context);
    if (pendingResume) {
      pendingResume.then(play, play);
      return;
    }

    play();
  } catch {
    // never throw
  }
}
