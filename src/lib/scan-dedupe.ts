/**
 * Keeps a continuous scanner from counting the same bottle repeatedly.
 * Time is passed in by the caller so this module never calls `Date.now()`
 * and can be tested deterministically.
 */
export interface ScanDedupe {
  /** Returns true when this scan should be counted. */
  accept(code: string, now: number): boolean;
  reset(): void;
}

const DEFAULT_QUIET_MS = 1200;
/** Drop per-code entries last seen longer than this, to keep the map bounded. */
const PRUNE_OLDER_THAN_MS = 60_000;
const PRUNE_SIZE_THRESHOLD = 50;

export function createScanDedupe(options?: { quietMs?: number }): ScanDedupe {
  const quietMs = options?.quietMs ?? DEFAULT_QUIET_MS;
  const lastSeenAt = new Map<string, number>();

  return {
    accept(code: string, now: number) {
      const key = (code || "").trim();
      if (!key) return false;

      const seenAt = lastSeenAt.get(key);
      // Still inside the quiet window -> duplicate, but refresh so a bottle
      // held in frame keeps suppressing until it disappears for quietMs.
      const isDuplicate = seenAt !== undefined && now - seenAt < quietMs;

      lastSeenAt.set(key, now);

      if (lastSeenAt.size > PRUNE_SIZE_THRESHOLD) {
        for (const [seenCode, at] of lastSeenAt) {
          if (now - at > PRUNE_OLDER_THAN_MS) lastSeenAt.delete(seenCode);
        }
      }

      return !isDuplicate;
    },

    reset() {
      lastSeenAt.clear();
    },
  };
}
