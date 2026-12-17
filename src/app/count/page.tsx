"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/components/auth-provider";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle,
  ClipboardList,
  Loader2,
  Search,
  ShoppingCart,
  Smile,
  Trash2,
  XCircle,
} from "lucide-react";
import Modal from "@/components/modal";
import CountRefillResult, { problemsFromError, problemsFromFailures, type RefillOutcome } from "@/components/count-refill-result";
import MultiSelect from "@/components/multi-select";
import { ErrorNotice } from "@/components/error-notice";
import { parseApiError, type ApiErrorInfo } from "@/lib/api-errors-client";
import { apiClient, type BatchItem, type CountWorkOrderSummary, type Reagent } from "@/lib/api-client";

interface CountItem extends Reagent {
  actual: number | "";
  refilled?: boolean;
  submitting?: boolean;
}

interface RefillPreviewItem {
  item: CountItem;
  actual: number;
  needed: number;
  dispensed: number;
  shortage: number;
  status: "complete" | "partial" | "none";
  lots: BatchItem[];
}

interface RefillPreview {
  items: RefillPreviewItem[];
  batchItems: BatchItem[];
  totalNeeded: number;
  totalDispensed: number;
  totalShortage: number;
  completeCount: number;
}

const COUNT_STORAGE_KEY = "labstock_counts";

const WORK_ORDER_STATE: Record<CountWorkOrderSummary["status"], { label: string; className: string }> = {
  OPEN: { label: "กำลังนับ", className: "bg-warn-bg text-warn" },
  CONFIRMED: { label: "เสร็จแล้ว", className: "bg-ok-bg text-ok" },
  CANCELLED: { label: "ยกเลิก", className: "bg-gray-100 text-gray-700" },
};

const formatShortDate = (value?: string) => {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("th-TH", { day: "2-digit", month: "short", year: "2-digit" }).format(date);
};

// Deactivated reagents are not counted or refilled.
const activeOnly = (items: Reagent[]) => items.filter((item) => item.isActive !== false);

const sortLotsByFefo = (lots: Reagent["lots"]) => {
  return [...lots].sort((a, b) => {
    const expiry = new Date(a.expDate).getTime() - new Date(b.expDate).getTime();
    if (expiry !== 0) return expiry;
    const received = new Date(a.receivedOn).getTime() - new Date(b.receivedOn).getTime();
    if (received !== 0) return received;
    return a.inventoryId - b.inventoryId;
  });
};

const buildRefillPreview = (items: CountItem[]): RefillPreview => {
  const previewItems = items.map((item) => {
    const actual = item.actual === "" ? 0 : item.actual;
    const needed = Math.max(item.weeklyTarget - actual, 0);
    let remaining = needed;
    const lots: BatchItem[] = [];

    for (const lot of sortLotsByFefo(item.lots)) {
      if (remaining <= 0) break;
      const qty = Math.min(remaining, lot.qty);
      if (qty <= 0) continue;
      lots.push({
        inventoryId: lot.inventoryId,
        itemId: item.itemId,
        name: item.name,
        lotNo: lot.lotNo,
        qty,
        unit: item.unit,
        expDate: lot.expDate,
        receivedOn: lot.receivedOn,
        note: "เบิกเติมหน้างาน (Sync รวม)",
      });
      remaining -= qty;
    }

    const dispensed = lots.reduce((sum, lot) => sum + lot.qty, 0);
    const shortage = Math.max(needed - dispensed, 0);
    const status: RefillPreviewItem["status"] = shortage === 0 ? "complete" : dispensed > 0 ? "partial" : "none";
    return { item, actual, needed, dispensed, shortage, status, lots };
  });
  // Only items whose lots cover the whole refill are dispensed; short items wait in the work order.
  const completeItems = previewItems.filter((item) => item.status === "complete");

  return {
    items: previewItems,
    batchItems: completeItems.flatMap((item) => item.lots),
    totalNeeded: previewItems.reduce((sum, item) => sum + item.needed, 0),
    totalDispensed: completeItems.reduce((sum, item) => sum + item.dispensed, 0),
    totalShortage: previewItems.reduce((sum, item) => sum + item.shortage, 0),
    completeCount: completeItems.length,
  };
};

