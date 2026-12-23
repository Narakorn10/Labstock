/** Monday of the week containing `now`, in Thai time (UTC+7, no DST), as "YYYY-MM-DD". */
export function countWeekStart(now: Date): string {
  const THAI_OFFSET_MS = 7 * 60 * 60 * 1000;
  // Shift the instant so UTC getters read Thai wall-clock time.
  const shifted = new Date(now.getTime() + THAI_OFFSET_MS);
  const daysSinceMonday = (shifted.getUTCDay() + 6) % 7; // Sunday -> 6
  const monday = new Date(
    Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate() - daysSinceMonday),
  );
  const year = String(monday.getUTCFullYear()).padStart(4, "0");
  const month = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const day = String(monday.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** localStorage key for unsaved stock-count entries: one per user per week. */
export function countStorageKey(username: string, now: Date): string {
  const normalized = username.trim().toLowerCase();
  if (normalized === "") throw new Error("username required");
  return `labstock_counts:${encodeURIComponent(normalized)}:${countWeekStart(now)}`;
}

export type LotSnapshot = { itemId: string; inventoryId: number; qty: number };

const QTY_TOLERANCE = 1e-9;

type ItemLots = { itemId: string; qtyByInventoryId: Map<number, number> };

// Group snapshots by case-insensitive item id, keeping the first seen casing.
function groupByItem(snapshots: LotSnapshot[]): Map<string, ItemLots> {
  const groups = new Map<string, ItemLots>();
  for (const snapshot of snapshots) {
    const key = snapshot.itemId.toLowerCase();
    let group = groups.get(key);
    if (group === undefined) {
      group = { itemId: snapshot.itemId, qtyByInventoryId: new Map() };
      groups.set(key, group);
    }
    group.qtyByInventoryId.set(snapshot.inventoryId, snapshot.qty);
  }
  return groups;
}

function lotsDiffer(a: Map<number, number>, b: Map<number, number>): boolean {
  if (a.size !== b.size) return true;
  for (const [inventoryId, qty] of a) {
    const otherQty = b.get(inventoryId);
    if (otherQty === undefined) return true;
    if (Math.abs(qty - otherQty) > QTY_TOLERANCE) return true;
  }
  return false;
}

/**
 * Item ids (as they appear in `before`/`after`, compared case-insensitively, returned in the casing of the first
 * occurrence, sorted ascending, no duplicates) whose set of lots differs between the two snapshots.
 * Two items differ if any inventoryId was added, removed, or has a different qty (compare numbers with a tolerance
 * of 1e-9). Order of entries in the arrays does not matter. An item present in only one snapshot counts as changed.
 */
export function changedLotItems(before: LotSnapshot[], after: LotSnapshot[]): string[] {
  const beforeItems = groupByItem(before);
  const afterItems = groupByItem(after);
  const keys = new Set([...beforeItems.keys(), ...afterItems.keys()]);
  const changed: string[] = [];
  for (const key of keys) {
    const beforeItem = beforeItems.get(key);
    const afterItem = afterItems.get(key);
    // First occurrence wins: `before` is scanned before `after`.
    const itemId = (beforeItem ?? afterItem)!.itemId;
    if (beforeItem === undefined || afterItem === undefined) {
      changed.push(itemId);
    } else if (lotsDiffer(beforeItem.qtyByInventoryId, afterItem.qtyByInventoryId)) {
      changed.push(itemId);
    }
  }
  return changed.sort();
}

/** One unsaved count: the amount and the Thai day it was counted. A refilled item keeps only the mark (qty null). */
export type CountDraft = { qty: number | null; countedOn: string; refilled?: boolean };

/** Saved drafts from localStorage. Entries without a day or with a bad amount are dropped, never guessed. */
export function parseDrafts(raw: string | null): Record<string, CountDraft> {
  let data: unknown;
  try {
    data = JSON.parse(raw || "{}");
  } catch {
    return {};
  }
  if (!data || typeof data !== "object") return {};
  const drafts: Record<string, CountDraft> = {};
  for (const [itemId, value] of Object.entries(data)) {
    const entry = value as Partial<CountDraft> | null;
    if (!entry || typeof entry !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(String(entry.countedOn))) continue;
    const refilled = entry.refilled === true;
    const validQty = Number.isInteger(entry.qty) && Number(entry.qty) >= 0;
    if (!validQty && !(refilled && entry.qty === null)) continue;
    drafts[itemId] = { qty: entry.qty as number | null, countedOn: entry.countedOn!, ...(refilled ? { refilled } : {}) };
  }
  return drafts;
}

export function splitByDay<T extends { countedOn: string }>(entries: T[], today: string): { today: T[]; earlier: T[] } {
  return { today: entries.filter((entry) => entry.countedOn === today), earlier: entries.filter((entry) => entry.countedOn !== today) };
}
