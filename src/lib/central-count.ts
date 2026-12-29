// Which lots a central store count changes. Pure functions shared by the count page and the save route.
// The user counts boxes per reagent and cannot read lots, so the lots are picked by rule and can be changed.

import { isExpired, sortFefo, type RefillLot } from "@/lib/refill-allocation";

export const CENTRAL_REASONS = {
  UNRECORDED_USE: "หยิบไปไม่ได้บันทึก",
  EXPIRED_DAMAGED: "หมดอายุ/เสีย",
  COUNT_ERROR: "รับหรือนับผิด",
} as const;

export type CentralReason = keyof typeof CENTRAL_REASONS;
export type LotChange = { inventoryId: number; delta: number };
export type LotQty = { inventoryId: number; qty: number };
/** A lot found on the shelf that the system does not have yet. */
export type NewLot = { lotNo: string; expDate: string; qty: number };
export type ChangesProblem = "NO_REASON" | "NO_LOT" | "BAD_QTY" | "OVER_LOT" | "DUPLICATE_LOT" | "LOT_GONE" | "TOTAL_MISMATCH" | "BAD_LOT";

// Stored quantities are NUMERIC and may have decimals; keep float noise out of the differences.
const round = (value: number) => Math.round(value * 1e6) / 1e6;
export const totalQty = (lots: Array<{ qty: number }>) => round(lots.reduce((total, lot) => total + Number(lot.qty), 0));

/** preferred: the lot the user picked. It gets the surplus, or is taken from first. */
export function defaultChanges(lots: RefillLot[], counted: number, reason: CentralReason | null, today: string, preferred: number | null = null): LotChange[] {
  const diff = round(counted - totalQty(lots));
  if (diff === 0 || lots.length === 0) return [];
  if (diff > 0) {
    const latest = [...lots].sort((a, b) => (b.receivedOn || "").localeCompare(a.receivedOn || "") || b.inventoryId - a.inventoryId)[0];
    return [{ inventoryId: lots.some((lot) => lot.inventoryId === preferred) ? preferred! : latest.inventoryId, delta: diff }];
  }
  const fefo = sortFefo(lots);
  // A box taken for work was most likely usable; expired or damaged and wrong counts point at the oldest first.
  const ruled = reason === "UNRECORDED_USE" ? [...fefo].sort((a, b) => Number(isExpired(a, today)) - Number(isExpired(b, today))) : fefo;
  const order = [...ruled].sort((a, b) => Number(b.inventoryId === preferred) - Number(a.inventoryId === preferred));
  const changes: LotChange[] = [];
  let remaining = -diff;
  for (const lot of order) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Number(lot.qty));
    if (take <= 0) continue;
    changes.push({ inventoryId: lot.inventoryId, delta: -take });
    remaining = round(remaining - take);
  }
  return changes;
}

// The year range catches a Buddhist-era year typed into the date.
const isRealDate = (value: string) => /^20\d\d-\d\d-\d\d$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

export function badNewLots(newLots: NewLot[]) {
  if (newLots.length > 20) return true;
  const names = new Set<string>();
  for (const lot of newLots) {
    if (typeof lot?.lotNo !== "string" || typeof lot.expDate !== "string") return true;
    const name = lot.lotNo.trim().toLowerCase();
    if (!name || name.length > 100 || names.has(name)) return true;
    if (!isRealDate(lot.expDate) || !Number.isInteger(lot.qty) || lot.qty <= 0 || lot.qty > 9999) return true;
    names.add(name);
  }
  return false;
}

export function checkChanges(changes: LotChange[], lots: RefillLot[], counted: number, reason: CentralReason | null, newLots: NewLot[] = []): ChangesProblem | null {
  const diff = round(counted - totalQty(lots));
  // Boxes are counted whole; a system quantity with decimals can still be confirmed as it is.
  if (counted < 0 || !(Number.isInteger(counted) || diff === 0)) return "BAD_QTY";
  if (diff === 0) return changes.length || newLots.length ? "TOTAL_MISMATCH" : null;
  if (diff < 0 && newLots.length) return "BAD_QTY";
  if (badNewLots(newLots)) return "BAD_LOT";
  if (lots.length === 0 && !newLots.length) return "NO_LOT";
  if (diff < 0 && !(reason && Object.hasOwn(CENTRAL_REASONS, reason))) return "NO_REASON";
  if (changes.some((change) => !Number.isFinite(change.delta) || change.delta === 0 || Math.sign(change.delta) !== Math.sign(diff))) return "BAD_QTY";
  if (new Set(changes.map((change) => change.inventoryId)).size !== changes.length) return "DUPLICATE_LOT";
  const byId = new Map(lots.map((lot) => [lot.inventoryId, lot]));
  if (changes.some((change) => !byId.has(change.inventoryId))) return "LOT_GONE";
  if (changes.some((change) => -change.delta > Number(byId.get(change.inventoryId)!.qty))) return "OVER_LOT";
  const added = newLots.reduce((total, lot) => total + lot.qty, 0);
  return round(changes.reduce((total, change) => total + change.delta, added)) === diff ? null : "TOTAL_MISMATCH";
}
