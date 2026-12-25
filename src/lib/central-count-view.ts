// State of one row of the central count page. Pure, so the rules are tested without a browser.

import { bangkokToday } from "@/lib/bangkok-date";
import { checkChanges, defaultChanges, totalQty, type CentralReason, type LotQty, type NewLot } from "@/lib/central-count";
import type { CentralEntry } from "@/lib/central-count-store";
import { OTHER, parseCountInput, stepCount } from "@/lib/count-entry";
import type { RefillLot } from "@/lib/refill-allocation";

/** lotId is the lot the user picked; null means the rule picks. */
/** seen is the stock the number was typed against; the number only counts while the stock is still that. */
/** cuts: boxes taken from (shortage) or added to (surplus) each lot, keyed by inventoryId, once the user has typed them; absent means the rule decides. */
/** newLots: lots found on the shelf that the system does not have; used on a surplus only. */
export type RowDraft = { text: string; reason: CentralReason | null; lotId: number | null; cuts?: Record<string, string>; newLots?: NewLotDraft[]; seen?: LotQty[] };
export type NewLotDraft = { lotNo: string; expDate: string; qty: string };
/** lot_info: a new lot is incomplete or repeated. split: an amount typed lot by lot that does not add up yet; remaining > 0 still to take, < 0 taken too much, over = a lot has fewer boxes than typed. */
export type RowResult = { status: "empty" | "bad" | "changed" | "need_reason" | "no_lot" | "split" | "lot_info" | "ready"; diff: number; entry?: CentralEntry; remaining?: number; over?: number[] };

export const emptyDraft = (): RowDraft => ({ text: "", reason: null, lotId: null });

const snapshot = (lots: RefillLot[]): LotQty[] => lots.map((lot) => ({ inventoryId: lot.inventoryId, qty: lot.qty })).sort((a, b) => a.inventoryId - b.inventoryId);

/** A newly typed number belongs to the stock on screen now; picking a reason or a lot keeps the earlier one. */
export function editDraft(previous: RowDraft, next: RowDraft, lots: RefillLot[]): RowDraft {
  if (next.text === previous.text && previous.seen) return { ...next, seen: previous.seen };
  // A different number is a different shortage: the per-lot amounts typed for the old one no longer apply.
  const rest = { ...next };
  delete rest.cuts;
  return { ...rest, seen: snapshot(lots) };
}

/** What each lot would lose on a shortage, as the text boxes show it: the user's own numbers, else the rule's. */
export function shownCuts(lots: RefillLot[], counted: number, draft: RowDraft, today: string): Record<string, string> {
  if (draft.cuts) return Object.fromEntries(lots.map((lot) => [String(lot.inventoryId), draft.cuts![String(lot.inventoryId)] ?? ""]));
  // With a new lot being added, the rule no longer knows how much belongs to the old ones.
  const ruled = counted > totalQty(lots) && draft.newLots?.length ? [] : defaultChanges(lots, counted, draft.reason, today, draft.lotId);
  const byLot = new Map(ruled.map((change) => [change.inventoryId, Math.abs(change.delta)]));
  return Object.fromEntries(lots.map((lot) => [String(lot.inventoryId), byLot.has(lot.inventoryId) ? String(byLot.get(lot.inventoryId)) : ""]));
}

