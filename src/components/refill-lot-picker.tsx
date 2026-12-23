"use client";

import { Plus, Trash2 } from "lucide-react";
import { checkRows, isExpired, sortFefo, type LotRow, type RefillLot, type RowsProblem } from "@/lib/refill-allocation";

export const PROBLEM_TEXT: Record<RowsProblem, string> = {
  TOTAL_MISMATCH: "จำนวนรวมยังไม่เท่ากับที่ต้องเติม",
  LOT_GONE: "Lot ที่เลือกไม่มีในคลังแล้ว กรุณาเลือกใหม่",
  OVER_LOT: "Lot นี้มีไม่พอ กรุณาเพิ่มอีก Lot",
  DUPLICATE_LOT: "เลือก Lot ซ้ำกัน",
  EXPIRED_LOT: "Lot นี้หมดอายุแล้ว",
  BAD_QTY: "จำนวนต้องเป็นเลขเต็มตั้งแต่ 1",
};

const formatExpiry = (value: string | null) => {
  if (!value) return "ไม่มีวันหมดอายุ";
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return `หมดอายุ ${value}`;
  return `หมดอายุ ${new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "2-digit", timeZone: "UTC" }).format(date)}`;
};

/** Swap the lot of one row and keep its quantity (a single row always carries the whole amount). */
export function changeLot(rows: LotRow[], index: number, inventoryId: number, needed: number): LotRow[] {
  return rows.map((row, i) => i === index ? { inventoryId, qty: rows.length === 1 ? needed : row.qty } : row);
}

const nextFreeLot = (rows: LotRow[], lots: RefillLot[], today: string) =>
  sortFefo(lots).find((lot) => !isExpired(lot, today) && !rows.some((row) => row.inventoryId === lot.inventoryId));

/** Add the next usable lot with one unit taken from the largest row. Unchanged when that is not possible. */
export function addRow(rows: LotRow[], lots: RefillLot[], today: string): LotRow[] {
  const next = nextFreeLot(rows, lots, today);
  const largest = rows.reduce((best, row, i) => (row.qty > (rows[best]?.qty ?? 0) ? i : best), 0);
  if (!next || (rows[largest]?.qty ?? 0) < 2) return rows;
  return [...rows.map((row, i) => i === largest ? { ...row, qty: row.qty - 1 } : row), { inventoryId: next.inventoryId, qty: 1 }];
}

const removeRow = (rows: LotRow[], index: number, needed: number): LotRow[] => {
  const left = rows.filter((_, i) => i !== index);
  return left.length === 1 ? [{ ...left[0], qty: needed }] : left;
};

type Props = {
  itemName: string; unit: string; lots: RefillLot[]; needed: number; rows: LotRow[];
  today: string; disabled?: boolean; onChange: (rows: LotRow[]) => void;
};

export default function RefillLotPicker({ itemName, unit, lots, needed, rows, today, disabled, onChange }: Props) {
  const problem = checkRows(rows, lots, needed, today);
  const sorted = sortFefo(lots);
  const canAdd = addRow(rows, lots, today) !== rows;
  return (
    <div className="mt-3 space-y-2">
      {rows.map((row, index) => {
        const known = lots.some((lot) => lot.inventoryId === row.inventoryId);
        return (
          <div key={index} className="flex items-center gap-2">
            <select
              aria-label={`เลือก Lot ${itemName}`}
              value={known ? String(row.inventoryId) : ""}
              disabled={disabled}
              onChange={(event) => onChange(changeLot(rows, index, Number(event.target.value), needed))}
              className="min-h-11 w-full min-w-0 flex-1 rounded-[10px] border border-line bg-white px-3 text-base text-ink disabled:opacity-50"
            >
              {!known && <option value="" disabled>เลือก Lot</option>}
              {sorted.map((lot) => {
                const expired = isExpired(lot, today);
                const taken = rows.some((other, i) => i !== index && other.inventoryId === lot.inventoryId);
                return (
                  <option key={lot.inventoryId} value={String(lot.inventoryId)} disabled={expired || taken}>
                    {`Lot ${lot.lotNo || "-"} · เหลือ ${lot.qty} · ${formatExpiry(lot.expDate)}${expired ? " (หมดอายุ)" : ""}`}
                  </option>
                );
              })}
            </select>
            {rows.length === 1
              ? <span className="shrink-0 text-sm font-semibold text-ink">{needed} {unit}</span>
              : <>
                <input
                  type="text" inputMode="numeric" aria-label={`จำนวนจาก Lot แถวที่ ${index + 1} ${itemName}`} disabled={disabled}
                  value={row.qty === 0 ? "" : row.qty}
                  onChange={(event) => {
                    if (!/^\d{0,4}$/.test(event.target.value)) return;
                    onChange(rows.map((other, i) => i === index ? { ...other, qty: Number(event.target.value) } : other));
                  }}
                  className="min-h-11 w-16 shrink-0 rounded-[10px] border border-line bg-white px-2 text-center text-base font-semibold text-ink"
                />
                <button type="button" aria-label={`ลบ Lot แถวที่ ${index + 1} ${itemName}`} disabled={disabled} onClick={() => onChange(removeRow(rows, index, needed))} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[10px] border border-line text-ink-muted disabled:opacity-50"><Trash2 size={16} /></button>
              </>}
          </div>
        );
      })}
      {canAdd && <button type="button" disabled={disabled} onClick={() => onChange(addRow(rows, lots, today))} className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-ink underline underline-offset-4 disabled:opacity-50"><Plus size={15} />เพิ่มอีก Lot</button>}
      {problem && <p role="alert" className="text-sm font-medium text-crit">{PROBLEM_TEXT[problem]}</p>}
    </div>
  );
}
