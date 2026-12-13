'use client';

import { AlertTriangle, X } from 'lucide-react';

interface FirstUseNoticeProps {
  message: string;
  onDismiss: () => void;
}

/** Stays on screen after a successful dispense until dismissed: the user must set up the analyzer before using a new lot. */
export default function FirstUseNotice({ message, onDismiss }: FirstUseNoticeProps) {
  return (
    <div role="status" className="flex items-start gap-3 rounded-2xl border border-warn/25 bg-warn-bg p-3.5 text-warn">
      <AlertTriangle size={18} className="mt-0.5 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1 text-sm font-medium leading-5">{message}</p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="ปิดข้อความแจ้งล็อตใหม่"
        className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl"
      >
        <X size={16} />
      </button>
    </div>
  );
}