export default function CountPage() {
  const { user, loading: authLoading } = useAuth();
  const [reagents, setReagents] = useState<CountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [filterType, setFilterType] = useState<string[]>(["ALL"]);
  const [filterJob, setFilterJob] = useState<string[]>(["ALL"]);
  const [filterVendor, setFilterVendor] = useState<string[]>(["ALL"]);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; msg: string } | null>(null);
  const [apiError, setApiError] = useState<ApiErrorInfo | null>(null);
  const [preview, setPreview] = useState<RefillPreview | null>(null);
  const [refillResult, setRefillResult] = useState<RefillOutcome[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [savingWorkOrder, setSavingWorkOrder] = useState(false);
  const [workOrders, setWorkOrders] = useState<CountWorkOrderSummary[]>([]);

  const mergeDashboardState = useCallback((dashboard: Reagent[], previous: CountItem[], clearIds: string[] = [], refilledIds: string[] = []) => {
    const previousMap = new Map(previous.map((item) => [item.itemId, item]));
    const clearSet = new Set(clearIds);
    const refilledSet = new Set(refilledIds);
    return dashboard.map((item) => ({
      ...item,
      actual: clearSet.has(item.itemId) ? "" : (previousMap.get(item.itemId)?.actual ?? ""),
      refilled: refilledSet.has(item.itemId) || previousMap.get(item.itemId)?.refilled || false,
      submitting: false,
    }));
  }, []);

  const refreshFromServer = useCallback(async (clearIds: string[] = [], refilledIds: string[] = []) => {
    const dashboard = activeOnly(await apiClient.getDashboard());
    setReagents((previous) => mergeDashboardState(dashboard, previous, clearIds, refilledIds));
  }, [mergeDashboardState]);

  useEffect(() => {
    if (authLoading || !user) return;
    apiClient.getDashboard().then((dashboard) => {
      const saved = JSON.parse(localStorage.getItem(COUNT_STORAGE_KEY) || "{}") as Record<string, number>;
      setReagents(activeOnly(dashboard).map((item) => ({
        ...item,
        actual: saved[item.itemId] ?? "",
        refilled: false,
        submitting: false,
      })));
    }).catch((error) => {
      console.error(error);
      setApiError(parseApiError(error, "โหลดรายการน้ำยาไม่สำเร็จ"));
    }).finally(() => setLoading(false));
  }, [authLoading, user]);

  useEffect(() => {
    if (!reagents.length) return;
    const saved: Record<string, number> = {};
    reagents.forEach((item) => {
      if (item.actual !== "") saved[item.itemId] = item.actual;
    });
    localStorage.setItem(COUNT_STORAGE_KEY, JSON.stringify(saved));
  }, [reagents]);

  useEffect(() => {
    if (authLoading || !user) return;
    let cancelled = false;
    apiClient.listCountWorkOrders().then((orders) => {
      if (!cancelled) setWorkOrders(orders);
    }).catch((error: unknown) => {
      if (!cancelled) setApiError(parseApiError(error, "โหลดรายการใบงานไม่สำเร็จ"));
    });
    return () => { cancelled = true; };
  }, [authLoading, user]);

  const categories = useMemo(() => ({
    types: Array.from(new Set(reagents.map((item) => item.reagentType).filter(Boolean))).sort(),
    jobs: Array.from(new Set(reagents.map((item) => item.jobType).filter(Boolean))).sort(),
    vendors: Array.from(new Set(reagents.map((item) => item.vendor).filter((vendor): vendor is string => Boolean(vendor)))).sort(),
  }), [reagents]);

  const filteredItems = useMemo(() => reagents.filter((item) => {
    const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const searchText = `${item.itemId} ${item.name} ${item.qrCode || ""}`.toLowerCase();
    return (terms.length === 0 || terms.every((term) => searchText.includes(term)))
      && (filterType.includes("ALL") || filterType.includes(item.reagentType))
      && (filterJob.includes("ALL") || filterJob.includes(item.jobType))
      && (filterVendor.includes("ALL") || filterVendor.includes(item.vendor ?? ""));
  }), [filterJob, filterType, filterVendor, reagents, search]);

  const countedCount = reagents.filter((item) => item.actual !== "").length;
  const progress = reagents.length ? (countedCount / reagents.length) * 100 : 0;
  const refillItems = reagents.filter((item) => item.actual !== "" && item.actual < item.weeklyTarget && !item.refilled);

  const handleInput = (itemId: string, value: string) => {
    const actual = value === "" ? "" : Math.max(0, Number.parseInt(value.replace(/[^0-9]/g, ""), 10) || 0);
    setReagents((items) => items.map((item) => item.itemId === itemId ? { ...item, actual, refilled: false } : item));
  };

  const handleClearAll = () => {
    if (!window.confirm("ต้องการล้างยอดนับค้างทั้งหมดหรือไม่? รายการในคลังและประวัติการเบิกจะไม่ถูกเปลี่ยน")) return;
    setReagents((items) => items.map((item) => ({ ...item, actual: "", refilled: false })));
    localStorage.removeItem(COUNT_STORAGE_KEY);
    setFeedback({ type: "success", msg: "ล้างยอดนับค้างแล้ว" });
  };

  const openPreview = (items: CountItem[]) => {
    if (!items.length) return;
    setPreview(buildRefillPreview(items));
  };

  // Items whose lots fully cover the refill are dispensed; short items are saved to the work order and reported
  // in the result popup with what to do next. Each job type is handled on its own so one failure does not stop the rest.
  const handleConfirmRefill = async () => {
    if (!preview?.items.length) return;
    setSubmitting(true);
    const byJob = new Map<string, RefillPreviewItem[]>();
    preview.items.forEach((entry) => {
      const job = entry.item.jobType || "";
      byJob.set(job, [...(byJob.get(job) || []), entry]);
    });
    const outcomes: RefillOutcome[] = [];
    for (const [jobType, entries] of byJob) {
      const outcome: RefillOutcome = { workOrderId: null, jobType: jobType || undefined, dispensed: [], problems: [] };
      outcomes.push(outcome);
      try {
        const workOrder = await apiClient.saveCountWorkOrder(jobType, entries.map((entry) => ({ itemId: entry.item.itemId, countedQty: entry.actual })));
        outcome.workOrderId = workOrder.id;
        const alreadyRefilled = new Map((workOrder.alreadyDispensedDetails || []).map((entry) => [entry.itemId.toLowerCase(), entry]));
        const complete: RefillPreviewItem[] = [];
        entries.forEach((entry) => {
          const problem = { itemId: entry.item.itemId, name: entry.item.name, requiredQty: entry.needed, available: entry.dispensed };
          const refilled = alreadyRefilled.get(entry.item.itemId.toLowerCase());
          if (refilled) outcome.problems.push({ ...problem, kind: "ALREADY_REFILLED", refilledAt: refilled.refilledAt, refilledOrderId: refilled.workOrderId });
          else if (entry.status === "complete") complete.push(entry);
          else outcome.problems.push({ ...problem, kind: entry.status === "partial" ? "PARTIAL_STOCK" : "NO_STOCK" });
        });
        if (!complete.length || workOrder.id === null) continue;
        try {
          const result = await apiClient.confirmCountWorkOrder(workOrder.id, complete.flatMap((entry) => entry.lots.map((lot) => ({ itemId: entry.item.itemId, inventoryId: Number(lot.inventoryId), qty: Number(lot.qty) }))));
          outcome.dispensed = result.dispensed;
          outcome.problems.push(...problemsFromFailures(result.failed));
        } catch (error: unknown) {
          outcome.problems.push(...problemsFromError(error));
        }
      } catch (error: unknown) {
        outcome.problems.push(...problemsFromError(error));
      }
    }
    const dispensedIds = outcomes.flatMap((outcome) => outcome.dispensed.map((item) => item.itemId));
    try {
      await refreshFromServer(dispensedIds, dispensedIds);
    } catch (error) {
      console.error(error);
      setApiError(parseApiError(error, "เบิกเสร็จแล้ว แต่โหลดยอดคงเหลือล่าสุดไม่สำเร็จ"));
    }
    apiClient.listCountWorkOrders().then(setWorkOrders).catch((error: unknown) => setApiError(parseApiError(error, "โหลดรายการใบงานไม่สำเร็จ")));
    const problemCount = outcomes.reduce((sum, outcome) => sum + outcome.problems.length, 0);
    setFeedback(problemCount
      ? { type: "error", msg: `เบิกเติมสำเร็จ ${dispensedIds.length} รายการ ยังไม่ได้เบิก ${problemCount} รายการ (ดูรายละเอียดในใบงาน)` }
      : { type: "success", msg: `เบิกเติม ${dispensedIds.length} รายการเรียบร้อยแล้ว` });
    setPreview(null);
    setRefillResult(outcomes);
    setSubmitting(false);
  };

  const handleSaveForLater = async () => {
    const counted = reagents.filter((item) => item.actual !== "");
    if (!counted.length) return setFeedback({ type: "error", msg: "กรุณากรอกยอดนับอย่างน้อยหนึ่งรายการก่อนบันทึกใบงาน" });
    setSavingWorkOrder(true);
    setApiError(null);
    try {
      const byJob = new Map<string, CountItem[]>();
      counted.forEach((item) => {
        const job = item.jobType || "";
        byJob.set(job, [...(byJob.get(job) || []), item]);
      });
      const saved = await Promise.all([...byJob.entries()].map(([jobType, items]) => apiClient.saveCountWorkOrder(jobType, items.map((item) => ({ itemId: item.itemId, countedQty: Number(item.actual) })) )));
      const skipped = saved.reduce((sum, result) => sum + result.alreadyDispensed.length, 0);
      const note = skipped ? ` (${skipped} รายการเบิกไปแล้วในรอบสัปดาห์นี้ จึงไม่ได้บันทึก)` : "";
      setFeedback(saved.some((result) => result.id !== null)
        ? { type: "success", msg: `บันทึกใบงานแล้ว กลับมาเลือก Lot และยืนยันเบิกได้ภายในสัปดาห์นี้${note}` }
        : { type: "error", msg: `ไม่ได้สร้างใบงาน${note}` });
      apiClient.listCountWorkOrders().then(setWorkOrders).catch((error: unknown) => setApiError(parseApiError(error, "โหลดรายการใบงานไม่สำเร็จ")));
    } catch (error: unknown) {
      setApiError(parseApiError(error, "บันทึกใบงานไม่สำเร็จ"));
    } finally { setSavingWorkOrder(false); }
  };

  if (authLoading || (user && loading)) {
    return <div className="flex h-96 flex-col items-center justify-center gap-4"><Loader2 className="animate-spin text-blue-600" size={48} /><p className="text-xs font-bold uppercase tracking-widest text-gray-500">กำลังโหลดรายการน้ำยา...</p></div>;
  }
  if (!user) return null;

  const refillDiff = (item: CountItem) => {
    const target = item.weeklyTarget || 0;
    return item.actual !== "" && item.actual < target ? target - item.actual : 0;
  };

  const renderRefillStatus = (item: CountItem, diff: number, buttonClassName = "") => (
    item.refilled ? <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1.5 text-xs font-medium text-ok"><CheckCircle size={14} />เติมสต็อกแล้ว</span> : diff > 0 ? <button onClick={() => openPreview([item])} disabled={submitting} className={`inline-flex items-center gap-1.5 rounded-[10px] bg-ink px-3.5 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50 ${buttonClassName}`}><ShoppingCart size={15} />เบิกเติม {diff} {item.unit}</button> : item.actual !== "" ? <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1.5 text-xs font-medium text-ok"><Smile size={14} />สต็อกหน้างานพอใช้</span> : <span className="text-xs text-ink-muted">รอนับรายการนี้</span>
  );

  return (
    <div className="space-y-6 pb-24">
      <div>
        <h1 className="text-[32px] font-medium leading-tight text-ink">นับสต็อกหน้างาน</h1>
        <p className="mt-1.5 text-[15px] text-gray-600">นับยอดจริง แล้วคำนวณการเบิกเติมจากเป้าหมายรายสัปดาห์</p>
      </div>

      <ErrorNotice error={apiError} onDismiss={() => setApiError(null)} />
      {feedback && <div className={`flex items-center gap-3 rounded-2xl border p-4 ${feedback.type === "success" ? "border-ok/20 bg-ok-bg text-ok" : "border-crit/20 bg-crit-bg text-crit"}`}><>{feedback.type === "success" ? <CheckCircle size={20} /> : <AlertCircle size={20} />}</><p className="flex-1 text-sm font-medium">{feedback.msg}</p><button onClick={() => setFeedback(null)} className="text-xs font-medium underline">ปิด</button></div>}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <section className="rounded-2xl border border-line bg-white p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xl font-medium text-ink">รอบนับ {new Intl.DateTimeFormat("th-TH", { day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date())}</h2>
            <p className="text-sm text-ink-muted">นับแล้ว {countedCount} / {reagents.length} รายการ</p>
          </div>
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-ink transition-all" style={{ width: `${progress}%` }} /></div>

          <div className="mt-4 grid gap-4 md:grid-cols-[1.2fr_1fr_1fr_1fr] md:items-end">
            <div className="relative self-end"><Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" size={16} strokeWidth={1.5} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ค้นหารหัส ชื่อ หรือสแกน..." className="min-h-[38px] w-full rounded-[10px] border border-line bg-white py-[7px] pl-10 pr-10 text-sm outline-none focus:border-gray-400 focus:ring-4 focus:ring-gray-400/10" />{search && <button onClick={() => setSearch("")} className="absolute right-4 top-1/2 -translate-y-1/2 text-ink-muted" aria-label="ล้างคำค้น"><XCircle size={16} /></button>}</div>
            <MultiSelect label="ประเภทน้ำยา" options={categories.types} selected={filterType} onChange={setFilterType} />
            <MultiSelect label="ประเภทงาน" options={categories.jobs} selected={filterJob} onChange={setFilterJob} />
            <MultiSelect label="บริษัท (Vendor)" options={categories.vendors} selected={filterVendor} onChange={setFilterVendor} />
          </div>

          <div className="mt-5 hidden overflow-x-auto md:block">
            <table className="w-full min-w-[720px] border-separate border-spacing-0 text-left">
              <thead>
                <tr className="text-[13px] font-medium text-gray-600">
                  <th className="rounded-l-[10px] bg-ground px-3.5 py-2.5">น้ำยา</th>
                  <th className="bg-ground px-3.5 py-2.5 text-right">คงเหลือคลังกลาง</th>
                  <th className="bg-ground px-3.5 py-2.5 text-right">เป้าหมาย</th>
                  <th className="bg-ground px-3.5 py-2.5">นับได้จริง</th>
                  <th className="rounded-r-[10px] bg-ground px-3.5 py-2.5">ส่วนต่าง</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  const target = item.weeklyTarget || 0;
                  const diff = refillDiff(item);
                  return (
                    <tr key={item.itemId} className="border-b border-line">
                      <td className="border-b border-line px-3.5 py-3"><p className="text-sm font-medium text-ink">{item.name}</p><p className="mt-0.5 text-xs text-ink-muted">{item.itemId}{item.reagentType ? ` · ${item.reagentType}` : ""}{item.jobType ? ` · ${item.jobType}` : ""}</p></td>
                      <td className="border-b border-line px-3.5 py-3 text-right text-sm text-ink">{item.quantity} <span className="text-xs text-ink-muted">{item.unit}</span></td>
                      <td className="border-b border-line px-3.5 py-3 text-right text-sm text-ink">{target} <span className="text-xs text-ink-muted">{item.unit}</span></td>
                      <td className="border-b border-line px-3.5 py-3"><input type="number" min="0" value={item.actual} onChange={(event) => handleInput(item.itemId, event.target.value)} aria-label={`นับได้จริง ${item.name}`} placeholder="ระบุจำนวน" className="min-h-[38px] w-28 rounded-[10px] border border-line bg-white px-3 text-center text-sm font-semibold text-ink outline-none focus:border-gray-400" /></td>
                      <td className="border-b border-line px-3.5 py-3">{renderRefillStatus(item, diff)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="mt-5 space-y-3 md:hidden">
            {filteredItems.map((item) => {
              const diff = refillDiff(item);
              return (
                <article key={item.itemId} className="rounded-xl border border-line p-4">
                  <p className="text-[15px] font-medium text-ink">{item.name}</p>
                  <p className="mt-0.5 text-xs text-ink-muted">{item.itemId}{item.reagentType ? ` · ${item.reagentType}` : ""}{item.jobType ? ` · ${item.jobType}` : ""}</p>
                  <dl className="mt-3 grid grid-cols-2 gap-2">
                    <div className="rounded-[10px] bg-ground px-3 py-2"><dt className="text-xs text-ink-muted">คงเหลือคลังกลาง</dt><dd className="text-sm font-medium text-ink">{item.quantity} <span className="text-xs font-normal text-ink-muted">{item.unit}</span></dd></div>
                    <div className="rounded-[10px] bg-ground px-3 py-2"><dt className="text-xs text-ink-muted">เป้าหมาย</dt><dd className="text-sm font-medium text-ink">{item.weeklyTarget || 0} <span className="text-xs font-normal text-ink-muted">{item.unit}</span></dd></div>
                  </dl>
                  <div className="mt-3 grid grid-cols-2 items-center gap-3">
                    <input type="number" inputMode="numeric" min="0" value={item.actual} onChange={(event) => handleInput(item.itemId, event.target.value)} aria-label={`นับได้จริง ${item.name}`} placeholder="นับได้จริง" className="min-h-11 w-full rounded-[10px] border border-line bg-white px-3 text-center text-base font-semibold text-ink outline-none focus:border-gray-400" />
                    <div className="flex justify-end">{renderRefillStatus(item, diff, "min-h-11 w-full justify-center")}</div>
                  </div>
                </article>
              );
            })}
          </div>
          {!filteredItems.length && !loading && <div className="py-16 text-center text-ink-muted"><ClipboardList className="mx-auto mb-3 opacity-40" size={48} strokeWidth={1.5} /><p className="text-sm">ไม่พบรายการที่ตรงกับเงื่อนไข</p></div>}

          <div className="sticky bottom-4 z-10 mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-[#fafafa] px-4 py-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:pb-3.5">
            <div className="flex gap-6 sm:gap-8">
              <div><p className="text-xs text-ink-muted">นับแล้ว</p><p className="text-xl font-medium text-ink sm:text-2xl">{countedCount} / {reagents.length} <span className="text-sm text-ink-muted">รายการ</span></p></div>
              <div><p className="text-xs text-ink-muted">ต้องเบิกเติม</p><p className={`text-xl font-medium sm:text-2xl ${refillItems.length ? "text-crit" : "text-ink"}`}>{refillItems.length} <span className="text-sm text-ink-muted">รายการ</span></p></div>
            </div>
            <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
              {countedCount > 0 && <button onClick={handleClearAll} className="inline-flex items-center justify-center gap-2 rounded-[10px] border border-line bg-white px-4 py-[9px] text-sm font-medium text-ink hover:bg-gray-50"><Trash2 size={15} />ล้างยอดนับค้าง</button>}
              {countedCount > 0 && <button onClick={handleSaveForLater} disabled={savingWorkOrder} className="rounded-[10px] border border-line bg-white px-4 py-[9px] text-sm font-medium text-ink hover:bg-gray-50 disabled:opacity-50">{savingWorkOrder ? "กำลังบันทึก..." : "บันทึกใบงานไว้ก่อน"}</button>}
              <button onClick={() => openPreview(refillItems)} disabled={submitting || refillItems.length === 0} className="col-span-2 inline-flex items-center justify-center gap-2 rounded-[10px] bg-ink px-5 py-3 text-sm font-medium text-white hover:bg-black disabled:opacity-40"><ArrowRightLeft size={15} />ดูสรุปก่อนเบิก</button>
            </div>
          </div>
        </section>

        <aside className="rounded-2xl border border-line bg-white p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-lg font-medium text-ink">ใบงานนับสต็อกของฉัน</h2>
            <Link href="/count/work-orders" className="text-sm font-medium text-ink underline underline-offset-4">ดูทั้งหมด</Link>
          </div>
          <p className="mt-1 text-[13px] text-gray-600">เปิดใบงานเพื่อแก้ยอด เลือก Lot หรือยืนยันเบิก</p>
          <div className="mt-4 space-y-3">
            {workOrders.length === 0 && <p className="rounded-2xl border border-dashed border-line px-4 py-6 text-center text-xs text-ink-muted">ยังไม่มีใบงาน</p>}
            {workOrders.slice(0, 5).map((order) => {
              const state = order.expired ? { label: "หมดรอบ", className: "bg-gray-100 text-gray-700" } : WORK_ORDER_STATE[order.status];
              return (
                <Link key={order.id} href={`/count/work-orders/${order.id}`} className="block rounded-xl border border-line p-3.5 hover:border-gray-400">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-medium text-ink">ใบงาน: {order.jobType || "ทุกหน่วยงาน"}</p>
                    <span className={`shrink-0 rounded-full px-2.5 py-[3px] text-xs font-medium ${state.className}`}>{state.label}</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">{order.itemCount} รายการ · อัปเดต {formatShortDate(order.updatedAt)}</p>
                </Link>
              );
            })}
          </div>
        </aside>
      </div>

      <Modal isOpen={Boolean(preview)} onClose={() => !submitting && setPreview(null)} title="สรุปรายการก่อนยืนยันเบิก" maxWidth="max-w-4xl">
        {preview && <div className="space-y-5"><div className="grid gap-3 sm:grid-cols-3"><div className="rounded-2xl border border-blue-100 bg-blue-50 p-4"><p className="text-[10px] font-black uppercase text-blue-400">รายการที่จะเติม</p><p className="text-2xl font-black text-blue-800">{preview.items.length}</p></div><div className="rounded-2xl border border-gray-100 bg-gray-50 p-4"><p className="text-[10px] font-black uppercase text-gray-400">ต้องการรวม</p><p className="text-2xl font-black text-gray-800">{preview.totalNeeded}</p></div><div className="rounded-2xl border border-green-100 bg-green-50 p-4"><p className="text-[10px] font-black uppercase text-green-500">ครบ พร้อมเบิก</p><p className="text-2xl font-black text-green-700">{preview.completeCount} <span className="text-sm">รายการ</span></p></div></div>{preview.totalShortage > 0 && <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800"><AlertTriangle size={20} /><p className="text-sm font-bold">สต็อกคลังกลางไม่พอ {preview.items.length - preview.completeCount} รายการ ระบบจะเบิกเฉพาะรายการที่ครบ รายการที่ไม่ครบจะค้างไว้ในใบงานให้เบิกภายในสัปดาห์นี้ (หลังจากนั้นต้องนับใหม่)</p></div>}<div className="max-h-[46vh] space-y-3 overflow-y-auto">{preview.items.map((entry) => <div key={entry.item.itemId} className="rounded-2xl border border-gray-100 p-4"><div className="flex items-start justify-between gap-3"><div><p className="font-black text-gray-900">{entry.item.name}</p><p className="text-[11px] font-bold text-gray-400">นับได้ {entry.actual} / เป้าหมาย {entry.item.weeklyTarget} {entry.item.unit}</p></div>{entry.status === "complete" ? <p className="rounded-xl bg-blue-50 px-3 py-2 text-sm font-black text-blue-800">ครบ · เบิก {entry.dispensed} {entry.item.unit}</p> : <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm font-black text-amber-800">{entry.status === "partial" ? `มี ${entry.dispensed} จาก ${entry.needed}` : "ไม่มีของในคลัง"} · ค้างไว้</p>}</div><div className="mt-3 space-y-2">{entry.lots.map((lot) => <div key={lot.inventoryId} className="flex items-center justify-between rounded-xl bg-gray-50 px-3 py-2"><p className="text-xs font-bold text-gray-600">Lot {lot.lotNo} · EXP {formatShortDate(lot.expDate)} · รับ {formatShortDate(lot.receivedOn)}</p><p className="text-sm font-black text-gray-900">{lot.qty} {lot.unit}</p></div>)}</div></div>)}</div><div className="flex flex-col gap-3 pt-2 sm:flex-row"><button onClick={() => setPreview(null)} disabled={submitting} className="rounded-2xl border border-gray-200 px-6 py-4 text-sm font-black text-gray-600 disabled:opacity-50">ยกเลิก</button><button onClick={handleConfirmRefill} disabled={submitting} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-gray-900 px-6 py-4 text-sm font-black text-white disabled:opacity-50">{submitting ? <Loader2 className="animate-spin" size={18} /> : <CheckCircle size={18} />}{preview.completeCount ? `ยืนยันเบิก ${preview.completeCount} รายการที่ครบ` : "บันทึกรายการค้างไว้ในใบงาน"}</button></div></div>}
      </Modal>
      <CountRefillResult outcomes={refillResult} onClose={() => setRefillResult(null)} />

    </div>
  );
}
