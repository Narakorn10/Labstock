"use client";

import { Check, Minus, Plus } from "lucide-react";
import { CENTRAL_REASONS, totalQty, type CentralReason } from "@/lib/central-count";
import { shownCuts, stepBoxes, type RowDraft, type RowResult } from "@/lib/central-count-view";
import { parseCountInput } from "@/lib/count-entry";
import { sortFefo, type RefillLot } from "@/lib/refill-allocation";

type Props = {
  itemId: string; name: string; unit: string; minThreshold: number; lots: RefillLot[]; draft: RowDraft; result: RowResult;
  /** Bangkok date; the rule that splits a shortage by default depends on which lots are expired */
  today?: string;
  /** How long since the last central count */
  age: string;
  /** Why this row has to be looked at again after a save */
  note?: string;
  disabled?: boolean;
  onChange: (draft: RowDraft) => void;
};

const BUTTON = "inline-flex min-h-11 min-w-11 items-center justify-center rounded-[10px] border border-line bg-white px-3 text-sm font-medium text-ink hover:bg-gray-50 disabled:opacity-50";
const CHOSEN = "inline-flex min-h-11 items-center rounded-[10px] border border-ink bg-ink px-3 text-sm font-medium text-white";

export default function CentralCountRow({ itemId, name, unit, minThreshold, lots, draft, result, today = "", age, note, disabled, onChange }: Props) {
  const system = totalQty(lots);
  // Same rule as the rest of the app: low at or under the minimum. The word goes with the colour.
  const level = system <= 0 ? { tone: "text-crit", word: "หมดสต๊อก · " } : system <= minThreshold ? { tone: "text-warn", word: "ใกล้หมด · " } : { tone: "text-ok", word: "" };
  const stale = result.status === "changed";
  const text = stale ? "" : draft.text;
  const counted = text === String(system) ? system : parseCountInput(text);
  const step = (delta: 1 | -1) => onChange({ ...draft, text: String(stepBoxes(typeof counted === "number" ? counted : system, delta)) });
  const byId = new Map(lots.map((lot) => [lot.inventoryId, lot]));
  const changes = result.entry?.changes ?? [];
  const splitting = result.diff < 0 && lots.length > 1 && Boolean(draft.reason) && typeof counted === "number";
  const cuts = splitting ? shownCuts(lots, counted as number, draft, today) : {};
  const setCut = (inventoryId: number, value: string) => onChange({ ...draft, cuts: { ...cuts, [String(inventoryId)]: value } });
  return (
    <div className="rounded-xl border border-line bg-white p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink">{name}</p>
          <p className="mt-0.5 text-xs text-ink-muted">{itemId} · {age}</p>
        </div>
        <p className={`shrink-0 text-sm font-semibold ${level.tone}`}>{level.word}ในระบบ {system} {unit}</p>
      </div>
      {(stale || note) && <p role="alert" className="mt-2 text-xs font-medium text-warn">{stale ? "ยอดเปลี่ยน ให้นับใหม่ (มีการเบิกหรือรับเข้า)" : note}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" disabled={disabled} aria-pressed={counted === system} onClick={() => onChange({ ...draft, text: String(system) })} className={counted === system ? CHOSEN : BUTTON}>ตรง</button>
        <span className="ml-auto" />
        <button type="button" disabled={disabled} aria-label={`ลด ${name}`} onClick={() => step(-1)} className={BUTTON}><Minus size={16} /></button>
        <input
          type="text" inputMode="numeric" autoComplete="off" aria-label={`นับได้ในคลัง ${name}`} placeholder="นับได้"
          disabled={disabled} aria-invalid={result.status === "bad"} value={text}
          onFocus={(event) => event.target.select()}
          onChange={(event) => onChange({ ...draft, text: event.target.value })}
          className="min-h-11 w-16 rounded-[10px] border border-line bg-white px-2 text-center text-base font-semibold text-ink outline-none focus:border-gray-400"
        />
        <button type="button" disabled={disabled} aria-label={`เพิ่ม ${name}`} onClick={() => step(1)} className={BUTTON}><Plus size={16} /></button>
      </div>
      {result.status === "bad" && <p role="alert" className="mt-2 text-xs font-medium text-crit">ใส่ได้เฉพาะจำนวนเต็ม 0–9999</p>}
      {result.status === "no_lot" && <p role="alert" className="mt-2 text-xs font-medium text-crit">ระบบไม่มี Lot ของตัวนี้ ให้บันทึกที่หน้ารับเข้าก่อน</p>}
      {result.diff < 0 && result.status !== "no_lot" && (
        <fieldset className="mt-3">
          <legend className="mb-1.5 text-xs font-medium text-warn">ขาด {-result.diff} {unit} เพราะอะไร</legend>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(CENTRAL_REASONS) as CentralReason[]).map((reason) => (
              <button key={reason} type="button" disabled={disabled} aria-pressed={draft.reason === reason} onClick={() => onChange({ ...draft, reason })} className={draft.reason === reason ? CHOSEN : BUTTON}>
                {draft.reason === reason && <Check size={15} className="mr-1.5" />}{CENTRAL_REASONS[reason]}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {splitting && (
        <fieldset className="mt-3">
          <legend className="mb-1.5 text-xs font-medium text-ink">หักจากแต่ละ Lot กี่{unit} (รวมต้องเท่ากับที่ขาด {-result.diff})</legend>
          <div className="space-y-2">
            {sortFefo(lots).map((lot) => {
              const bad = result.over?.includes(lot.inventoryId);
              return (
                <label key={lot.inventoryId} className="flex items-center justify-between gap-3 text-sm text-ink">
                  <span className="min-w-0">Lot {lot.lotNo} · หมดอายุ {lot.expDate || "-"} · มี {lot.qty}</span>
                  <input
                    type="text" inputMode="numeric" autoComplete="off" aria-label={`หักจาก Lot ${lot.lotNo} ${name}`} aria-invalid={bad} placeholder="0"
                    disabled={disabled} value={cuts[String(lot.inventoryId)] ?? ""} onFocus={(event) => event.target.select()}
                    onChange={(event) => setCut(lot.inventoryId, event.target.value)}
                    className={`min-h-11 w-16 shrink-0 rounded-[10px] border bg-white px-2 text-center text-base font-semibold text-ink outline-none focus:border-gray-400 ${bad ? "border-crit" : "border-line"}`}
                  />
                </label>
              );
            })}
          </div>
          {result.status === "split" && <p role="alert" className="mt-2 text-xs font-medium text-crit">{result.over?.length ? "ใส่เกินจำนวนที่ Lot นั้นมี" : (result.remaining ?? 0) > 0 ? `ยังต้องหักอีก ${result.remaining} ${unit}` : `หักเกินไป ${-(result.remaining ?? 0)} ${unit}`}</p>}
        </fieldset>
      )}
      {changes.length > 0 && (
        <div className="mt-3">
          <p className="text-xs text-ink-muted">
            {result.diff > 0 ? `เกิน ${result.diff} ${unit} เพิ่มเข้า` : "หักจาก"}{" "}
            {changes.map((change) => `Lot ${byId.get(change.inventoryId)?.lotNo} (${Math.abs(change.delta)})`).join(", ")}
          </p>
          {lots.length > 1 && result.diff > 0 && (
            <select
              aria-label={`เลือก Lot ${name}`} disabled={disabled} value={draft.lotId ?? ""}
              onChange={(event) => onChange({ ...draft, lotId: event.target.value ? Number(event.target.value) : null })}
              className="mt-1.5 min-h-11 w-full rounded-[10px] border border-line bg-white px-2 text-base text-ink"
            >
              <option value="">ให้ระบบเลือก Lot</option>
              {sortFefo(lots).map((lot) => <option key={lot.inventoryId} value={lot.inventoryId}>Lot {lot.lotNo} · หมดอายุ {lot.expDate || "-"} · มี {lot.qty}</option>)}
            </select>
          )}
        </div>
      )}
    </div>
  );
}
