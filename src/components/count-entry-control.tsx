"use client";

import { useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { stepCount, typeCount } from "@/lib/count-entry";

type Props = {
  itemId: string; name: string; unit: string; target: number; actual: number | ""; disabled?: boolean;
  onChange: (actual: number | "") => void;
  onEnter: () => void;
};

const STEP = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[10px] border border-line bg-white text-ink hover:bg-gray-50 disabled:opacity-50";

const DOUBLE_TAP_MS = 400;
const ARMED_MS = 4000;

/** Filling in the full amount takes two separate taps, so a stray touch (or a double tap) never becomes a count. */
export function fullTap(armedAt: number | null, now: number): { armedAt: number | null; fill: boolean } {
  if (armedAt === null || now - armedAt > ARMED_MS) return { armedAt: now, fill: false };
  if (now - armedAt < DOUBLE_TAP_MS) return { armedAt, fill: false };
  return { armedAt: null, fill: true };
}

export default function CountEntryControl({ itemId, name, unit, target, actual, disabled, onChange, onEnter }: Props) {
  const [badText, setBadText] = useState<string | null>(null);
  const [armedAt, setArmedAt] = useState<number | null>(null);
  useEffect(() => {
    if (armedAt === null) return;
    const timer = window.setTimeout(() => setArmedAt(null), ARMED_MS);
    return () => window.clearTimeout(timer);
  }, [armedAt]);
  const invalid = badText !== null && actual === "";
  const change = (value: number | "") => { setBadText(null); setArmedAt(null); onChange(value); };
  const over = target > 0 && actual !== "" ? actual - target : 0;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={disabled} aria-label={`ลด ${name}`} onClick={() => change(stepCount(actual, -1))} className={STEP}><Minus size={16} /></button>
        <input
          type="text" inputMode="numeric" autoComplete="off" data-count-input={itemId} aria-label={`นับได้จริง ${name}`} placeholder="นับได้"
          disabled={disabled} aria-invalid={invalid} value={invalid ? badText : actual}
          onFocus={(event) => event.target.select()}
          onChange={(event) => { const typed = typeCount(event.target.value); setBadText(typed.invalid ? typed.text : null); setArmedAt(null); onChange(typed.actual); }}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onEnter(); } }}
          className="min-h-11 w-14 rounded-[10px] border border-line bg-white px-2 text-center text-base font-semibold text-ink outline-none focus:border-gray-400"
        />
        <button type="button" disabled={disabled} aria-label={`เพิ่ม ${name}`} onClick={() => change(stepCount(actual, 1))} className={STEP}><Plus size={16} /></button>
        {target > 0 && actual === "" && !invalid && (
          <button
            type="button" disabled={disabled}
            onClick={(event) => { const tap = fullTap(armedAt, event.timeStamp); if (tap.fill) change(target); else setArmedAt(tap.armedAt); }}
            className={`ml-auto min-h-11 min-w-28 select-none whitespace-nowrap rounded-[10px] border px-2.5 text-sm font-medium disabled:opacity-50 md:ml-0 ${armedAt === null ? "border-line bg-white text-ink hover:bg-gray-50" : "border-ink bg-ink text-white"}`}
          >{armedAt === null ? `มีครบ ${target} ${unit}` : `ยืนยันครบ ${target}?`}</button>
        )}
      </div>
      {invalid && <p role="alert" className="mt-1.5 text-xs font-medium text-crit">ใส่ได้เฉพาะจำนวนเต็ม 0–9999</p>}
      {over > 0 && <p className="mt-1.5 text-xs font-medium text-warn">เกินเป้า {over} {unit} ตรวจอีกครั้ง</p>}
    </div>
  );
}
