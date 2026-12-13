
export interface Lot {
  inventoryId: number;
  lotNo: string;
  expDate: string;
  receivedOn: string;
  qty: number;
}

export interface LotGroup {
  inventoryId: number;
  lotNo: string;
  expDate: string;
  receivedOn: string;
  qty: number;
  rounds: number[];
}

const normalizeLotNo = (lotNo: string): string => (lotNo ?? "").trim().toLowerCase();

/** Compares YYYY-MM-DD strings; empty dates sort last. */
const compareDates = (a: string, b: string): number => {
  const av = (a ?? "").trim();
  const bv = (b ?? "").trim();
  if (!av && !bv) return 0;
  if (!av) return 1;
  if (!bv) return -1;
  return av < bv ? -1 : av > bv ? 1 : 0;
};

const minDate = (values: string[]): string => {
  let min = "";
  for (const value of values) {
    const v = (value ?? "").trim();
    if (!v) continue;
    if (!min || v < min) min = v;
  }
  return min;
};

const isValidQty = (qty: number): boolean =>
  typeof qty === "number" && Number.isFinite(qty) && qty > 0;

/** Groups receiving rounds by lot number (trimmed, case-insensitive). */
export function groupLotsByLotNo(lots: Lot[]): LotGroup[] {
  const byLotNo = new Map<string, { lotNo: string; rows: Lot[] }>();

  for (const row of lots) {
    if (!isValidQty(row.qty)) continue;
    const key = normalizeLotNo(row.lotNo);
    const existing = byLotNo.get(key);
    if (existing) {
      existing.rows.push(row);
    } else {
      byLotNo.set(key, { lotNo: (row.lotNo ?? "").trim(), rows: [row] });
    }
  }

  const groups: LotGroup[] = [];

  for (const { lotNo, rows } of byLotNo.values()) {
    const sorted = [...rows].sort(
      (a, b) =>
        compareDates(a.expDate, b.expDate) ||
        compareDates(a.receivedOn, b.receivedOn) ||
        a.inventoryId - b.inventoryId,
    );

    groups.push({
      inventoryId: sorted[0].inventoryId,
      lotNo,
      expDate: minDate(sorted.map((row) => row.expDate)),
      receivedOn: minDate(sorted.map((row) => row.receivedOn)),
      qty: sorted.reduce((sum, row) => sum + row.qty, 0),
      rounds: sorted.map((row) => row.inventoryId),
    });
  }

  groups.sort(
    (a, b) =>
      compareDates(a.expDate, b.expDate) ||
      compareDates(a.receivedOn, b.receivedOn) ||
      a.inventoryId - b.inventoryId,
  );

  return groups;
}

export type DispenseWarningCode = "expired" | "not_fefo" | "lot_guessed";

export interface DispenseWarning {
  code: DispenseWarningCode;
  text: string;
}

export type PickResult =
  | { ok: false; reason: "no_stock" | "lot_not_found"; text: string }
  | {
      ok: true;
      group: LotGroup;
      groups: LotGroup[];
      atCap: boolean;
      warnings: DispenseWarning[];
    };

