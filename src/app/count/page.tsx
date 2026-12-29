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
  SlidersHorizontal,
  ShoppingCart,
  Smile,
  Trash2,
  XCircle,
} from "lucide-react";
import Modal from "@/components/modal";
import CountRefillResult, { problemsFromError, problemsFromFailures, type RefillOutcome } from "@/components/count-refill-result";
import { ErrorNotice } from "@/components/error-notice";
import CountFilterDialog, { type FilterSection } from "@/components/count-filter-dialog";
import CountEntryControl from "@/components/count-entry-control";
import FoundLotForm from "@/components/found-lot-form";
import RefillLotPicker from "@/components/refill-lot-picker";
import ShortRefillAmount from "@/components/short-refill-amount";
import { bangkokToday } from "@/lib/bangkok-date";
import { groupBy, inGroup, keepAvailable, machineGroups, nextPendingId, splitByUse, typeGroups } from "@/lib/count-entry";
import { countOrderState } from "@/lib/count-order-state";
import { countStorageKey, parseDrafts, splitByDay, type CountDraft } from "@/lib/count-local-state";
import { checkRows, defaultRows, expiredQty, rowsStartingWith, takeable, usableQty, type LotRow, type RefillLot } from "@/lib/refill-allocation";
import { parseApiError, type ApiErrorInfo } from "@/lib/api-errors-client";
import { countRunCleared, countRunFinished, countRunOpened, countRunTiming, countRunTouched } from "@/lib/work-timing";
import { apiClient, type CountWorkOrderSummary, type Reagent } from "@/lib/api-client";

interface CountItem extends Reagent {
  actual: number | "";
  /** Thai day (YYYY-MM-DD) the amount was counted, or the item was refilled */
  countedOn?: string;
  refilled?: boolean;
}

interface RefillPreviewItem {
  item: CountItem;
  actual: number;
  needed: number;
  countedOn: string;
  /** Lots to take: FEFO until the user picks the lot that was really taken */
  rows: LotRow[];
  usable: number;
  /** Amount to dispense now: all that is needed, or less when the stock is short (0 = leave it waiting) */
  take: number;
  expired: number;
  status: "complete" | "partial" | "none";
  /** false: counted on an earlier day and not confirmed by the user yet, so it is not dispensed */
  included: boolean;
}

interface RefillPreview {
  items: RefillPreviewItem[];
  today: string;
}

const formatShortDate = (value?: string) => {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("th-TH", { day: "2-digit", month: "short", year: "2-digit" }).format(date);
};

// Deactivated reagents are not counted or refilled.
const activeOnly = (items: Reagent[]) => items.filter((item) => item.isActive !== false);

const formatCountDay = (day: string) =>
  new Intl.DateTimeFormat("th-TH", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));

const NO_VENDOR = "ไม่ระบุบริษัท";
const NO_JOB = "ไม่ระบุงาน";

const isCounted = (item: CountItem) => item.actual !== "" || Boolean(item.refilled);

/** What the lots allow for an item; foundId is a lot the user just added and really took. */
const stockState = (lots: RefillLot[], needed: number, today: string, foundId: number | null = null) => {
  const usable = usableQty(lots, today);
  const take = takeable(lots, needed, today);
  return {
    usable, take,
    expired: expiredQty(lots, today),
    rows: foundId === null ? defaultRows(lots, take, today) : rowsStartingWith(foundId, lots, take, today),
    status: usable >= needed ? "complete" as const : usable > 0 ? "partial" as const : "none" as const,
  };
};

const buildRefillPreview = (items: CountItem[], today: string): RefillPreview => ({
  today,
  items: items.map((item) => {
    const actual = item.actual === "" ? 0 : item.actual;
    const needed = Math.max(item.weeklyTarget - actual, 0);
    const countedOn = item.countedOn ?? today;
    return {
      item, actual, needed, countedOn,
      ...stockState(item.lots, needed, today),
      included: countedOn === today,
    };
  }),
});

