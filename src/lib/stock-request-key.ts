import { createHash } from "node:crypto";

export type StockRequestKind = "dispense" | "receive";

export interface StockKeyItem {
  inventoryId?: number | null;
  itemId: string;
  lotNo: string;
  qty: number | string;
}

const MAX_KEY_LENGTH = 128;
const KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

interface CanonicalItem {
  i: string;
  l: string;
  q: number;
  r: number;
}

function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function compareItems(a: CanonicalItem, b: CanonicalItem): number {
  return compareText(a.i, b.i) || compareText(a.l, b.l) || a.r - b.r || a.q - b.q;
}

export function normalizeRequestKey(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_KEY_LENGTH) {
    return null;
  }
  if (!KEY_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function canonicalizeItems(items: StockKeyItem[]): string {
  const canonical: CanonicalItem[] = [];
  for (const item of items) {
    const q = Number(Number(item.qty).toFixed(6));
    if (Number.isNaN(q) || q <= 0) {
      continue;
    }
    const inventoryId = Number(item.inventoryId);
    canonical.push({
      i: item.itemId.toString().trim().toLowerCase(),
      l: item.lotNo.toString().trim(),
      q,
      r: Number.isInteger(inventoryId) && inventoryId > 0 ? inventoryId : 0,
    });
  }
  canonical.sort(compareItems);
  return JSON.stringify(canonical);
}

export function hashRequestPayload(kind: StockRequestKind, items: StockKeyItem[]): string {
  return createHash("sha256")
    .update(`${kind}|${canonicalizeItems(items)}`, "utf8")
    .digest("hex");
}
