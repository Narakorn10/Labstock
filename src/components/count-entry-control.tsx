"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { stepCount, typeCount } from "@/lib/count-entry";

type Props = {
  itemId: string; name: string; unit: string; target: number; actual: number | ""; disabled?: boolean;
  onChange: (actual: number | "") => void;
  onEnter: () => void;
};

const STEP = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[10px] border border-line bg-white text-ink hover:bg-gray-50 disabled:opacity-50";

export default function CountEntryControl({ itemId, name, unit, target, actual, disabled, onChange, onEnter }: Props) {
  const [badText, setBadText] = useState<string | null>(null);
  const invalid = badText !== null && actual === "";
  const change = (value: number | "") => { setBadText(null); onChange(value); };
  const over = target > 0 && actual !== "" ? actual - target : 0;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={disabled} aria-label={`ลด ${name}`} onClick={() => change(stepCount(actual, -1))} className={STEP}><Minus size={16} /></button>
        <input
          type="text" inputMode="numeric" autoComplete="off" data-count-input={itemId} aria-label={`นับได้จริง ${name}`} placeholder="นับได้"
          disabled={disabled} aria-invalid={invalid} value={invalid ? badText : actual}
          onFocus={(event) => event.target.select()}
          onChange={(event) => { const typed = typeCount(event.target.value); setBadText(typed.invalid ? typed.text : null); onChange(typed.actual); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onEnter(); } }}
          className="min-h-11 w-14 rounded-[10px] border border-line bg-white px-2 text-center text-base font-semibold text-ink outline-none focus:border-gray-400"
        />
        <button type="button" disabled={disabled} aria-label={`เพิ่ม ${name}`} onClick={() => change(stepCount(actual, 1))} className={STEP}><Plus size={16} /></button>
        {target > 0 && <button type="button" disabled={disabled} onClick={() => change(target)} className="disabled:opacity-50 min-h-11 rounded-[10px] border border-line bg-white px-2.5 text-sm font-medium text-ink hover:bg-gray-50">ครบตามเป้า</button>}
      </div>
      {invalid && <p role="alert" className="mt-1.5 text-xs font-medium text-crit">ใส่ได้เฉพาะจำนวนเต็ม 0–9999</p>}
      {over > 0 && <p className="mt-1.5 text-xs font-medium text-warn">เกินเป้า {over} {unit} ตรวจอีกครั้ง</p>}
    </div>
  );
}