export default function CountPage() {
  const { user, loading: authLoading } = useAuth();
  const [reagents, setReagents] = useState<CountItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  /** Filters: several choices each, an empty list means all */
  const [machines, setMachines] = useState<string[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [filterOpen, setFilterOpen] = useState(false);
  /** true: show the reagents that are dispensed during work, to start counting one of them */
  const [showExtra, setShowExtra] = useState(false);
  /** Reagents counted for a refill lately; null while unknown, then every reagent is listed */
  const [recentIds, setRecentIds] = useState<string[] | null>(null);
  /** Everything counted on this page or restored from a draft: such a row stays listed even while its box is empty */
  const [touchedIds, setTouchedIds] = useState<string[]>([]);
  /** Fixed when the page loads: a page left open over the weekend must not write last week's counts into the new week */
  const [storageKey, setStorageKey] = useState<string | null>(null);
  const [filterJob, setFilterJob] = useState<string[]>([]);
  const [filterVendor, setFilterVendor] = useState<string[]>([]);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; msg: string } | null>(null);
  const [apiError, setApiError] = useState<ApiErrorInfo | null>(null);
  const [preview, setPreview] = useState<RefillPreview | null>(null);
  const [refillResult, setRefillResult] = useState<RefillOutcome[] | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [openingPreview, setOpeningPreview] = useState(false);
  const [savingWorkOrder, setSavingWorkOrder] = useState(false);
  const [workOrders, setWorkOrders] = useState<CountWorkOrderSummary[]>([]);

  const mergeDashboardState = useCallback((dashboard: Reagent[], previous: CountItem[], clearIds: string[] = [], refilledIds: string[] = []) => {
    const previousMap = new Map(previous.map((item) => [item.itemId, item]));
    const clearSet = new Set(clearIds);
    const refilledSet = new Set(refilledIds);
    return dashboard.map((item): CountItem => {
      const before = previousMap.get(item.itemId);
      return {
        ...item,
        actual: clearSet.has(item.itemId) ? "" : (before?.actual ?? ""),
        countedOn: refilledSet.has(item.itemId) ? bangkokToday() : before?.countedOn,
        refilled: refilledSet.has(item.itemId) || before?.refilled || false,
      };
    });
  }, []);

  const refreshFromServer = useCallback(async (clearIds: string[] = [], refilledIds: string[] = []) => {
    const dashboard = activeOnly(await apiClient.getDashboard());
    setReagents((previous) => mergeDashboardState(dashboard, previous, clearIds, refilledIds));
  }, [mergeDashboardState]);

  useEffect(() => {
    if (authLoading || !user) return;
    countRunOpened(user.username, bangkokToday());
    // Which reagents are counted is only a view: when it cannot be read the page lists every reagent and says so.
    const recent = apiClient.listRecentlyCountedItems().catch((error: unknown) => {
      setApiError(parseApiError(error, "โหลดกลุ่มน้ำยาที่ต้องนับไม่สำเร็จ จึงแสดงทุกตัว"));
      return null;
    });
    Promise.all([apiClient.getDashboard(), recent]).then(([dashboard, ids]) => {
      const key = countStorageKey(user.username, new Date());
      const saved = parseDrafts(localStorage.getItem(key));
      setStorageKey(key);
      setRecentIds(ids);
      setTouchedIds(Object.keys(saved));
      setReagents(activeOnly(dashboard).map((item) => ({
        ...item,
        actual: saved[item.itemId]?.qty ?? "",
        countedOn: saved[item.itemId]?.countedOn,
        refilled: saved[item.itemId]?.refilled ?? false,
      })));
    }).catch((error) => {
      console.error(error);
      setApiError(parseApiError(error, "โหลดรายการน้ำยาไม่สำเร็จ"));
    }).finally(() => setLoading(false));
  }, [authLoading, user]);

  useEffect(() => {
    if (!reagents.length || !storageKey) return;
    const saved: Record<string, CountDraft> = {};
    reagents.forEach((item) => {
      if (!isCounted(item) || !item.countedOn) return;
      saved[item.itemId] = { qty: item.actual === "" ? null : item.actual, countedOn: item.countedOn, ...(item.refilled ? { refilled: true } : {}) };
    });
    localStorage.setItem(storageKey, JSON.stringify(saved));
  }, [reagents, storageKey]);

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

  const countedIds = useMemo(() => new Set(reagents.filter(isCounted).map((item) => item.itemId)), [reagents]);
  // Counted for a refill (including anything counted now) and, separately, dispensed during work. The second list ignores
  // today's entries so a row does not jump away while its number is being typed.
  const lists = useMemo(() => {
    if (!recentIds?.length) return { count: reagents, extra: [] as CountItem[] };
    return {
      count: splitByUse(reagents, [...recentIds, ...touchedIds]).count,
      extra: splitByUse(reagents, recentIds).dispense,
    };
  }, [reagents, recentIds, touchedIds]);
  const extraIds = useMemo(() => new Set(lists.extra.map((item) => item.itemId)), [lists]);
  const pool = showExtra ? lists.extra : lists.count;

  const filteredItems = useMemo(() => {
    const terms = search.toLowerCase().trim().split(/\s+/).filter(Boolean);
    // A search looks through every reagent, whatever group is open.
    const source = terms.length ? reagents : pool.filter((item) => inGroup(item, machines, types));
    return source.filter((item) => {
      const searchText = `${item.itemId} ${item.name} ${item.qrCode || ""}`.toLowerCase();
      return terms.every((term) => searchText.includes(term))
        && (!filterJob.length || filterJob.includes(item.jobType || NO_JOB))
        && (!filterVendor.length || filterVendor.includes(item.vendor || NO_VENDOR));
    });
  }, [filterJob, filterVendor, machines, pool, reagents, search, types]);

  const today = bangkokToday();
  const visibleCounted = filteredItems.filter(isCounted).length;
  const progress = filteredItems.length ? (visibleCounted / filteredItems.length) * 100 : 0;
  const draftCount = reagents.filter((item) => item.actual !== "").length;
  const refillItems = reagents.filter((item) => item.actual !== "" && item.actual < item.weeklyTarget && !item.refilled);

  const clearFilters = () => { setMachines([]); setTypes([]); setFilterJob([]); setFilterVendor([]); };
  const toggleExtra = () => { setShowExtra((value) => !value); clearFilters(); window.scrollTo({ top: 0 }); };
  const filterSections: FilterSection[] = [
    { label: "เครื่อง", groups: machineGroups(pool, countedIds), selected: machines, onChange: (next) => { setMachines(next); setTypes((current) => keepAvailable(current, typeGroups(pool, next, countedIds))); } },
    { label: "ชนิด", groups: typeGroups(pool, machines, countedIds), selected: types, onChange: setTypes },
    { label: "ประเภทงาน", groups: groupBy(pool, (item) => item.jobType || NO_JOB, countedIds), selected: filterJob, onChange: setFilterJob },
    { label: "บริษัท", groups: groupBy(pool, (item) => item.vendor || NO_VENDOR, countedIds), selected: filterVendor, onChange: setFilterVendor },
  ];
  const activeFilters = filterSections.filter((section) => section.selected.length);
  const activeCount = activeFilters.reduce((sum, section) => sum + section.selected.length, 0);

  // The table and the cards are both in the page (CSS hides one), so the box on screen is the one with a layout parent.
  const focusCount = (itemId: string) => {
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>("[data-count-input]"));
    boxes.find((box) => box.dataset.countInput === itemId && box.offsetParent !== null)?.focus();
  };
  const focusNext = (itemId: string) => {
    const next = nextPendingId(filteredItems.map((item) => item.itemId), itemId, countedIds);
    if (next) focusCount(next);
  };

  /** True (and tells the user) when a new count week started after this page was loaded. */
  const weekHasChanged = () => {
    if (user && storageKey === countStorageKey(user.username, new Date())) return false;
    setFeedback({ type: "error", msg: "ขึ้นสัปดาห์ใหม่แล้ว กรุณาโหลดหน้าใหม่แล้วนับอีกครั้ง" });
    return true;
  };

  const setCount = (itemId: string, actual: number | "") => {
    if (user) countRunTouched(user.username, bangkokToday());
    setTouchedIds((ids) => ids.includes(itemId) ? ids : [...ids, itemId]);
    setReagents((items) => items.map((item) => item.itemId === itemId ? { ...item, actual, countedOn: actual === "" ? undefined : bangkokToday(), refilled: false } : item));
  };

  const handleClearAll = () => {
    if (!window.confirm("ต้องการล้างยอดนับค้างทั้งหมดหรือไม่? รายการในคลังและประวัติการเบิกจะไม่ถูกเปลี่ยน")) return;
    setReagents((items) => items.map((item) => ({ ...item, actual: "", countedOn: item.refilled ? item.countedOn : undefined })));
    if (user) countRunCleared(user.username, bangkokToday());
    setFeedback({ type: "success", msg: "ล้างยอดนับค้างแล้ว" });
  };

  // Counting takes a while, so the lots are read again before they are offered.
  const openPreview = async (items: CountItem[]) => {
    if (!items.length || weekHasChanged()) return;
    setOpeningPreview(true);
    setApiError(null);
    try {
      const dashboard = activeOnly(await apiClient.getDashboard());
      setReagents((previous) => mergeDashboardState(dashboard, previous));
      const wanted = new Set(items.map((item) => item.itemId));
      const fresh = mergeDashboardState(dashboard, items).filter((item) => wanted.has(item.itemId));
      setPreview(buildRefillPreview(fresh, bangkokToday()));
    } catch (error: unknown) {
      setApiError(parseApiError(error, "โหลดยอดคลังล่าสุดไม่สำเร็จ กรุณาลองใหม่"));
    } finally {
      setOpeningPreview(false);
    }
  };

  const updatePreviewItem = (itemId: string, change: Partial<RefillPreviewItem>) =>
    setPreview((current) => current && { ...current, items: current.items.map((entry) => entry.item.itemId === itemId ? { ...entry, ...change } : entry) });

  const applyLots = (entry: RefillPreviewItem, lots: RefillLot[], foundId: number | null) => {
    const itemLots = lots.map((lot) => ({ ...lot, expDate: lot.expDate ?? "", receivedOn: lot.receivedOn ?? "" }));
    setReagents((items) => items.map((item) => item.itemId === entry.item.itemId ? { ...item, lots: itemLots } : item));
    updatePreviewItem(entry.item.itemId, { item: { ...entry.item, lots: itemLots }, ...stockState(itemLots, entry.needed, bangkokToday(), foundId) });
  };

  const recount = (item: CountItem) => {
    setPreview(null);
    setCount(item.itemId, "");
    setSearch(item.itemId);
    clearFilters();
    window.setTimeout(() => focusCount(item.itemId), 100);
  };

  // Items with something to take are dispensed (short ones with what there is); the rest stay in the work order and are reported
  // in the result popup with what to do next. Each job type is handled on its own so one failure does not stop the rest.
  const handleConfirmRefill = async () => {
    const included = preview?.items.filter((entry) => entry.included) ?? [];
    if (!preview || !included.length || weekHasChanged()) return;
    // Left open past midnight: these counts are no longer today's and a lot may have expired.
    if (preview.today !== bangkokToday()) {
      setPreview(null);
      setFeedback({ type: "error", msg: "ขึ้นวันใหม่แล้ว กรุณากดดูสรุปก่อนเบิกอีกครั้ง" });
      return;
    }
    setSubmitting(true);
    const byJob = new Map<string, RefillPreviewItem[]>();
    included.forEach((entry) => {
      const job = entry.item.jobType || "";
      byJob.set(job, [...(byJob.get(job) || []), entry]);
    });
    const outcomes: RefillOutcome[] = [];
    // Counts from an earlier day have no start time today, so such a refill is left out of the timing.
    const timing = user && included.every((entry) => entry.countedOn === preview.today) ? countRunTiming(user.username, preview.today) : undefined;
    for (const [jobType, entries] of byJob) {
      const outcome: RefillOutcome = { workOrderId: null, jobType: jobType || undefined, dispensed: [], problems: [] };
      outcomes.push(outcome);
      try {
        const workOrder = await apiClient.saveCountWorkOrder(jobType, entries.map((entry) => ({ itemId: entry.item.itemId, countedQty: entry.actual })));
        outcome.workOrderId = workOrder.id;
        const alreadyRefilled = new Map((workOrder.alreadyDispensedDetails || []).map((entry) => [entry.itemId.toLowerCase(), entry]));
        const complete: RefillPreviewItem[] = [];
        entries.forEach((entry) => {
          const problem = { itemId: entry.item.itemId, name: entry.item.name, requiredQty: entry.needed, available: entry.usable };
          const refilled = alreadyRefilled.get(entry.item.itemId.toLowerCase());
          if (refilled) outcome.problems.push({ ...problem, kind: "ALREADY_REFILLED", refilledAt: refilled.refilledAt, refilledOrderId: refilled.workOrderId });
          else if (entry.take > 0) complete.push(entry);
          else outcome.problems.push({ ...problem, kind: entry.status === "partial" ? "PARTIAL_STOCK" : "NO_STOCK" });
        });
        if (!complete.length || workOrder.id === null) continue;
        try {
          const result = await apiClient.confirmCountWorkOrder(workOrder.id, complete.flatMap((entry) => entry.rows.map((row) => ({ itemId: entry.item.itemId, inventoryId: row.inventoryId, qty: row.qty }))), timing);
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
    if (user && dispensedIds.length) countRunFinished(user.username, preview.today);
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
    if (weekHasChanged()) return;
    // Only today's counts: saving an older one now would make it look freshly counted.
    const drafts = reagents.filter((item) => item.actual !== "").map((item) => ({ ...item, countedOn: item.countedOn ?? "" }));
    const { today: counted, earlier } = splitByDay(drafts, bangkokToday());
    const earlierNote = earlier.length ? ` (มี ${earlier.length} รายการที่นับไว้วันก่อน ยังไม่ได้บันทึก)` : "";
    if (!counted.length) return setFeedback({ type: "error", msg: `วันนี้ยังไม่ได้นับรายการใด กรุณากรอกยอดนับก่อนบันทึกใบงาน${earlierNote}` });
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
        ? { type: "success", msg: `บันทึกใบงานแล้ว กลับมาเลือก Lot และยืนยันเบิกได้ภายในสัปดาห์นี้${note}${earlierNote}` }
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
    item.refilled ? <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1.5 text-xs font-medium text-ok"><CheckCircle size={14} />เติมสต็อกแล้ว</span> : diff > 0 ? <button onClick={() => openPreview([item])} disabled={submitting || openingPreview} className={`inline-flex items-center gap-1.5 rounded-[10px] bg-ink px-3.5 py-2 text-sm font-medium text-white hover:bg-black disabled:opacity-50 ${buttonClassName}`}><ShoppingCart size={15} />เบิกเติม {diff} {item.unit}</button> : item.actual !== "" ? <span className="inline-flex items-center gap-1.5 rounded-full bg-ok-bg px-3 py-1.5 text-xs font-medium text-ok"><Smile size={14} />สต็อกหน้างานพอใช้</span> : <span className="text-xs text-ink-muted">รอนับรายการนี้</span>
  );

  const renderCountDay = (item: CountItem) => {
    const text = item.countedOn && isCounted(item) ? (item.countedOn === today ? "นับวันนี้" : `นับเมื่อ ${formatCountDay(item.countedOn)}`) : "ยังไม่นับสัปดาห์นี้";
    return <span className={`text-xs ${item.countedOn && item.countedOn !== today ? "font-medium text-warn" : "text-ink-muted"}`}>{text}{extraIds.has(item.itemId) ? " · เบิกระหว่างทำงาน" : ""}</span>;
  };
  const renderEntry = (item: CountItem) => (
    <CountEntryControl itemId={item.itemId} name={item.name} unit={item.unit} target={item.weeklyTarget || 0} actual={item.actual} disabled={openingPreview || submitting} onChange={(actual) => setCount(item.itemId, actual)} onEnter={() => focusNext(item.itemId)} />
  );

  const previewReady = preview?.items.filter((entry) => entry.included && entry.take > 0) ?? [];
  const previewWrong = previewReady.filter((entry) => checkRows(entry.rows, entry.item.lots, entry.take, preview!.today)).length;
  const previewIncluded = preview?.items.filter((entry) => entry.included).length ?? 0;
  const previewShort = previewIncluded - previewReady.length;

  const renderPreviewItem = (entry: RefillPreviewItem) => (
    <div key={entry.item.itemId} className="rounded-2xl border border-gray-100 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-black text-gray-900">{entry.item.name}</p>
          <p className="text-xs font-bold text-gray-500">นับได้ {entry.actual} / เป้าหมาย {entry.item.weeklyTarget} {entry.item.unit}{entry.countedOn !== preview?.today ? ` · นับเมื่อ ${formatCountDay(entry.countedOn)}` : ""}</p>
        </div>
        {entry.status === "complete"
          ? <p className="shrink-0 rounded-xl bg-blue-50 px-3 py-2 text-sm font-black text-blue-800">ต้องเติม {entry.needed} {entry.item.unit}</p>
          : <p className="shrink-0 rounded-xl bg-amber-50 px-3 py-2 text-sm font-black text-amber-800">{entry.status === "partial" ? `มี ${entry.usable} จาก ${entry.needed}` : "ไม่มีของในคลัง"}{entry.take > 0 ? "" : " · ค้างไว้"}</p>}
      </div>
      {entry.included && entry.usable >= 1 && entry.status === "partial" && <ShortRefillAmount itemName={entry.item.name} unit={entry.item.unit} needed={entry.needed} max={takeable(entry.item.lots, entry.needed, preview!.today)} take={entry.take} disabled={submitting} onChange={(take) => updatePreviewItem(entry.item.itemId, { take, rows: defaultRows(entry.item.lots, take, preview!.today) })} />}
      {entry.included && entry.take > 0 && <RefillLotPicker itemName={entry.item.name} unit={entry.item.unit} lots={entry.item.lots} needed={entry.take} rows={entry.rows} today={preview!.today} disabled={submitting} onChange={(rows) => updatePreviewItem(entry.item.itemId, { rows })} />}
      {entry.included && <FoundLotForm itemId={entry.item.itemId} itemName={entry.item.name} unit={entry.item.unit} lots={entry.item.lots} disabled={submitting} onLots={(lots, foundId) => applyLots(entry, lots, foundId)} />}
      {entry.expired > 0 && <p className="mt-2 text-xs font-medium text-warn">มี Lot หมดอายุ {entry.expired} {entry.item.unit} ไม่นำมาเบิก</p>}
      {!entry.included && <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => recount(entry.item)} disabled={submitting} className="min-h-11 rounded-[10px] bg-ink px-4 text-sm font-medium text-white">นับใหม่</button>
        <button type="button" onClick={() => updatePreviewItem(entry.item.itemId, { included: true })} disabled={submitting} className="min-h-11 rounded-[10px] border border-line px-4 text-sm font-medium text-ink">ใช้ยอดเดิม</button>
      </div>}
    </div>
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
            <p className="text-sm text-ink-muted">นับแล้ว {visibleCounted} / {filteredItems.length} รายการ</p>
          </div>
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-ink transition-all" style={{ width: `${progress}%` }} /></div>

          <div className="mt-4 flex gap-2">
            <div className="relative min-w-0 flex-1"><Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-ink-muted" size={16} strokeWidth={1.5} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ค้นหารหัส ชื่อ หรือสแกน..." className="min-h-11 w-full rounded-[10px] border border-line bg-white py-[7px] pl-10 pr-10 text-sm outline-none focus:border-gray-400 focus:ring-4 focus:ring-gray-400/10" />{search && <button onClick={() => setSearch("")} className="absolute right-4 top-1/2 -translate-y-1/2 text-ink-muted" aria-label="ล้างคำค้น"><XCircle size={16} /></button>}</div>
            <button type="button" onClick={() => setFilterOpen(true)} className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[10px] border px-3.5 text-sm font-medium ${activeCount ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:bg-gray-50"}`}><SlidersHorizontal size={16} />ตัวกรอง{activeCount ? ` (${activeCount})` : ""}</button>
          </div>
          {activeCount > 0 && <div className="mt-2 flex items-center justify-between gap-3 text-sm text-gray-600">
            <p className="min-w-0 truncate">{search.trim() ? "กำลังค้นหาทุกกลุ่ม" : activeFilters.map((section) => section.selected.join(", ")).join(" · ")}</p>
            <button type="button" onClick={clearFilters} className="min-h-11 shrink-0 font-medium text-ink underline underline-offset-4">ล้าง</button>
          </div>}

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
                      <td className="border-b border-line px-3.5 py-3"><p className="text-sm font-medium text-ink">{item.name}</p><p className="mt-0.5 text-xs text-ink-muted">{item.itemId}{item.reagentType ? ` · ${item.reagentType}` : ""}{item.jobType ? ` · ${item.jobType}` : ""}</p>{renderCountDay(item)}</td>
                      <td className="border-b border-line px-3.5 py-3 text-right text-sm text-ink">{item.quantity} <span className="text-xs text-ink-muted">{item.unit}</span></td>
                      <td className="border-b border-line px-3.5 py-3 text-right text-sm text-ink">{target} <span className="text-xs text-ink-muted">{item.unit}</span></td>
                      <td className="border-b border-line px-3.5 py-3">{renderEntry(item)}</td>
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
                  {renderCountDay(item)}
                  <p className="mt-1 text-sm text-ink">เป้าหมาย <b>{item.weeklyTarget || 0}</b> {item.unit} · คลังกลาง <b>{item.quantity}</b></p>
                  <div className="mt-3 space-y-3">
                    {renderEntry(item)}
                    {isCounted(item) && <div className="flex">{renderRefillStatus(item, diff, "min-h-11 w-full justify-center")}</div>}
                  </div>
                </article>
              );
            })}
          </div>
          {!filteredItems.length && !loading && <div className="py-16 text-center text-ink-muted"><ClipboardList className="mx-auto mb-3 opacity-40" size={48} strokeWidth={1.5} /><p className="text-sm">ไม่พบรายการที่ตรงกับเงื่อนไข</p></div>}

          {lists.extra.length > 0 && <p className="mt-4 text-sm text-gray-600">
            {showExtra ? "น้ำยาที่เบิกระหว่างทำงาน กรอกยอดนับแล้วบันทึกเพื่อย้ายมาอยู่ในหน้านับ " : `น้ำยาอีก ${lists.extra.length} ตัวเบิกระหว่างทำงาน จึงไม่ต้องนับที่นี่ `}
            <button type="button" onClick={toggleExtra} className="min-h-11 font-medium text-ink underline underline-offset-4">{showExtra ? "กลับไปน้ำยาที่ต้องนับ" : "เพิ่มน้ำยาที่จะนับ"}</button>
          </p>}

          <div className="sticky bottom-4 z-10 mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-[#fafafa] px-4 py-3.5 pb-[calc(0.875rem+env(safe-area-inset-bottom))] sm:pb-3.5">
            <div className="flex gap-6 sm:gap-8">
              <div><p className="text-xs text-ink-muted">นับแล้ว</p><p className="text-xl font-medium text-ink sm:text-2xl">{countedIds.size} <span className="text-sm text-ink-muted">รายการ</span></p></div>
              <div><p className="text-xs text-ink-muted">ต้องเบิกเติม</p><p className={`text-xl font-medium sm:text-2xl ${refillItems.length ? "text-crit" : "text-ink"}`}>{refillItems.length} <span className="text-sm text-ink-muted">รายการ</span></p></div>
            </div>
            <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
              {draftCount > 0 && <button onClick={handleClearAll} className="inline-flex items-center justify-center gap-2 rounded-[10px] border border-line bg-white px-4 py-[9px] text-sm font-medium text-ink hover:bg-gray-50"><Trash2 size={15} />ล้างยอดนับค้าง</button>}
              {draftCount > 0 && <button onClick={handleSaveForLater} disabled={savingWorkOrder} className="rounded-[10px] border border-line bg-white px-4 py-[9px] text-sm font-medium text-ink hover:bg-gray-50 disabled:opacity-50">{savingWorkOrder ? "กำลังบันทึก..." : "บันทึกใบงานไว้ก่อน"}</button>}
              <button onClick={() => openPreview(refillItems)} disabled={submitting || openingPreview || refillItems.length === 0} className="col-span-2 inline-flex items-center justify-center gap-2 rounded-[10px] bg-ink px-5 py-3 text-sm font-medium text-white hover:bg-black disabled:opacity-40"><ArrowRightLeft size={15} />{openingPreview ? "กำลังโหลดยอดคลัง..." : "ดูสรุปก่อนเบิก"}</button>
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
              const state = countOrderState(order);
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

      <CountFilterDialog isOpen={filterOpen} onClose={() => setFilterOpen(false)} sections={filterSections} resultCount={filteredItems.length} onClear={clearFilters} />
      <Modal isOpen={Boolean(preview)} onClose={() => !submitting && setPreview(null)} title="สรุปรายการก่อนยืนยันเบิก" maxWidth="max-w-4xl">
        {preview && <div className="space-y-5">
          {previewShort > 0 && <div className="flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-800"><AlertTriangle size={20} className="shrink-0" /><p className="text-sm font-bold">ยังเบิกไม่ได้ {previewShort} รายการ จะค้างไว้ในใบงานให้เบิกภายในสัปดาห์นี้ (หลังจากนั้นต้องนับใหม่)</p></div>}
          <div className="max-h-[56vh] space-y-3 overflow-y-auto">
            {preview.items.some((entry) => entry.included) && <p className="text-sm text-gray-600">ระบบเลือก Lot ที่หมดอายุก่อนให้ ถ้าหยิบ Lot อื่นให้เปลี่ยนให้ตรงกับที่หยิบจริง</p>}
            {preview.items.filter((entry) => entry.included).map(renderPreviewItem)}
            {preview.items.some((entry) => !entry.included) && <h3 className="pt-2 text-sm font-bold text-amber-800">นับไว้วันก่อน (จะไม่เบิกจนกว่าจะเลือก)</h3>}
            {preview.items.filter((entry) => !entry.included).map(renderPreviewItem)}
          </div>
          {previewWrong > 0 && <p role="alert" className="text-sm font-bold text-crit">แก้ Lot อีก {previewWrong} รายการก่อนยืนยัน</p>}
          <div className="flex flex-col gap-3 pt-2 sm:flex-row">
            <button onClick={() => setPreview(null)} disabled={submitting} className="rounded-2xl border border-gray-200 px-6 py-4 text-sm font-black text-gray-600 disabled:opacity-50">ยกเลิก</button>
            <button onClick={handleConfirmRefill} disabled={submitting || previewWrong > 0 || previewIncluded === 0} className="flex flex-1 items-center justify-center gap-2 rounded-2xl bg-gray-900 px-6 py-4 text-sm font-black text-white disabled:opacity-50">{submitting ? <Loader2 className="animate-spin" size={18} /> : <CheckCircle size={18} />}{previewReady.length ? `ยืนยันเบิก ${previewReady.length} รายการ` : "บันทึกรายการค้างไว้ในใบงาน"}</button>
          </div>
        </div>}
      </Modal>
      <CountRefillResult outcomes={refillResult} onClose={() => setRefillResult(null)} />

    </div>
  );
}
