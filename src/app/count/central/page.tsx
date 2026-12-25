"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Search, SlidersHorizontal } from "lucide-react";
import { useAuth } from "@/components/auth-provider";
import CentralCountRow from "@/components/central-count-row";
import CountFilterDialog, { type FilterSection } from "@/components/count-filter-dialog";
import { ErrorNotice } from "@/components/error-notice";
import Modal from "@/components/modal";
import { apiClient, type Reagent } from "@/lib/api-client";
import { parseApiError, type ApiErrorInfo } from "@/lib/api-errors-client";
import { bangkokToday } from "@/lib/bangkok-date";
import { totalQty } from "@/lib/central-count";
import type { CentralCountState } from "@/lib/central-count-store";
import { countedAgo, draftsKey, editDraft, emptyDraft, evaluateRow, groupRows, lotSummary, oldestFirst, parseDrafts, saveInChunks, type RowDraft } from "@/lib/central-count-view";
import { inGroup, keepAvailable, machineGroups, splitByUse, typeGroups } from "@/lib/count-entry";

type Scope = "dispense" | "count" | "all";
const SCOPES: Array<{ key: Scope; label: string }> = [
  { key: "dispense", label: "เบิกระหว่างทำงาน" },
  { key: "count", label: "นับหน้างาน" },
  { key: "all", label: "ทั้งหมด" },
];

