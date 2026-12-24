// State of one row of the central count page. Pure, so the rules are tested without a browser.

import { bangkokToday } from "@/lib/bangkok-date";
import { checkChanges, defaultChanges, totalQty, type CentralReason, type LotQty } from "@/lib/central-count";
import type { CentralEntry } from "@/lib/central-count-store";
import { OTHER, parseCountInput, stepCount } from "@/lib/count-entry";
import type { RefillLot } from "@/lib/refill-allocation";

/** lotId is the lot the user picked; null means the rule picks. */
/** seen is the stock the number was typed against; the number only counts while the stock is still that. */
export type RowDraft = { text: string; reason: CentralReason | null; lotId: number | null; seen?: LotQty[] };
export type RowResult = { status: "empty" | "bad" | "changed" | "need_reason" | "no_lot" | "ready"; diff: number; entry?: CentralEntry };

export const emptyDraft = (): RowDraft => ({ text: "", reason: null, lotId: null });

const snapshot = (lots: RefillLot[]): LotQty[] => lots.map((lot) => ({ inventoryId: lot.inventoryId, qty: lot.qty })).sort((a, b) => a.inventoryId - b.inventoryId);

/** A newly typed number belongs to the stock on screen now; picking a reason or a lot keeps the earlier one. */
export function editDraft(previous: RowDraft, next: RowDraft, lots: RefillLot[]): RowDraft {
  return next.text === previous.text && previous.seen ? { ...next, seen: previous.seen } : { ...next, seen: snapshot(lots) };
}

export function evaluateRow(itemId: string, lots: RefillLot[], draft: RowDraft, today: string): RowResult {
  // "7.5" typed back for a system quantity of 7.5 is a match, not a fraction of a box.
  const counted = draft.text !== "" && draft.text === String(totalQty(lots)) ? totalQty(lots) : parseCountInput(draft.text);
  if (counted === "") return { status: "empty", diff: 0 };
  if (counted === null) return { status: "bad", diff: 0 };
  if (draft.seen && JSON.stringify(draft.seen) !== JSON.stringify(snapshot(lots))) return { status: "changed", diff: 0 };
  const diff = totalQty([{ qty: counted }, { qty: -totalQty(lots) }]);
  if (diff !== 0 && lots.length === 0) return { status: "no_lot", diff };
  if (diff < 0 && !draft.reason) return { status: "need_reason", diff };
  const reason = diff < 0 ? draft.reason : null;
  const changes = defaultChanges(lots, counted, reason, today, draft.lotId);
  if (checkChanges(changes, lots, counted, reason)) return { status: "bad", diff };
  const expectedLots = draft.seen ?? snapshot(lots);
  return { status: "ready", diff, entry: { itemId, countedQty: counted, reason, changes, expectedLots } };
}

/** − and + always land on a whole number of boxes. */
export const stepBoxes = (value: number, delta: 1 | -1) => stepCount(delta > 0 ? Math.floor(value) : Math.ceil(value), delta);

// A count is only good for the day it was made: boxes taken without a record do not show in the stock.
export const draftsKey = (username: string, today: string) => `labstock_central_count:${username.toLowerCase()}:${today}`;

export function parseDrafts(raw: string | null): Record<string, RowDraft> {
  try {
    const saved = JSON.parse(raw || "{}") as Record<string, Partial<RowDraft>>;
    return Object.fromEntries(Object.entries(saved).filter(([, draft]) => typeof draft?.text === "string" && Array.isArray(draft.seen))) as Record<string, RowDraft>;
  } catch {
    return {};
  }
}

/** Small requests one after another, so a large batch never runs into the server's time limit. Stops at the first failure. */
export async function saveInChunks<E, R>(entries: E[], send: (chunk: E[]) => Promise<R[]>, onProgress: (done: number) => void, size = 25): Promise<{ results: R[]; error: unknown }> {
  const results: R[] = [];
  for (let start = 0; start < entries.length; start += size) {
    try {
      results.push(...await send(entries.slice(start, start + size)));
    } catch (error) {
      return { results, error };
    }
    onProgress(results.length);
  }
  return { results, error: null };
}

export function oldestFirst<T extends { itemId: string; name: string }>(items: T[], lastCounted: Record<string, string>): T[] {
  return [...items].sort((a, b) => (lastCounted[a.itemId] || "").localeCompare(lastCounted[b.itemId] || "") || a.name.localeCompare(b.name));
}

export function countedAgo(countedAt: string | undefined, today: string): string {
  if (!countedAt) return "ยังไม่เคยนับคลัง";
  const days = Math.round((Date.parse(today) - Date.parse(bangkokToday(new Date(countedAt)))) / 86_400_000);
  return days <= 0 ? "นับคลังวันนี้" : `ยังไม่ได้นับคลัง ${days} วัน`;
}

type GroupRow = { item: { machineType: string; reagentType: string }; result: { status: RowResult["status"] } };
export type TypeSection<T> = { type: string; rows: T[]; counted: number; total: number };
export type MachineSection<T> = { machine: string; types: TypeSection<T>[]; counted: number; total: number };

/** By name, with the "no machine / no type" group last, so headings stay put after a save. */
function sections<T extends GroupRow>(rows: T[], key: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const name = key(row)?.trim() || OTHER;
    groups.set(name, [...(groups.get(name) ?? []), row]);
  }
  return [...groups]
    .sort(([a], [b]) => Number(a === OTHER) - Number(b === OTHER) || a.localeCompare(b, "th"))
    .map(([name, members]) => ({ name, rows: members, counted: members.filter((row) => row.result.status === "ready").length, total: members.length }));
}

/** Machine, then reagent type; rows keep the order they arrive in. */
export function groupRows<T extends GroupRow>(rows: T[]): MachineSection<T>[] {
  return sections(rows, (row) => row.item.machineType).map(({ name, rows: members, counted, total }) => ({
    machine: name, counted, total,
    types: sections(members, (row) => row.item.reagentType).map(({ name: type, ...section }) => ({ type, ...section })),
  }));
}
