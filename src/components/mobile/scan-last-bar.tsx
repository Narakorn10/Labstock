'use client';

import { Info } from 'lucide-react';
import { formatThaiDate } from '@/lib/thai-date';

interface ScanLastBarProps {
  item: { name: string; lotNo: string; expDate: string; unit: string } | null;
  qty: number;
  warnings: string[];
  canUndo: boolean;
  onUndo: () => void;
}

/** Compact bar under the camera showing the last scanned item. */
export default function ScanLastBar({ item, qty, warnings, canUndo, onUndo }: ScanLastBarProps) {
  return (
    <div className="min-w-0 rounded-2xl border border-white/10 bg-ink px-3 py-2.5 text-white">
      {item === null ? (
        <p className="truncate text-sm text-white/40">ยังไม่ได้สแกนรายการ</p>
      ) : (
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11px] text-white/50">ล่าสุด</p>
            <p className="truncate text-[15px] font-semibold">{item.name}</p>
            <p className="mt-0.5 flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-xs text-white/70">
              <span className="whitespace-nowrap">Lot {item.lotNo || '-'}</span>
              <span className="whitespace-nowrap">EXP {formatThaiDate(item.expDate)}</span>
              <span className="whitespace-nowrap">
                ในคิว {qty} {item.unit}
              </span>
            </p>
            {warnings.length > 0 ? (
              <ul className="mt-1 space-y-0.5">
                {warnings.map((warning, index) => (
                  <li
                    key={`${index}-${warning}`}
                    className="flex items-start gap-1 text-[11px] text-amber-300"
                  >
                    <Info size={13} className="mt-px shrink-0" />
                    <span className="min-w-0">{warning}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            className="min-h-11 min-w-24 shrink-0 rounded-xl border border-white/20 px-3 text-sm font-medium text-white disabled:opacity-40"
          >
            เอาออก
          </button>
        </div>
      )}
    </div>
  );
}