export function evaluateRow(itemId: string, lots: RefillLot[], draft: RowDraft, today: string): RowResult {
  // "7.5" typed back for a system quantity of 7.5 is a match, not a fraction of a box.
  const counted = draft.text !== "" && draft.text === String(totalQty(lots)) ? totalQty(lots) : parseCountInput(draft.text);
  if (counted === "") return { status: "empty", diff: 0 };
  if (counted === null) return { status: "bad", diff: 0 };
  if (draft.seen && JSON.stringify(draft.seen) !== JSON.stringify(snapshot(lots))) return { status: "changed", diff: 0 };
  const diff = totalQty([{ qty: counted }, { qty: -totalQty(lots) }]);
  const added = diff > 0 ? draft.newLots ?? [] : [];
  if (diff !== 0 && lots.length === 0 && !added.length) return { status: "no_lot", diff };
  if (diff < 0 && !draft.reason) return { status: "need_reason", diff };
  const reason = diff < 0 ? draft.reason : null;
  let changes = defaultChanges(lots, counted, reason, today, draft.lotId);
  let newLots: NewLot[] = [];
  if (diff !== 0 && (draft.cuts || added.length)) {
    const sign = Math.sign(diff);
    const typed = lots.map((lot) => ({ lot, cut: parseCountInput(draft.cuts?.[String(lot.inventoryId)] ?? "") }));
    if (typed.some(({ cut }) => cut === null)) return { status: "bad", diff };
    const cuts = typed.map(({ lot, cut }) => ({ lot, cut: cut === "" ? 0 : cut as number }));
    newLots = added.map((lot) => ({ lotNo: lot.lotNo.trim(), expDate: lot.expDate, qty: Number(parseCountInput(lot.qty)) }));
    // Today's lot of the same name is the same row in the database: it belongs in the list above, not in a new one.
    const listed = new Set(lots.filter((lot) => lot.receivedOn === today).map((lot) => String(lot.lotNo).toLowerCase()));
    const remaining = totalQty([{ qty: Math.abs(diff) }, { qty: -cuts.reduce((sum, { cut }) => sum + cut, 0) }, { qty: -newLots.reduce((sum, lot) => sum + lot.qty, 0) }]);
    const over = sign < 0 ? cuts.filter(({ lot, cut }) => cut > lot.qty).map(({ lot }) => lot.inventoryId) : [];
    const problem = checkChanges([], [], newLots.reduce((sum, lot) => sum + lot.qty, 0), null, newLots);
    if (newLots.length && (problem === "BAD_LOT" || newLots.some((lot) => listed.has(lot.lotNo.toLowerCase())))) return { status: "lot_info", diff };
    if (remaining !== 0 || over.length) return { status: "split", diff, remaining, over };
    changes = cuts.filter(({ cut }) => cut > 0).map(({ lot, cut }) => ({ inventoryId: lot.inventoryId, delta: sign * cut }));
  }
  if (checkChanges(changes, lots, counted, reason, newLots)) return { status: "bad", diff };
  const expectedLots = draft.seen ?? snapshot(lots);
  return { status: "ready", diff, entry: { itemId, countedQty: counted, reason, changes, ...(newLots.length ? { newLots } : {}), expectedLots } };
}

/** One line per lot a ready row will change, so what is confirmed is what is saved. */
export function lotSummary(lots: RefillLot[], entry: CentralEntry, withExpiry = false): string[] {
  const names = new Map(lots.map((lot) => [lot.inventoryId, lot.lotNo]));
  return [
    ...entry.changes.map((change) => `Lot ${names.get(change.inventoryId)} (${Math.abs(change.delta)})`),
    ...(entry.newLots ?? []).map((lot) => `Lot ใหม่ ${lot.lotNo}${withExpiry ? ` · หมดอายุ ${lot.expDate}` : ""} (${lot.qty})`),
  ];
}

/** − and + always land on a whole number of boxes. */
export const stepBoxes = (value: number, delta: 1 | -1) => stepCount(delta > 0 ? Math.floor(value) : Math.ceil(value), delta);

// A count is only good for the day it was made: boxes taken without a record do not show in the stock.
export const draftsKey = (username: string, today: string) => `labstock_central_count:${username.toLowerCase()}:${today}`;

export function parseDrafts(raw: string | null): Record<string, RowDraft> {
  try {
    const saved = JSON.parse(raw || "{}") as Record<string, Partial<RowDraft>>;
    return Object.fromEntries(Object.entries(saved).filter(([, draft]) => typeof draft?.text === "string" && Array.isArray(draft.seen) && (draft.newLots === undefined || (Array.isArray(draft.newLots) && draft.newLots.every((lot) => [lot?.lotNo, lot?.expDate, lot?.qty].every((value) => typeof value === "string")))))) as Record<string, RowDraft>;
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
