"use client";

type Props = { itemName: string; unit: string; needed: number; max: number; take: number; disabled?: boolean; onChange: (take: number) => void };

/** Shown when the central store has less than needed: how much to dispense now. 0 leaves the item waiting. */
export default function ShortRefillAmount({ itemName, unit, needed, max, take, disabled, onChange }: Props) {
  return (
    <div className="mt-3 rounded-xl bg-warn-bg p-3 text-sm text-warn">
      <label className="flex flex-wrap items-center gap-2 font-medium">เบิกเท่าที่มี
        <input
          type="text" inputMode="numeric" autoComplete="off" aria-label={`จำนวนที่เบิก ${itemName}`} disabled={disabled} value={take}
          onFocus={(event) => event.target.select()}
          onChange={(event) => { if (/^\d{0,4}$/.test(event.target.value)) onChange(Math.min(Number(event.target.value), max)); }}
          className="min-h-11 w-16 rounded-[10px] border border-line bg-white px-2 text-center text-base font-semibold text-ink disabled:opacity-50"
        />
        จาก {needed} {unit} (คลังมี {max})
      </label>
      <p className="mt-1 text-xs">{take > 0 ? `เบิก ${take} แล้วจบรายการนี้ ส่วนที่ขาด ${needed - take} จะเบิกจากใบงานนับสัปดาห์นี้อีกไม่ได้` : "ใส่ 0 = ยังไม่เบิก ค้างไว้ในใบงาน"}</p>
    </div>
  );
}
