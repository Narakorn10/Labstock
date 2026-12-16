'use client';

import { Info, Minus } from 'lucide-react';
import { formatThaiDate } from '@/lib/thai-date';

interface ScanQueueRow {
  cartId: string;
  name: string;
  lotNo: string;
  expDate: string;
  unit: string;
  qty: number;
}

interface ScanQueueListProps {
  rows: ScanQueueRow[];
  highlightCartId: string | null;
  highlightWarnings: string[];
  onDecrement: (cartId: string) => void;
}

/** Everything scanned so far; the row just scanned is highlighted, each row can drop one unit. */
export default function ScanQueueList({ rows, highlightCartId, highlightWarnings, onDecrement }: ScanQueueListProps) {
  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-white/40">ยังไม่ได้สแกนรายการ</p>;
  }

  return (
    <ul className="space-y-2">
      {rows.map((row) => {
        const highlighted = row.cartId === highlightCartId;
        return (
          <li
            key={row.cartId}
            className={`flex min-w-0 items-center gap-3 rounded-2xl px-3 py-2.5 ${
              highlighted ? 'bg-[oklch(0.7_0.17_150)]/15 ring-2 ring-[oklch(0.7_0.17_150)]' : 'bg-white/[0.06]'
            }`}
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-semibold">{row.name}</p>
              <p className="truncate text-xs text-white/70">
                Lot {row.lotNo || '-'} · EXP {formatThaiDate(row.expDate)}
              </p>
              {highlighted && highlightWarnings.length > 0 ? (
                <ul className="mt-1 space-y-0.5">
                  {highlightWarnings.map((warning, index) => (
                    <li key={`${index}-${warning}`} className="flex items-start gap-1 text-[11px] text-amber-300">
                      <Info size={13} className="mt-px shrink-0" />
                      <span className="min-w-0">{warning}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            <p className="shrink-0 text-base font-semibold tabular-nums">
              ×{row.qty} <span className="text-xs font-normal text-white/60">{row.unit}</span>
            </p>
            <button
              type="button"
              onClick={() => onDecrement(row.cartId)}
              aria-label={`ลดจำนวน ${row.name} 1 หน่วย`}
              className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full border border-white/20 text-white"
            >
              <Minus size={18} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