export default function CentralCountPage() {
  const { user, loading: authLoading } = useAuth();
  const [reagents, setReagents] = useState<Reagent[]>([]);
  const [state, setState] = useState<CentralCountState | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, RowDraft>>({});
  /** Fixed when the page loads, so typed numbers are stored under the day they were typed */
  const [storageKey, setStorageKey] = useState<string | null>(null);
  const [savedCount, setSavedCount] = useState(0);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [scope, setScope] = useState<Scope>("dispense");
  const [search, setSearch] = useState("");
  const [machines, setMachines] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [apiError, setApiError] = useState<ApiErrorInfo | null>(null);
  const today = bangkokToday();

  const load = useCallback(() => Promise.all([apiClient.getDashboard(), apiClient.getCentralCountState()]).then(([dashboard, next]) => {
    setReagents(dashboard.filter((item) => item.isActive !== false));
    setState(next);
  }), []);

  // By name: the session object is replaced every time the tab comes back, which must not reload stock under typed numbers.
  const username = user?.username;
  useEffect(() => {
    if (authLoading || !username) return;
    load().then(() => {
      const key = draftsKey(username, bangkokToday());
      setDrafts(parseDrafts(localStorage.getItem(key)));
      setStorageKey(key);
    }).catch((error: unknown) => setApiError(parseApiError(error, "โหลดรายการน้ำยาไม่สำเร็จ")));
    // Only decides which group opens first; without it every reagent counts as dispensed during work.
    apiClient.listRecentlyCountedItems().then(setRecentIds).catch(() => setRecentIds([]));
  }, [authLoading, username, load]);

  useEffect(() => {
    if (!storageKey) return;
    const kept = Object.fromEntries(Object.entries(drafts).filter(([, draft]) => draft.text !== ""));
    if (Object.keys(kept).length) localStorage.setItem(storageKey, JSON.stringify(kept));
    else localStorage.removeItem(storageKey);
  }, [drafts, storageKey]);

  const rows = useMemo(() => reagents.map((item) => {
    const lots = state?.lots[item.itemId] ?? [];
    const draft = drafts[item.itemId] ?? emptyDraft();
    return { itemId: item.itemId, name: item.name, item, lots, draft, result: evaluateRow(item.itemId, lots, draft, today) };
  }), [reagents, state, drafts, today]);

  const countedIds = useMemo(() => new Set(rows.filter((row) => row.result.status === "ready").map((row) => row.itemId)), [rows]);
  const pool = useMemo(() => {
    const groups = splitByUse(reagents, recentIds);
    return scope === "all" ? reagents : groups[scope];
  }, [reagents, recentIds, scope]);

  const visible = useMemo(() => {
    const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    // A search looks through every reagent, whatever group is open.
    const ids = new Set((terms.length ? reagents : pool.filter((item) => inGroup(item, machines, types))).map((item) => item.itemId));
    return oldestFirst(rows.filter((row) => ids.has(row.itemId) && terms.every((term) => `${row.itemId} ${row.name} ${row.item.qrCode || ""}`.toLowerCase().includes(term))), state?.lastCounted ?? {});
  }, [rows, reagents, pool, machines, types, search, state]);

  const sections = useMemo(() => groupRows(visible), [visible]);

  const ready = rows.filter((row) => row.result.status === "ready");
  const unfinished = rows.filter((row) => row.result.status !== "ready" && row.result.status !== "empty");
  const changed = ready.filter((row) => row.result.diff !== 0);

  const setDraft = (itemId: string, draft: RowDraft) => {
    const lots = state?.lots[itemId] ?? [];
    setDrafts((current) => ({ ...current, [itemId]: editDraft(current[itemId] ?? emptyDraft(), draft, lots) }));
    setNotes((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== itemId)));
    setMessage("");
  };

  const save = async () => {
    setSaving(true);
    setApiError(null);
    setSavedCount(0);
    try {
      const { results, error } = await saveInChunks(ready.map((row) => row.result.entry!), apiClient.saveCentralCounts, setSavedCount);
      const done = new Set(results.filter((result) => result.status === "MATCHED" || result.status === "ADJUSTED").map((result) => result.itemId));
      const redo = results.filter((result) => result.status === "CHANGED");
      const failed = results.filter((result) => result.status === "INVALID" || result.status === "ERROR");
      // Saved rows are cleared; a changed one is cleared too, so it is counted again against the new number.
      setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !done.has(id) && !redo.some((result) => result.itemId === id))));
      setNotes((current) => Object.fromEntries([
        ...Object.entries(current).filter(([id]) => !done.has(id)),
        ...redo.map((result) => [result.itemId, "ยอดเปลี่ยนระหว่างนับ (มีการเบิกหรือรับเข้า) ให้นับใหม่"]),
        ...failed.map((result) => [result.itemId, result.message ?? (result.status === "ERROR" ? "ระบบบันทึกไม่สำเร็จ ลองอีกครั้ง" : "บันทึกไม่ได้ ตรวจตัวเลขแล้วลองอีกครั้ง")]),
      ]));
      setMessage(`บันทึกแล้ว ${done.size} รายการ${redo.length ? ` · ให้นับใหม่ ${redo.length}` : ""}${failed.length ? ` · ไม่สำเร็จ ${failed.length}` : ""}`);
      if (error) setApiError(parseApiError(error, "บันทึกได้บางส่วน ตัวเลขที่เหลือยังอยู่ กรุณาตรวจยอดแล้วกดบันทึกอีกครั้ง"));
      await load().catch((error: unknown) => setApiError(parseApiError(error, "บันทึกแล้ว แต่โหลดยอดล่าสุดไม่สำเร็จ กรุณารีเฟรชหน้า")));
    } catch (error) {
      setApiError(parseApiError(error, "บันทึกผลนับไม่สำเร็จ กรุณาตรวจยอดก่อนลองอีกครั้ง"));
    } finally {
      setSaving(false);
      setConfirming(false);
    }
  };

  const filterSections: FilterSection[] = [
    { label: "เครื่อง", groups: machineGroups(pool, countedIds), selected: machines, onChange: (next) => { setMachines(next); setTypes((current) => keepAvailable(current, typeGroups(pool, next, countedIds))); } },
    { label: "ชนิด", groups: typeGroups(pool, machines, countedIds), selected: types, onChange: setTypes },
  ];
  const activeCount = machines.length + types.length;
  const clearFilters = () => { setMachines([]); setTypes([]); };

  return (
    <div className="space-y-4 pb-32">
      <div>
        <h1 className="text-[32px] font-medium leading-tight text-ink">นับสต๊อกกลาง</h1>
        <p className="mt-1.5 text-[15px] text-gray-600">นับจำนวนรวมในคลัง บันทึกแล้วสต๊อกเปลี่ยนทันที</p>
      </div>
      <ErrorNotice error={apiError} onDismiss={() => setApiError(null)} />
      {message && <p role="status" className="rounded-2xl border border-line bg-white p-4 text-sm font-medium text-ink">{message}</p>}
      {state && !state.ready && <p role="alert" className="rounded-2xl border border-line bg-white p-4 text-sm font-medium text-warn">ยังไม่เปิดใช้การนับคลังกลาง (รอปรับฐานข้อมูล)</p>}

      {state?.ready && <>
        <div className="flex flex-wrap gap-2">
          {SCOPES.map((option) => <button key={option.key} type="button" aria-pressed={scope === option.key} onClick={() => { setScope(option.key); clearFilters(); }} className={`min-h-11 rounded-[10px] border px-3.5 text-sm font-medium ${scope === option.key ? "border-ink bg-ink text-white" : "border-line bg-white text-ink"}`}>{option.label}</button>)}
        </div>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1"><Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" size={16} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ค้นหารหัส หรือชื่อ" className="min-h-11 w-full rounded-[10px] border border-line bg-white pl-10 pr-3 text-base outline-none focus:border-gray-400" /></div>
          <button type="button" onClick={() => setFilterOpen(true)} className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[10px] border px-3.5 text-sm font-medium ${activeCount ? "border-ink bg-ink text-white" : "border-line bg-white text-ink"}`}><SlidersHorizontal size={16} />ตัวกรอง{activeCount ? ` (${activeCount})` : ""}</button>
        </div>
        {sections.map((machine) => (
          <section key={machine.machine} aria-label={`เครื่อง ${machine.machine}`} className="space-y-3 pt-2">
            <div className="flex items-baseline justify-between gap-3 border-b-2 border-ink pb-1.5">
              <h2 className="min-w-0 text-lg font-semibold text-ink">{machine.machine}</h2>
              <p className="shrink-0 text-sm text-ink-muted">กรอกแล้ว {machine.counted}/{machine.total}</p>
            </div>
            {machine.types.map((type) => (
              <div key={type.type} className="space-y-2">
                {/* A second "อื่นๆ" under "อื่นๆ" says nothing. */}
                {!(machine.types.length === 1 && type.type === machine.machine) && (
                  <h3 className="flex items-baseline justify-between gap-3 rounded-[10px] bg-gray-200 px-3 py-1.5 text-sm font-medium text-ink">
                    <span className="min-w-0">{type.type}</span>
                    <span className="shrink-0 text-xs text-ink-muted">{type.counted}/{type.total}</span>
                  </h3>
                )}
                <div className="grid gap-3 lg:grid-cols-2">
                  {type.rows.map((row) => <CentralCountRow key={row.itemId} itemId={row.itemId} name={row.name} unit={row.item.unit} minThreshold={row.item.minThreshold || 0} lots={row.lots} draft={row.draft} result={row.result} today={today} age={countedAgo(state.lastCounted[row.itemId], today)} note={notes[row.itemId]} disabled={saving} onChange={(draft) => setDraft(row.itemId, draft)} />)}
                </div>
              </div>
            ))}
          </section>
        ))}
        {visible.length === 0 && <p className="rounded-2xl border border-line bg-white p-6 text-center text-sm text-ink-muted">ไม่มีน้ำยาในกลุ่มนี้</p>}
      </>}

      {(ready.length > 0 || unfinished.length > 0) && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white p-3 lg:left-64">
          {unfinished.length > 0 && <p className="mb-2 text-xs font-medium text-warn">ยังไม่ครบ {unfinished.length} รายการ (เช่น {unfinished[0].name}) จะยังไม่ถูกบันทึก</p>}
          <button type="button" disabled={!ready.length || saving} onClick={() => setConfirming(true)} className="min-h-11 w-full rounded-[10px] bg-ink px-4 text-sm font-medium text-white disabled:opacity-50">บันทึก {ready.length} รายการ</button>
        </div>
      )}

      <CountFilterDialog isOpen={filterOpen} onClose={() => setFilterOpen(false)} sections={filterSections} resultCount={visible.length} onClear={clearFilters} />
      <Modal isOpen={confirming} onClose={() => setConfirming(false)} title="ตรวจก่อนบันทึก">
        <p className="text-sm text-gray-600">ตรงกับระบบ {ready.length - changed.length} รายการ · สต๊อกจะเปลี่ยน {changed.length} รายการ</p>
        <ul className="mt-3 space-y-2">
          {changed.map((row) => <li key={row.itemId} className="rounded-xl border border-line p-3 text-sm text-ink"><p className="font-medium">{row.name}</p><p>ระบบ {totalQty(row.lots)} → นับได้ {row.result.entry!.countedQty} ({row.result.diff > 0 ? "+" : ""}{row.result.diff} {row.item.unit})</p>{row.result.diff !== 0 && <p className="text-xs text-ink-muted">{row.result.diff > 0 ? "เพิ่มเข้า" : "หักจาก"} {lotSummary(row.lots, row.result.entry!, true).join(", ")}</p>}</li>)}
        </ul>
        <div className="sticky -bottom-6 mt-4 flex gap-3 bg-white py-3 sm:-bottom-10">
          <button type="button" disabled={saving} onClick={() => setConfirming(false)} className="min-h-11 rounded-[10px] border border-line px-4 text-sm font-medium text-ink">กลับไปแก้</button>
          <button type="button" disabled={saving} onClick={save} className="min-h-11 flex-1 rounded-[10px] bg-ink px-4 text-sm font-medium text-white disabled:opacity-50">{saving ? `กำลังบันทึก ${savedCount}/${ready.length}` : "ยืนยันบันทึก"}</button>
        </div>
      </Modal>
    </div>
  );
}