export function pickDispenseLot(input: {
  lots: Lot[];
  lotOverride?: string;
  qtyInCart: (inventoryId: number) => number;
  today: string;
}): PickResult {
  const groups = groupLotsByLotNo(input.lots);
  if (groups.length === 0) {
    return { ok: false, reason: "no_stock", text: "ไม่พบสต็อกที่พร้อมใช้งาน" };
  }

  const { qtyInCart, today } = input;
  const override = (input.lotOverride ?? "").trim();
  const warnings: DispenseWarning[] = [];

  let selectedIndex = -1;

  if (override) {
    const key = override.toLowerCase();
    selectedIndex = groups.findIndex(
      (group) => normalizeLotNo(group.lotNo) === key,
    );
    if (selectedIndex === -1) {
      return {
        ok: false,
        reason: "lot_not_found",
        text: `ไม่พบล็อต ${override} ในสต็อก`,
      };
    }
  } else {
    selectedIndex = groups.findIndex(
      (group) => qtyInCart(group.inventoryId) < group.qty,
    );
    if (selectedIndex === -1) selectedIndex = 0;
    // Only ambiguous when the item has more than one lot to choose from.
    if (groups.length > 1) {
      warnings.push({
        code: "lot_guessed",
        text: "บาร์โค้ดไม่มีเลขล็อต ระบบเลือกล็อตที่หมดอายุก่อน ตรวจกับขวดจริง",
      });
    }
  }

  const group = groups[selectedIndex];
  const atCap = qtyInCart(group.inventoryId) >= group.qty;

  if (group.expDate && group.expDate < today) {
    warnings.push({
      code: "expired",
      text: `ล็อต ${group.lotNo} หมดอายุแล้ว (${group.expDate})`,
    });
  }

  if (override && selectedIndex > 0) {
    const earlier = groups[0];
    warnings.push({
      code: "not_fefo",
      text: `มีล็อต ${earlier.lotNo} หมดอายุก่อน (${earlier.expDate || "ไม่ระบุ"}) ควรใช้ก่อน`,
    });
  }

  return { ok: true, group, groups, atCap, warnings };
}

export interface CartRowLike {
  cartId: string;
  itemId: string;
  name: string;
  lotNo: string;
  inventoryId?: number;
  qty: number;
  maxQty?: number;
  availableLots?: Lot[];
}

// Rows may hold plain lots (no `rounds`), so only the shared fields are compared.
const sameGroup = (a: Lot, b: LotGroup): boolean =>
  a.inventoryId === b.inventoryId &&
  a.lotNo === b.lotNo &&
  a.expDate === b.expDate &&
  a.receivedOn === b.receivedOn &&
  a.qty === b.qty;

const sameGroups = (a: Lot[] | undefined, b: LotGroup[]): boolean =>
  a !== undefined &&
  a.length === b.length &&
  a.every((group, index) => sameGroup(group, b[index]));

/** Revalidates cart rows against freshly loaded stock; never mutates input rows. */
export function reconcileCartWithLots<T extends CartRowLike>(
  cart: T[],
  lotsByItem: Map<string, Lot[]>,
): { cart: T[]; notes: string[] } {
  const notes: string[] = [];
  const groupsByItem = new Map<string, LotGroup[]>();

  const groupsFor = (itemId: string): LotGroup[] => {
    const cached = groupsByItem.get(itemId);
    if (cached) return cached;
    const groups = groupLotsByLotNo(lotsByItem.get(itemId) ?? []);
    groupsByItem.set(itemId, groups);
    return groups;
  };

  const nextCart = cart.map((row): T => {
    const groups = groupsFor(row.itemId);
    const key = normalizeLotNo(row.lotNo);
    const group = groups.find(
      (candidate) => normalizeLotNo(candidate.lotNo) === key,
    );

    if (!group) {
      notes.push(`${row.name} ล็อต ${row.lotNo}: ไม่มีสต็อกแล้ว`);
      return { ...row, qty: 0, maxQty: 0 } as T;
    }

    const maxQty = group.qty;

    if (row.qty > maxQty) {
      notes.push(
        `${row.name} ล็อต ${row.lotNo}: เหลือ ${maxQty} ปรับจำนวนลงแล้ว`,
      );
      return {
        ...row,
        inventoryId: group.inventoryId,
        maxQty,
        availableLots: groups,
        qty: maxQty,
      } as T;
    }

    if (
      row.inventoryId === group.inventoryId &&
      row.maxQty === maxQty &&
      sameGroups(row.availableLots, groups)
    ) {
      return row;
    }

    return {
      ...row,
      inventoryId: group.inventoryId,
      maxQty,
      availableLots: groups,
    } as T;
  });

  return { cart: nextCart, notes };
}
