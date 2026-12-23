"use client";

import { Check } from "lucide-react";
import Modal from "@/components/modal";
import { toggle, type Group } from "@/lib/count-entry";

export type FilterSection = { label: string; groups: Group[]; selected: string[]; onChange: (selected: string[]) => void };

type Props = { isOpen: boolean; onClose: () => void; sections: FilterSection[]; resultCount: number; onClear: () => void };

/** All filters of the count page in one place. Several choices per section; nothing chosen means everything. */
export default function CountFilterDialog({ isOpen, onClose, sections, resultCount, onClear }: Props) {
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="เลือกน้ำยาที่จะนับ" maxWidth="max-w-xl">
      <p className="text-sm text-gray-600">เลือกได้หลายอย่างพร้อมกัน ถ้าไม่เลือกหัวข้อไหน จะแสดงทั้งหมดในหัวข้อนั้น</p>
      {sections.filter((section) => section.groups.length > 1 || section.selected.length > 0).map((section) => (
        <fieldset key={section.label} className="mt-5">
          <legend className="mb-2 text-sm font-semibold text-ink">{section.label}</legend>
          <div className="flex flex-wrap gap-2">
            {section.groups.map((group) => {
              const active = section.selected.includes(group.key);
              return (
                <button key={group.key} type="button" aria-pressed={active} onClick={() => section.onChange(toggle(section.selected, group.key))} className={`min-h-11 rounded-[10px] border px-3.5 text-left text-sm font-medium ${active ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:bg-gray-50"}`}>
                  {active && <Check size={15} className="mr-1.5 inline" />}{group.key} <span className="opacity-70">{group.counted}/{group.total}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      ))}
      <div className="sticky -bottom-6 mt-6 flex gap-3 bg-white py-3 sm:-bottom-10">
        <button type="button" onClick={onClear} className="min-h-11 rounded-[10px] border border-line px-4 text-sm font-medium text-ink">ล้างที่เลือก</button>
        <button type="button" onClick={onClose} className="min-h-11 flex-1 rounded-[10px] bg-ink px-4 text-sm font-medium text-white">ดู {resultCount} รายการ</button>
      </div>
    </Modal>
  );
}
