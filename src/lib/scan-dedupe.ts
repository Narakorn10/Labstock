/**
 * Keeps a continuous scanner from counting the same bottle repeatedly.
 * Time is passed in by the caller so this module never calls `Date.now()`
 * and can be tested deterministically.
 *
 * Bottles of one lot share one barcode, so a second bottle scanned straight
 * after the first looks exactly like the first bottle held in frame. Instead of
 * dropping it silently, `check` reports a one-off "duplicate-hint" so the UI can
 * tell the user the code was read but not counted.
 */
export type ScanCheck = "accept" | "duplicate" | "duplicate-hint" | "empty";

export interface ScanDedupe {
  /** Classifies a decoded code. */
  check(code: string, now: number): ScanCheck;
  /** Returns true when this scan should be counted. */
  accept(code: string, now: number): boolean;
  reset(): void;
}

const DEFAULT_QUIET_MS = 1200;
/** A duplicate read this long after the accepted scan gets one hint. */
const DEFAULT_HINT_AFTER_MS = 800;
/** Drop per-code entries last seen longer than this, to keep the map bounded. */
const PRUNE_OLDER_THAN_MS = 60_000;
const PRUNE_SIZE_THRESHOLD = 50;

interface Seen {
  lastSeenAt: number;
  acceptedAt: number;
  hinted: boolean;
}

export function createScanDedupe(options?: { quietMs?: number; hintAfterMs?: number }): ScanDedupe {
  const quietMs = options?.quietMs ?? DEFAULT_QUIET_MS;
  const hintAfterMs = options?.hintAfterMs ?? DEFAULT_HINT_AFTER_MS;
  const seen = new Map<string, Seen>();

  const check = (code: string, now: number): ScanCheck => {
    const key = (code || "").trim();
    if (!key) return "empty";

    const entry = seen.get(key);
    let result: ScanCheck;

    // Still inside the quiet window -> duplicate, but refresh so a bottle
    // held in frame keeps suppressing until it disappears for quietMs.
    if (entry && now - entry.lastSeenAt < quietMs) {
      entry.lastSeenAt = now;
      if (!entry.hinted && now - entry.acceptedAt >= hintAfterMs) {
        entry.hinted = true;
        result = "duplicate-hint";
      } else {
        result = "duplicate";
      }
    } else {
      seen.set(key, { lastSeenAt: now, acceptedAt: now, hinted: false });
      result = "accept";
    }

    if (seen.size > PRUNE_SIZE_THRESHOLD) {
      for (const [seenCode, value] of seen) {
        if (now - value.lastSeenAt > PRUNE_OLDER_THAN_MS) seen.delete(seenCode);
      }
    }

    return result;
  };

  return {
    check,
    accept(code: string, now: number) {
      return check(code, now) === "accept";
    },
    reset() {
      seen.clear();
    },
  };
}
