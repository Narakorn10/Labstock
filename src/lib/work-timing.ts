/**
 * How long a dispense took, measured by the screen and sent along with the dispense request that already exists.
 * It is stored in app_events.details.timing only. Nothing here may ever stop or change a dispense: every
 * browser helper swallows its own errors, and the server drops a value it does not recognise.
 *
 * Durations are sent, not clock times, so a phone whose clock is off still gives a right answer.
 */
export interface WorkTiming {
  /** One piece of work. Several requests can share it (a weekly count confirms each job type on its own). */
  runId: string;
  /** Since the screen was opened; null for a second dispense made without opening the screen again */
  sinceOpenMs: number | null;
  /** Since the first item was scanned or typed; null when nothing was entered in this run */
  sinceFirstItemMs: number | null;
  /** Longest pause after the first item, to spot a screen that was left alone */
  longestGapMs: number;
}

export interface WorkRun {
  runId: string;
  openedAt: number | null;
  firstAt: number | null;
  lastAt: number | null;
  longestGapMs: number;
  /** Something was dispensed: the next count entry starts a new run */
  done?: boolean;
}

export const MAX_TIMING_MS = 24 * 60 * 60 * 1000;
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function newRun(openedAt: number | null, runId: string = globalThis.crypto.randomUUID()): WorkRun {
  return { runId, openedAt, firstAt: null, lastAt: null, longestGapMs: 0 };
}

const gapAt = (run: WorkRun, now: number) => Math.max(run.longestGapMs, run.lastAt === null ? 0 : now - run.lastAt);

/** An item was scanned, typed or changed. */
export function touchRun(run: WorkRun, now: number): WorkRun {
  return { ...run, firstAt: run.firstAt ?? now, lastAt: now, longestGapMs: gapAt(run, now) };
}

export function runTiming(run: WorkRun, now: number): WorkTiming {
  const since = (start: number | null) => (start === null ? null : now - start);
  return { runId: run.runId, sinceOpenMs: since(run.openedAt), sinceFirstItemMs: since(run.firstAt), longestGapMs: gapAt(run, now) };
}

const isDuration = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_TIMING_MS;

/** Server side: the known fields with sane values, or undefined. Never throws. */
export function parseTiming(raw: unknown): WorkTiming | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const { runId, sinceOpenMs, sinceFirstItemMs, longestGapMs } = raw as Record<string, unknown>;
  if (typeof runId !== "string" || !RUN_ID.test(runId)) return undefined;
  if (sinceOpenMs !== null && !isDuration(sinceOpenMs)) return undefined;
  if (sinceFirstItemMs !== null && !isDuration(sinceFirstItemMs)) return undefined;
  if (sinceOpenMs === null && sinceFirstItemMs === null) return undefined;
  if (!isDuration(longestGapMs)) return undefined;
  return { runId, sinceOpenMs, sinceFirstItemMs, longestGapMs };
}

const quietly = <T>(work: () => T): T | undefined => {
  try {
    return work();
  } catch {
    return undefined;
  }
};

/** Timer of a cart screen. It lives as long as the page. */
export function createCartTimer(clock: () => number = Date.now) {
  let run: WorkRun | null = null;
  return {
    opened: () => quietly(() => { run ??= newRun(clock()); }),
    /** Emptying the cart gives up the work so far: the next item starts the clock again. */
    cartChanged: (size: number) => quietly(() => {
      const current = run ?? newRun(null);
      run = size > 0 ? touchRun(current, clock()) : { ...newRun(null), openedAt: current.openedAt };
    }),
    timing: () => quietly(() => (run ? runTiming(run, clock()) : undefined)),
    /** After a successful dispense: the next one on the same open page has no opening time. */
    finished: () => quietly(() => { run = newRun(null); }),
  };
}

/**
 * The run of the count pages, per user and Thai day on this device. It survives a reload, like the counts typed on
 * the page. After a refill it ends at the next entry, not at once: the rest of the same count can still be confirmed.
 */
const countRunKey = (username: string, day: string) => `labstock_count_run:${encodeURIComponent(username.trim().toLowerCase())}:${day}`;

const isTime = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));

function readCountRun(key: string): WorkRun | null {
  const run = quietly(() => JSON.parse(localStorage.getItem(key) || "null") as WorkRun | null);
  if (!run || typeof run !== "object" || typeof run.runId !== "string") return null;
  return isTime(run.openedAt) && isTime(run.firstAt) && isTime(run.lastAt) && typeof run.longestGapMs === "number" ? run : null;
}

export function countRunOpened(username: string, day: string, now: number = Date.now()): void {
  quietly(() => {
    const key = countRunKey(username, day);
    if (!readCountRun(key)) localStorage.setItem(key, JSON.stringify(newRun(now)));
  });
}

export function countRunTouched(username: string, day: string, now: number = Date.now()): void {
  quietly(() => {
    const key = countRunKey(username, day);
    const run = readCountRun(key);
    localStorage.setItem(key, JSON.stringify(touchRun(run && !run.done ? run : newRun(null), now)));
  });
}

export function countRunFinished(username: string, day: string): void {
  quietly(() => {
    const key = countRunKey(username, day);
    const run = readCountRun(key);
    if (run) localStorage.setItem(key, JSON.stringify({ ...run, done: true }));
  });
}

/** All counts were cleared: the next entry starts the clock again, the opening time stays. */
export function countRunCleared(username: string, day: string): void {
  quietly(() => {
    const key = countRunKey(username, day);
    const run = readCountRun(key);
    if (run) localStorage.setItem(key, JSON.stringify(newRun(run.done ? null : run.openedAt)));
  });
}

export function countRunTiming(username: string, day: string, now: number = Date.now()): WorkTiming | undefined {
  return quietly(() => {
    const run = readCountRun(countRunKey(username, day));
    return run ? runTiming(run, now) : undefined;
  });
}
