// Which lots a count refill takes from the central store. FEFO is the default; the user may pick the lot that was
// really taken. Pure functions shared by the count page and the count work order page.

export type RefillLot = { inventoryId: number; lotNo: string; expDate: string | null; receivedOn: string | null; qty: number };
export type LotRow = { inventoryId: number; qty: number };
export type RowsProblem = "TOTAL_MISMATCH" | "LOT_GONE" | "OVER_LOT" | "DUPLICATE_LOT" | "EXPIRED_LOT" | "BAD_QTY";
/** What the user picked, and the amount it was picked for: a new amount starts over from FEFO. */
export type LotChoice = { needed: number; rows: LotRow[] };

const NO_DATE = "9999-12-31";

/** today is a Thai calendar day (YYYY-MM-DD). A lot is still usable on its expiry day; no date means not expired. */
export function isExpired(lot: RefillLot, today: string): boolean {
  return Boolean(lot.expDate) && lot.expDate! < today;
}

export function sortFefo(lots: RefillLot[]): RefillLot[] {
  return [...lots].sort((a, b) =>
    (a.expDate || NO_DATE).localeCompare(b.expDate || NO_DATE)
    || (a.receivedOn || NO_DATE).localeCompare(b.receivedOn || NO_DATE)
    || a.inventoryId - b.inventoryId);
}

const sum = (lots: RefillLot[]) => lots.reduce((total, lot) => total + Number(lot.qty), 0);

export const usableQty = (lots: RefillLot[], today: string) => sum(lots.filter((lot) => !isExpired(lot, today)));
export const expiredQty = (lots: RefillLot[], today: string) => sum(lots.filter((lot) => isExpired(lot, today)));

/** FEFO rows for the needed amount. When the stock is short the rows cover what there is. */
export function defaultRows(lots: RefillLot[], needed: number, today: string): LotRow[] {
  const rows: LotRow[] = [];
  let remaining = needed;
  for (const lot of sortFefo(lots)) {
    if (remaining <= 0) break;
    if (isExpired(lot, today)) continue;
    const qty = Math.min(remaining, Number(lot.qty));
    if (qty <= 0) continue;
    rows.push({ inventoryId: lot.inventoryId, qty });
    remaining -= qty;
  }
  return rows;
}

/** How much can be dispensed now: all that is needed, or the whole boxes there are. */
export const takeable = (lots: RefillLot[], needed: number, today: string) => Math.min(needed, Math.floor(usableQty(lots, today)));

/** Rows that start with the lot the user really took; FEFO covers the rest. */
export function rowsStartingWith(first: number, lots: RefillLot[], needed: number, today: string): LotRow[] {
  const lot = lots.find((entry) => entry.inventoryId === first);
  if (!lot || isExpired(lot, today) || needed <= 0) return defaultRows(lots, needed, today);
  const qty = Math.min(needed, Number(lot.qty));
  return [{ inventoryId: first, qty }, ...defaultRows(lots.filter((entry) => entry !== lot), needed - qty, today)];
}

export function checkRows(rows: LotRow[], lots: RefillLot[], needed: number, today: string): RowsProblem | null {
  if (rows.some((row) => !Number.isInteger(row.qty) || row.qty < 1)) return "BAD_QTY";
  if (new Set(rows.map((row) => row.inventoryId)).size !== rows.length) return "DUPLICATE_LOT";
  const byId = new Map(lots.map((lot) => [lot.inventoryId, lot]));
  if (rows.some((row) => !byId.has(row.inventoryId))) return "LOT_GONE";
  if (rows.some((row) => isExpired(byId.get(row.inventoryId)!, today))) return "EXPIRED_LOT";
  if (rows.some((row) => row.qty > Number(byId.get(row.inventoryId)!.qty))) return "OVER_LOT";
  if (rows.reduce((total, row) => total + row.qty, 0) !== needed) return "TOTAL_MISMATCH";
  return null;
}

/** The user's rows while they still answer the same amount, else FEFO. A lot that is gone stays, so checkRows reports it. */
export function rowsFor(choice: LotChoice | undefined, lots: RefillLot[], needed: number, today: string): LotRow[] {
  return choice && choice.needed === needed ? choice.rows : defaultRows(lots, needed, today);
}
