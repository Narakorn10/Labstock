import { pickDispenseLot, type DispenseWarning, type Lot, type LotGroup } from "./dispense-lots";

/** Returns the current date in Asia/Bangkok as YYYY-MM-DD. */
export function todayInBangkok(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export interface DispenseCartRowBase {
  cartId: string;
  itemId: string;
  name: string;
  lotNo: string;
  qty: number;
  unit: string;
  inventoryId?: number;
  maxQty?: number;
  expDate: string;
  receivedOn?: string;
  availableLots?: Lot[];
}

export type ApplyScanResult<R> =
  | { ok: false; reason: "no_stock" | "lot_not_found" | "at_cap"; text: string }
  | { ok: true; cart: R[]; row: R; isNewRow: boolean; warnings: DispenseWarning[] };

/** Picks a lot for a scan and adds one unit to the dispense cart without mutating it. */
export function applyDispenseScan<R extends DispenseCartRowBase>(input: {
  cart: R[];
  match: { itemId: string; name: string; unit: string; lots: Lot[] };
  lotOverride?: string;
  today: string;
  createCartId: (itemId: string) => string;
}): ApplyScanResult<R> {
  const { cart, match, lotOverride, today, createCartId } = input;

  const pick = pickDispenseLot({
    lots: match.lots,
    lotOverride: lotOverride ?? "",
    today,
    qtyInCart: (id) => cart.find((row) => row.inventoryId === id)?.qty ?? 0,
  });

  if (!pick.ok) {
    return { ok: false, reason: pick.reason, text: pick.text };
  }

  const { group, groups, atCap, warnings } = pick;

  if (atCap) {
    return {
      ok: false,
      reason: "at_cap",
      text: `${match.name} ล็อต ${group.lotNo} เบิกครบ ${group.qty} ${match.unit} ตามสต็อกแล้ว`,
    };
  }

  const index = cart.findIndex((row) => row.inventoryId === group.inventoryId);

  if (index !== -1) {
    const existing = cart[index];
    // Cap at the lot total in case the cart is stale.
    const qty = Math.min(existing.qty + 1, group.qty);
    const updated = {
      ...existing,
      qty,
      maxQty: group.qty,
      availableLots: groups,
    } as R;
    const nextCart = cart.map((row, i) => (i === index ? updated : row));
    return { ok: true, cart: nextCart, row: updated, isNewRow: false, warnings };
  }

  // R may carry extra fields the factory cannot know, so cast through unknown.
  const row = {
    cartId: createCartId(match.itemId),
    inventoryId: group.inventoryId,
    itemId: match.itemId,
    name: match.name,
    lotNo: group.lotNo,
    expDate: group.expDate,
    receivedOn: group.receivedOn,
    qty: 1,
    unit: match.unit,
    maxQty: group.qty,
    availableLots: groups,
  } as unknown as R;

  return {
    ok: true,
    cart: [row, ...cart],
    row,
    isNewRow: true,
    warnings,
  };
}

/** Removes one unit from a cart row, dropping the row when it reaches zero. */
export function undoScanUnit<R extends { cartId: string; qty: number }>(cart: R[], cartId: string): R[] {
  const index = cart.findIndex((row) => row.cartId === cartId);
  if (index === -1) return cart;

  const row = cart[index];
  if (row.qty <= 1) {
    return cart.filter((_, i) => i !== index);
  }

  return cart.map((item, i) => (i === index ? { ...item, qty: item.qty - 1 } : item));
}

/** Adds one unit to a scanned row (the "+1" button), never past the lot stock. */
export function addScanUnit<R extends DispenseCartRowBase>(
  cart: R[],
  cartId: string,
): { ok: true; cart: R[]; row: R } | { ok: false; text: string } {
  const index = cart.findIndex((row) => row.cartId === cartId);
  if (index === -1) return { ok: false, text: "ไม่พบรายการนี้ในตะกร้า" };

  const row = cart[index];
  if (row.maxQty !== undefined && row.qty >= row.maxQty) {
    return { ok: false, text: `${row.name} ล็อต ${row.lotNo} เบิกครบ ${row.maxQty} ${row.unit} ตามสต็อกแล้ว` };
  }

  const updated = { ...row, qty: row.qty + 1 } as R;
  return { ok: true, cart: cart.map((item, i) => (i === index ? updated : item)), row: updated };
}

/** Line shown under the camera after a counted scan, so the user sees what was added. */
export function scanSuccessMessage(row: { name: string; lotNo: string; qty: number; unit: string }): string {
  return `✓ ${row.name} ล็อต ${row.lotNo || "-"} — รวม ${row.qty} ${row.unit}`;
}

/** Counts non-empty cart rows and total units. */
export function summarizeCart(cart: { qty: number }[]): { rows: number; units: number } {
  let rows = 0;
  let units = 0;

  for (const row of cart) {
    if (row.qty > 0) {
      rows += 1;
      units += row.qty;
    }
  }

  return { rows, units };
}

/** Label for the done button. */
export function formatDoneLabel(summary: { rows: number; units: number }): string {
  if (summary.rows === 0) return "เสร็จ";
  return `เสร็จ (${summary.rows} รายการ · ${summary.units} หน่วย)`;
}

export type { DispenseWarning, Lot, LotGroup };
