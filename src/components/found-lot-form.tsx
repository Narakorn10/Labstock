"use client";

import { useState } from "react";
import { PackagePlus } from "lucide-react";
import { apiClient } from "@/lib/api-client";
import { parseApiError } from "@/lib/api-errors-client";
import { sortFefo, type RefillLot } from "@/lib/refill-allocation";

const FIELD = "min-h-11 rounded-[10px] border border-line bg-white px-3 text-base text-ink disabled:opacity-50";
const NOT_IN_SYSTEM = "none";

type Props = {
  itemId: string; itemName: string; unit: string; lots: RefillLot[]; disabled?: boolean;
  /** foundId is null when the lots were only read again because the stock had changed */
  onLots: (lots: RefillLot[], foundId: number | null) => void;
};

/** "The lot I took is not listed": saves the lot to stock right away, then hands back the new lots. */
export default function FoundLotForm({ itemId, itemName, unit, lots, disabled, onLots }: Props) {
  const [open, setOpen] = useState(false);
  const [lotNo, setLotNo] = useState("");
  const [expDate, setExpDate] = useState("");
  const [qty, setQty] = useState("");
  /** "" until the user answers; a wrong guess would change the total stock */
  const [source, setSource] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const off = disabled || saving;

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const result = await apiClient.saveFoundLot({
        itemId, lotNo, expDate, qty: Number(qty), fromInventoryId: source === NOT_IN_SYSTEM ? null : Number(source),
        expectedLots: lots.map((lot) => ({ inventoryId: lot.inventoryId, qty: lot.qty })),
      });
      if (result.status === "INVALID") return setError(result.message || "บันทึก Lot ไม่สำเร็จ");
      if (result.status === "CHANGED") {
        setSource("");
        setError("ยอดคลังเพิ่งเปลี่ยน โหลด Lot ล่าสุดแล้ว กรุณาตรวจแล้วบันทึกอีกครั้ง");
        return onLots(result.lots, null);
      }
      setOpen(false);
      setLotNo(""); setExpDate(""); setQty(""); setSource("");
      onLots(result.lots, result.inventoryId ?? null);
    } catch (cause: unknown) {
      setError(parseApiError(cause, "บันทึก Lot ไม่สำเร็จ").message);
    } finally {
      setSaving(false);
    }
  };

  if (!open) return <button type="button" disabled={off} onClick={() => setOpen(true)} className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-ink underline underline-offset-4 disabled:opacity-50"><PackagePlus size={15} />ไม่พบ Lot ที่หยิบ</button>;
  return (
    <fieldset className="mt-3 space-y-3 rounded-xl border border-line p-3">
      <legend className="px-1 text-sm font-medium text-ink">เพิ่ม Lot ที่ไม่มีในระบบ</legend>
      <input type="text" autoComplete="off" maxLength={100} placeholder="เลข Lot" aria-label={`เลข Lot ที่พบ ${itemName}`} disabled={off} value={lotNo} onChange={(event) => setLotNo(event.target.value)} className={`${FIELD} w-full`} />
      <div className="flex flex-wrap gap-3">
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-ink-muted">วันหมดอายุ
          <input type="date" aria-label={`วันหมดอายุ Lot ที่พบ ${itemName}`} disabled={off} value={expDate} onChange={(event) => setExpDate(event.target.value)} className={FIELD} />
        </label>
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs text-ink-muted">จำนวน Lot นี้ในคลังก่อนหยิบ ({unit})
          <input type="text" inputMode="numeric" autoComplete="off" aria-label={`จำนวน Lot ที่พบ ${itemName}`} disabled={off} value={qty} onChange={(event) => { if (/^\d{0,4}$/.test(event.target.value)) setQty(event.target.value); }} className={FIELD} />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-xs text-ink-muted">ในระบบ ของนี้อยู่ที่ไหน
        <select aria-label={`ที่มาของ Lot ที่พบ ${itemName}`} disabled={off} value={source} onChange={(event) => setSource(event.target.value)} className={`${FIELD} w-full`}>
          <option value="" disabled>เลือกคำตอบ</option>
          <option value={NOT_IN_SYSTEM}>ไม่มีในระบบ (เพิ่มยอดรวม)</option>
          {sortFefo(lots).map((lot) => <option key={lot.inventoryId} value={String(lot.inventoryId)}>{`อยู่เป็น Lot ${lot.lotNo || "-"} (มี ${lot.qty}) · ย้ายยอดมา`}</option>)}
        </select>
      </label>
      <p className="text-xs text-ink-muted">กดบันทึกแล้วยอดคลังเปลี่ยนทันที แม้ยังไม่ยืนยันเบิก</p>
      {error && <p role="alert" className="text-sm font-medium text-crit">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={off} onClick={() => setOpen(false)} className="min-h-11 min-w-24 rounded-[10px] border border-line px-4 text-sm font-medium text-ink disabled:opacity-50">ปิด</button>
        <button type="button" disabled={off || !lotNo.trim() || !expDate || !Number(qty) || !source} onClick={save} className="min-h-11 min-w-24 rounded-[10px] bg-ink px-4 text-sm font-medium text-white disabled:opacity-50">{saving ? "กำลังบันทึก..." : "บันทึก Lot"}</button>
      </div>
    </fieldset>
  );
}
