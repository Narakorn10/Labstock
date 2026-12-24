// State of one row of the central count page. Pure, so the rules are tested without a browser.

import { bangkokToday } from "@/lib/bangkok-date";
import { checkChanges, defaultChanges, totalQty, type CentralReason, type LotQty } from "@/lib/central-count";
import type { CentralEntry } from "@/lib/central-count-store";
import { parseCountInput } from "@/lib/count-entry";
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
  const counted = parseCountInput(draft.text);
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

export function oldestFirst<T extends { itemId: string; name: string }>(items: T[], lastCounted: Record<string, string>): T[] {
  return [...items].sort((a, b) => (lastCounted[a.itemId] || "").localeCompare(lastCounted[b.itemId] || "") || a.name.localeCompare(b.name));
}

export function countedAgo(countedAt: string | undefined, today: string): string {
  if (!countedAt) return "ยังไม่เคยนับคลัง";
  const days = Math.round((Date.parse(today) - Date.parse(bangkokToday(new Date(countedAt)))) / 86_400_000);
  return days <= 0 ? "นับคลังวันนี้" : `ยังไม่ได้นับคลัง ${days} วัน`;
}
