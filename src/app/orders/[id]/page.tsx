"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@/components/auth-provider";
import { PoAddItemsDialog } from "@/components/po-add-items-dialog";
import { usePopup } from "@/components/popup/popup-provider";
import { exportPurchaseOrderCsv, printPurchaseOrderPdf } from "@/lib/purchase-order-export";
import { CANCELLABLE_STATUSES, CLOSE_SHORT_STATUSES, LAB_RECEIPT_STATUSES } from "@/lib/purchase-order-workflow";

interface PurchaseOrderDetailItem {
  id: number;
  item_id: string;
  item_name: string;
  quantity: number;
  unit: string;
  received_qty: number;
  reagent_type?: string | null;
  job_type?: string | null;
  machine_type?: string | null;
  current_stock_qty?: number;
  system_suggested_qty?: number | null;
  override_reason?: string | null;
  selected_basis?: "POLICY" | "DYNAMIC" | "MANUAL" | null;
  calculation_snapshot?: {
    review_reasons?: string[];
    calculation_breakdown?: { demandSource?: string };
  } | null;
}

interface PurchaseOrderDetail {
  id: number;
  po_number: string;
  vendor: string;
  status: string;
  expected_date?: string | null;
  created_at?: string | null;
  created_by?: string | null;
  note?: string | null;
  issuer_name?: string | null;
  issuer_department?: string | null;
  issuer_address?: string | null;
  issuer_phone?: string | null;
  issuer_email?: string | null;
  vendor_note?: string | null;
  /** Only for an order in manager review: sent back with "approve", so an approval covers exactly what was on screen. */
  review_token?: string;
  items?: PurchaseOrderDetailItem[];
}

interface ShipmentRecord {
  po_number: string | null;
  tracking_no: string | null;
  tracking_provider: string | null;
}

interface TrackingHistoryEvent {
  timestamp: string;
  status: string;
  location: string;
  description?: string;
}

interface TrackingDetails {
  provider: string;
  trackingNo: string;
  statusText: string;
  history?: TrackingHistoryEvent[];
}

interface PurchaseOrderEvent {
  id: number;
  event_type: string;
  from_status?: string | null;
  to_status?: string | null;
  actor_role?: string | null;
  source?: string | null;
  note?: string | null;
  created_at: string;
}

const eventLabels: Record<string, string> = {
  PO_ITEMS_ADDED: "หัวหน้าเพิ่มรายการน้ำยา",
  PO_LAB_RECEIPT_CONFIRMED: "แล็บยืนยันรับของ",
  PO_CREATED: "ส่งใบสั่งซื้อให้บริษัท",
  PO_REVIEW_REQUIRED: "รอตรวจรายการ",
  PO_CONFIRMED: "ยืนยันรายการ",
  PO_STATUS_UPDATED: "เปลี่ยนสถานะ",
  PO_SHIPPED: "บริษัทส่งของ",
  PO_RECEIVED: "รับของเข้าสต็อก",
  PO_CANCELLED: "ยกเลิกใบสั่งซื้อ",
  SHIPMENT_REPLACEMENT_REQUIRED: "ขอให้ส่งของทดแทน",
  VENDOR_RESPONSE_OVERDUE: "⏰ บริษัทยังไม่ยืนยันเกินกำหนด",
  DELIVERY_OVERDUE: "⏰ เลยกำหนดส่งของ",
};

const reviewReasonLabels: Record<string, string> = {
  FUTURE_DISPENSE_LOGS_EXCLUDED: "ตัดรายการเบิกวันที่ในอนาคตออกจากการคำนวณ",
  OPEN_PURCHASE_ORDER_WITHOUT_ETA: "มี PO ค้างที่ยังไม่ระบุวันส่ง",
  STOCKOUT_BEFORE_LEAD_TIME: "สต็อกอาจหมดก่อนของมาถึง",
  POLICY_SOURCE_NEEDS_REVIEW: "นโยบายรายการนี้ยังต้องทบทวน",
  NO_ORDER_POLICY: "ยังไม่ได้ตั้งนโยบายสั่งซื้อ (สั่งแบบกำหนดเอง)",
  MISSING_APPROVED_CYCLE_QTY: "ยังไม่มีจำนวนสั่งที่อนุมัติต่อรอบ",
  POLICY_DYNAMIC_VARIANCE: "จำนวนจากการใช้จริงต่างจากนโยบาย",
  REFILL_HISTORY_STALE: "ไม่ได้นับเบิกเติมเกิน 60 วัน ยอดใช้อาจต่ำกว่าจริง",
  REFILL_HISTORY_UNAVAILABLE: "อ่านประวัติเบิกเติม/นับคลังไม่ได้ ยอดใช้อาจต่ำกว่าจริง",
};

export default function PODetailPage() {
  const { confirm, notify } = usePopup();
  const params = useParams<{ id: string | string[] }>();
  const router = useRouter();
  const { user } = useAuth();
  const canManageLabOrders = user?.role === "Admin" || user?.role === "Manager";
  const id = useMemo(() => {
    const value = params.id;
    return Array.isArray(value) ? value[0] : value;
  }, [params.id]);
  const [po, setPo] = useState<PurchaseOrderDetail | null>(null);
  const [tracking, setTracking] = useState<TrackingDetails | null>(null);
  const [events, setEvents] = useState<PurchaseOrderEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [reviewNote, setReviewNote] = useState("");
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [showAddItems, setShowAddItems] = useState(false);
  const [receiptNote, setReceiptNote] = useState("");
  const [receiptSkipped, setReceiptSkipped] = useState<number[]>([]);
  const showInternalColumns = user?.role !== "Vendor";

  const groupedItems = useMemo(() => {
    const groups = new Map<string, PurchaseOrderDetailItem[]>();
    for (const item of po?.items ?? []) {
      const category = item.reagent_type?.trim() || "ไม่ระบุหมวดหมู่";
      groups.set(category, [...(groups.get(category) ?? []), item]);
    }

    return [...groups.entries()].sort(([left], [right]) => {
      if (left === "ไม่ระบุหมวดหมู่") return 1;
      if (right === "ไม่ระบุหมวดหมู่") return -1;
      return left.localeCompare(right, "th");
    });
  }, [po?.items]);

  const quantitySummary = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of po?.items ?? []) {
      const unit = item.unit || "หน่วย";
      totals.set(unit, (totals.get(unit) ?? 0) + Number(item.quantity || 0));
    }
    return [...totals.entries()].map(([unit, quantity]) => `${quantity} ${unit}`).join(" · ") || "-";
  }, [po?.items]);

  const getAuthHeaders = (): Record<string, string> => {
    const token = localStorage.getItem("labstock_token");
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const fetchTracking = useCallback(async (trackingNo: string, provider: string) => {
    try {
      const token = localStorage.getItem("labstock_token");
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const res = await fetch(`/api/tracking/${trackingNo}?provider=${provider || "THAIPOST"}`, { headers });
      if (res.ok) {
        setTracking((await res.json()) as TrackingDetails);
      }
    } catch (e) {
      console.error(e);
    }
  }, []);

  useEffect(() => {
    let active = true;

    const loadPurchaseOrder = async () => {
      if (!id) {
        if (active) {
          setLoading(false);
        }
        return;
      }

      try {
        const headers = getAuthHeaders();
        const res = await fetch(`/api/purchase-orders/${id}`, { headers });
        if (res.ok) {
          const data = (await res.json()) as PurchaseOrderDetail;
          if (active) {
            setPo(data);
          }

          const eventRes = await fetch(`/api/purchase-orders/${data.id}/events`, { headers });
          if (eventRes.ok && active) setEvents(((await eventRes.json()) as { items?: PurchaseOrderEvent[] }).items ?? []);

          const shipRes = await fetch("/api/vendor/shipments", { headers });
          if (shipRes.ok) {
            const shipments = (await shipRes.json()) as ShipmentRecord[];
            const poShipment = shipments.find((shipment) => shipment.po_number === data.po_number && shipment.tracking_no);
            if (poShipment?.tracking_no) {
              await fetchTracking(poShipment.tracking_no, poShipment.tracking_provider ?? "THAIPOST");
            }
          }
        }
      } catch (e) {
        console.error(e);
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    };

    void loadPurchaseOrder();

    return () => {
      active = false;
    };
  }, [fetchTracking, id]);

  const reviewManagerOrder = async (action: "APPROVE_MANAGER_REVIEW" | "REJECT_MANAGER_REVIEW") => {
    if (!po) return;
    if (action === "REJECT_MANAGER_REVIEW" && !reviewNote.trim()) {
      void notify({ title: "ข้อมูลไม่ครบ", description: "โปรดระบุเหตุผลเมื่อไม่อนุมัติใบ PO", severity: "warning" });
      return;
    }
    const approving = action === "APPROVE_MANAGER_REVIEW";
    const confirmed = await confirm({
      title: approving ? "ส่งใบ PO ให้บริษัท" : "ไม่อนุมัติใบ PO",
      description: approving ? "ยืนยันส่งใบ PO นี้ให้บริษัทหรือไม่?" : "ยืนยันไม่อนุมัติใบ PO นี้หรือไม่?",
      confirmLabel: approving ? "ส่งให้บริษัท" : "ไม่อนุมัติ",
      destructive: !approving,
    });
    if (!confirmed) return;
    setReviewSubmitting(true);
    try {
      const res = await fetch(`/api/purchase-orders/${po.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ action, note: reviewNote.trim() || undefined, review_token: approving ? po.review_token : undefined }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (data?.code === "PO_REVIEW_CHANGED") {
          // Someone added or changed a line after this page was opened: show the order as it is now before anyone approves it.
          const fresh = await fetch(`/api/purchase-orders/${po.id}`, { headers: getAuthHeaders() }).catch(() => null);
          if (fresh?.ok) setPo((await fresh.json()) as PurchaseOrderDetail);
          const eventRes = await fetch(`/api/purchase-orders/${po.id}/events`, { headers: getAuthHeaders() }).catch(() => null);
          if (eventRes?.ok) setEvents(((await eventRes.json()) as { items?: PurchaseOrderEvent[] }).items ?? []);
          void notify({ title: "ใบสั่งซื้อมีการเปลี่ยนแปลง", description: data.error, severity: "warning" });
          return;
        }
        void notify({ title: "เกิดข้อผิดพลาด", description: data?.error ?? "ไม่สามารถบันทึกการตรวจสอบได้", severity: "danger" });
        return;
      }
      setPo(data as PurchaseOrderDetail);
      setReviewNote("");
    } finally {
      setReviewSubmitting(false);
    }
  };

  const closeOrder = async (action: "CANCEL" | "CLOSE_SHORT") => {
    if (!po) return;
    if (!reviewNote.trim()) {
      void notify({ title: "ข้อมูลไม่ครบ", description: "โปรดระบุเหตุผลก่อนปิดใบสั่ง", severity: "warning" });
      return;
    }
    const question = action === "CANCEL"
      ? "ยืนยันยกเลิกใบสั่งนี้? บริษัทจะได้รับแจ้ง และจะไม่สามารถจัดส่งตามใบนี้ได้อีก"
      : "ยืนยันปิดใบสั่งนี้? จำนวนที่ยังไม่ได้รับจะไม่ถูกนับเป็นของที่สั่งไว้อีก";
    const confirmed = await confirm({
      title: action === "CANCEL" ? "ยกเลิกใบสั่ง" : "ปิดใบสั่ง",
      description: question,
      confirmLabel: action === "CANCEL" ? "ยกเลิกใบสั่ง" : "ปิดใบสั่ง",
      destructive: true,
    });
    if (!confirmed) return;
    setReviewSubmitting(true);
    try {
      const res = await fetch(`/api/purchase-orders/${po.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ action, note: reviewNote.trim() }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        void notify({ title: "เกิดข้อผิดพลาด", description: data?.error ?? "ไม่สามารถปิดใบสั่งได้", severity: "danger" });
        return;
      }
      setPo(data as PurchaseOrderDetail);
      setReviewNote("");
    } finally {
      setReviewSubmitting(false);
    }
  };

  const pendingReceiptItems = (po?.items ?? []).filter((item) => Number(item.received_qty ?? 0) < Number(item.quantity));
  const receiptItemIds = pendingReceiptItems.map((item) => item.id).filter((itemId) => !receiptSkipped.includes(itemId));

  const confirmReceipt = async () => {
    if (!po || receiptItemIds.length === 0) return;
    const allArrived = receiptItemIds.length === pendingReceiptItems.length;
    const question = allArrived
      ? "ยืนยันว่าได้รับของครบทุกรายการที่ค้างแล้วหรือไม่? ระบบจะปิดยอดรายการเหล่านี้ (ไม่มีการเพิ่มสต๊อก ต้องรับเข้าที่หน้า Receive)"
      : `ยืนยันว่าได้รับของ ${receiptItemIds.length} จาก ${pendingReceiptItems.length} รายการที่ค้างหรือไม่? ระบบจะปิดยอดเฉพาะรายการที่ติ๊ก (ไม่มีการเพิ่มสต๊อก ต้องรับเข้าที่หน้า Receive)`;
    const confirmed = await confirm({
      title: "ยืนยันรับของ",
      description: question,
      confirmLabel: "ยืนยันรับของ",
    });
    if (!confirmed) return;
    setReviewSubmitting(true);
    try {
      const res = await fetch(`/api/purchase-orders/${po.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ action: "CONFIRM_LAB_RECEIPT", item_ids: receiptItemIds, note: receiptNote.trim() || undefined }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        void notify({ title: "เกิดข้อผิดพลาด", description: data?.error ?? "ไม่สามารถยืนยันรับของได้", severity: "danger" });
        return;
      }
      setPo(data as PurchaseOrderDetail);
      setReceiptNote("");
      setReceiptSkipped([]);
      const eventRes = await fetch(`/api/purchase-orders/${po.id}/events`, { headers: getAuthHeaders() });
      if (eventRes.ok) setEvents(((await eventRes.json()) as { items?: PurchaseOrderEvent[] }).items ?? []);
    } finally {
      setReviewSubmitting(false);
    }
  };

  if (loading) return <div className="p-6">กำลังโหลดใบสั่งน้ำยา...</div>;
  if (!po) return <div className="p-6">ไม่พบใบสั่งน้ำยานี้ หรือคุณไม่มีสิทธิ์ดูรายการ</div>;

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <button onClick={() => router.push("/orders")} className="no-print mb-4 text-indigo-600">
        ← กลับไปหน้ารายการ
      </button>

      <article className="po-document mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
        <header className="mb-8 border-b-4 border-slate-900 pb-6">
          <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-start">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.2em] text-indigo-600">Official procurement document</p>
              <h1 className="mt-2 text-[32px] leading-tight font-medium text-ink">ใบสั่งซื้อน้ำยา</h1>
              <p className="mt-1 text-sm text-ink-muted">Purchase Order</p>
              <p className="mt-4 font-bold text-slate-900">{po.issuer_name || "LabStock"}</p>
              {po.issuer_department && <p className="text-sm text-slate-600">{po.issuer_department}</p>}
              {po.issuer_address && <p className="mt-1 max-w-xl whitespace-pre-line text-xs text-slate-500">{po.issuer_address}</p>}
              {(po.issuer_phone || po.issuer_email) && <p className="mt-1 text-xs text-slate-500">{[po.issuer_phone, po.issuer_email].filter(Boolean).join(" · ")}</p>}
            </div>
            <div className="sm:text-right">
              <p className="text-xs font-bold uppercase tracking-wider text-slate-400">PO Number</p>
              <p className="mt-1 font-mono text-xl font-black text-slate-900">{po.po_number}</p>
            </div>
          </div>
        </header>

        <div className="mb-8 grid gap-4 border-b border-slate-200 pb-6 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <p className="text-xs font-bold text-slate-400">บริษัท / Vendor</p>
            <p className="mt-1 font-semibold text-slate-900">{po.vendor}</p>
          </div>
          <div>
            <p className="text-xs font-bold text-slate-400">วันที่ออกเอกสาร</p>
            <p className="mt-1 font-semibold text-slate-900">{po.created_at ? new Date(po.created_at).toLocaleDateString("th-TH") : "-"}</p>
          </div>
          <div>
            <p className="text-xs font-bold text-slate-400">วันที่คาดว่าจะส่ง</p>
            <p className="mt-1 font-semibold text-slate-900">{po.expected_date ? new Date(po.expected_date).toLocaleDateString("th-TH") : "-"}</p>
          </div>
          <div className="sm:text-right lg:text-left">
            <span
              className={`px-3 py-1 text-sm rounded-full font-bold ${
                po.status === "SUBMITTED"
                  ? "bg-yellow-100 text-yellow-800"
                  : po.status === "CONFIRMED"
                    ? "bg-blue-100 text-blue-800"
                    : po.status === "SHIPPED"
                      ? "bg-purple-100 text-purple-800"
                      : po.status === "RECEIVED"
                        ? "bg-green-100 text-green-800"
                        : "bg-gray-100 text-gray-800"
              }`}
            >
              {po.status}
            </span>
            <div className="no-print mt-3 flex flex-wrap gap-2 sm:justify-end lg:justify-start">
              <button
                type="button"
                onClick={() => exportPurchaseOrderCsv(po, { includeLabNote: showInternalColumns })}
                className="rounded-lg border border-emerald-300 px-3 py-2 text-sm font-semibold text-emerald-700 hover:bg-emerald-50"
              >
                ดาวน์โหลด Excel (CSV)
              </button>
              <button
                type="button"
                onClick={() => {
                  try {
                    printPurchaseOrderPdf(po, { includeLabNote: showInternalColumns });
                  } catch (error) {
                    void notify({ title: "เกิดข้อผิดพลาด", description: error instanceof Error ? error.message : "ไม่สามารถเปิดหน้าพิมพ์ได้", severity: "danger" });
                  }
                }}
                className="rounded-lg border border-indigo-300 px-3 py-2 text-sm font-semibold text-indigo-700 hover:bg-indigo-50"
              >
                บันทึก PDF
              </button>
            </div>
          </div>
        </div>

        {showInternalColumns && po.note && (
          <div className="mb-6 rounded-lg border border-indigo-200 bg-indigo-50 p-4">
            <h3 className="mb-1 font-bold text-indigo-900">หมายเหตุภายใน Lab</h3>
            <p className="whitespace-pre-line text-sm text-indigo-800">{po.note}</p>
          </div>
        )}

        {po.vendor_note && (
          <div className="bg-yellow-50 p-4 rounded-lg mb-6 border border-yellow-200">
            <h3 className="font-bold text-yellow-800 mb-1">หมายเหตุจากบริษัท</h3>
            <p className="text-sm text-yellow-700">{po.vendor_note}</p>
          </div>
        )}

        {po.status === "PENDING_MANAGER_REVIEW" && canManageLabOrders && (
          <section className="mb-6 rounded-xl border border-teal-200 bg-teal-50 p-5">
            <h2 className="text-lg font-bold text-teal-950">ตรวจสอบก่อนส่งให้บริษัท</h2>
            <p className="mt-1 text-sm text-teal-900">ระบบจะส่ง PO ให้บริษัทหลังหัวหน้ายืนยันเท่านั้น กรุณาตรวจสอบปริมาณคงเหลือและเหตุผลของแต่ละรายการ</p>
            <button
              type="button"
              onClick={() => setShowAddItems(true)}
              className="no-print mt-3 rounded-lg border border-teal-300 bg-white px-4 py-2 text-sm font-semibold text-teal-900 hover:bg-teal-100"
            >
              + เพิ่มรายการน้ำยา
            </button>
          </section>
        )}

        <section className="mb-6" aria-labelledby="po-items-title">
          <div className="mb-5 flex flex-col gap-2 border-b-2 border-slate-900 pb-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-indigo-600">Ordered items</p>
              <h3 id="po-items-title" className="mt-1 text-xl font-bold text-slate-950">รายการน้ำยาแยกตามหมวดหมู่</h3>
            </div>
            <p className="text-xs font-semibold text-slate-500">รวม {po.items?.length ?? 0} รายการ · {quantitySummary}</p>
          </div>

          <div className="space-y-6">
            {groupedItems.map(([category, categoryItems]) => (
              <section key={category} className="po-category break-inside-avoid rounded-xl border border-slate-200">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-3">
                  <h4 className="font-bold text-slate-900">{category}</h4>
                  <span className="text-xs font-semibold text-slate-500">{categoryItems.length} รายการ</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="min-w-[920px] w-full text-sm">
                    <thead className="bg-white text-xs text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="px-4 py-3 text-left">#</th>
                        <th className="px-4 py-3 text-left">รหัส / ชื่อน้ำยา</th>
                        <th className="px-4 py-3 text-left">งานตรวจ</th>
                        <th className="px-4 py-3 text-left">เครื่องตรวจ</th>
                        <th className="px-4 py-3 text-right">จำนวนสั่ง</th>
                        {showInternalColumns && <th className="px-4 py-3 text-right">คงเหลือ</th>}
                        {showInternalColumns && <th className="px-4 py-3 text-left">เหตุผลที่สั่ง</th>}
                        <th className="px-4 py-3 text-right">รับแล้ว</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 bg-white">
                      {categoryItems.map((item, index) => (
                        <tr key={item.id}>
                          <td className="px-4 py-3 text-slate-400">{index + 1}</td>
                          <td className="px-4 py-3">
                            <p className="font-semibold text-slate-900">{item.item_name}</p>
                            <p className="mt-1 font-mono text-xs text-slate-500">{item.item_id}</p>
                          </td>
                          <td className="px-4 py-3 text-slate-600">{item.job_type || "-"}</td>
                          <td className="px-4 py-3 text-slate-600">{item.machine_type || "-"}</td>
                          <td className="px-4 py-3 text-right font-bold text-slate-900">{item.quantity} {item.unit}</td>
                          {showInternalColumns && (
                            <td className="px-4 py-3 text-right font-semibold text-slate-700">
                              {Number(item.current_stock_qty ?? 0)} {item.unit}
                            </td>
                          )}
                          {showInternalColumns && (
                            <td className="max-w-xs px-4 py-3 text-xs leading-5 text-slate-600">
                              <p>ระบบแนะนำ {Number(item.system_suggested_qty ?? 0)} {item.unit} ({item.calculation_snapshot?.calculation_breakdown?.demandSource === "actual_dispense_history" ? "อ้างอิงยอดเบิกจริง" : "อ้างอิงนโยบายแล็บ"})</p>
                              {item.override_reason && <p className="mt-1 text-amber-800">แก้ไขจำนวน: {item.override_reason}</p>}
                              {!!item.calculation_snapshot?.review_reasons?.length && <p className="mt-1 text-amber-800">ข้อควรทบทวน: {item.calculation_snapshot.review_reasons.map((reason) => reviewReasonLabels[reason] ?? reason).join(", ")}</p>}
                            </td>
                          )}
                          <td className="px-4 py-3 text-right font-semibold text-emerald-700">{item.received_qty} {item.unit}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))}
          </div>
        </section>

        <section className="grid grid-cols-1 gap-8 border-t border-slate-200 pt-8 sm:grid-cols-3">
          {[
            ["ผู้จัดทำ", po.created_by || "ลงชื่อ / วันที่"],
            ["ผู้ตรวจสอบ", "ลงชื่อ / วันที่"],
            ["ผู้อนุมัติ", "ลงชื่อ / วันที่"],
          ].map(([label, detail]) => (
            <div key={label} className="text-center">
              <div className="h-12 border-b border-slate-400" />
              <p className="mt-2 text-sm font-bold text-slate-700">{label}</p>
              <p className="mt-1 text-xs text-slate-400">{detail}</p>
            </div>
          ))}
        </section>

        {po.status === "PENDING_MANAGER_REVIEW" && canManageLabOrders && (
          <div className="border-t pt-5">
            <label className="block text-sm font-medium text-slate-700" htmlFor="manager-review-note">หมายเหตุหัวหน้า (ต้องระบุเมื่อไม่อนุมัติ)</label>
            <textarea id="manager-review-note" value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 p-3" rows={3} maxLength={500} />
            <div className="mt-3 flex flex-wrap gap-3">
              <button type="button" disabled={reviewSubmitting} onClick={() => void reviewManagerOrder("APPROVE_MANAGER_REVIEW")} className="rounded-lg bg-ink px-4 py-2 font-semibold text-white hover:bg-black disabled:opacity-60">ยืนยันและส่งให้บริษัท</button>
              <button type="button" disabled={reviewSubmitting} onClick={() => void reviewManagerOrder("REJECT_MANAGER_REVIEW")} className="rounded-lg border border-red-300 px-4 py-2 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">ไม่อนุมัติ</button>
            </div>
          </div>
        )}

        {canManageLabOrders && LAB_RECEIPT_STATUSES.includes(po.status) && pendingReceiptItems.length > 0 && (
          <div className="no-print border-t pt-5">
            <h2 className="text-lg font-bold text-slate-900">ยืนยันรับของ</h2>
            <p className="mt-1 text-sm text-slate-600">ติ๊กรายการที่ได้รับแล้ว ระบบจะปิดยอดรายการนั้นตามจำนวนที่ค้างทั้งหมด หากรายการใดยังมาไม่ครบให้เอาติ๊กออก ส่วนการเพิ่มสต๊อกให้รับเข้าที่หน้า Receive ตามปกติ บริษัทจะไม่ได้รับแจ้งเตือน</p>
            <ul className="mt-3 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {pendingReceiptItems.map((item) => (
                <li key={item.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={!receiptSkipped.includes(item.id)}
                      onChange={(event) => setReceiptSkipped((current) => event.target.checked ? current.filter((itemId) => itemId !== item.id) : [...current, item.id])}
                      className="size-4 accent-black"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-slate-900">{item.item_name}</span>
                      <span className="block font-mono text-xs text-slate-500">{item.item_id}</span>
                    </span>
                    <span className="text-sm text-slate-700">ค้าง {Number(item.quantity) - Number(item.received_qty ?? 0)} จาก {item.quantity} {item.unit}</span>
                  </label>
                </li>
              ))}
            </ul>
            <label className="mt-3 block text-sm font-medium text-slate-700" htmlFor="receipt-note">หมายเหตุ (ไม่บังคับ เช่น ได้ไม่ครบจำนวน หรือได้เกิน)</label>
            <textarea id="receipt-note" value={receiptNote} onChange={(event) => setReceiptNote(event.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 p-3" rows={2} maxLength={500} />
            <div className="mt-3">
              <button type="button" disabled={reviewSubmitting || receiptItemIds.length === 0} onClick={() => void confirmReceipt()} className="rounded-lg bg-ink px-4 py-2 font-semibold text-white hover:bg-black disabled:opacity-60">ยืนยันรับของ {receiptItemIds.length} รายการ</button>
            </div>
          </div>
        )}

        {canManageLabOrders && (CANCELLABLE_STATUSES.includes(po.status) || CLOSE_SHORT_STATUSES.includes(po.status)) && (
          <div className="no-print border-t pt-5">
            <label className="block text-sm font-medium text-slate-700" htmlFor="close-order-reason">เหตุผลในการปิดใบสั่ง (บังคับ แจ้งบริษัทด้วย)</label>
            <textarea id="close-order-reason" value={reviewNote} onChange={(event) => setReviewNote(event.target.value)} className="mt-2 w-full rounded-lg border border-slate-300 p-3" rows={2} maxLength={500} />
            <div className="mt-3 flex flex-wrap gap-3">
              {CANCELLABLE_STATUSES.includes(po.status) && (
                <button type="button" disabled={reviewSubmitting} onClick={() => void closeOrder("CANCEL")} className="rounded-lg border border-red-300 px-4 py-2 font-semibold text-red-700 hover:bg-red-50 disabled:opacity-60">ยกเลิกใบสั่ง</button>
              )}
              {CLOSE_SHORT_STATUSES.includes(po.status) && (
                <button type="button" disabled={reviewSubmitting} onClick={() => void closeOrder("CLOSE_SHORT")} className="rounded-lg border border-amber-400 px-4 py-2 font-semibold text-amber-800 hover:bg-amber-50 disabled:opacity-60">ปิดใบ ไม่รอรับส่วนที่เหลือ</button>
              )}
            </div>
          </div>
        )}
      </article>

      {tracking && (
        <div className="no-print bg-white rounded-lg shadow-sm p-6 border-l-4 border-indigo-500">
          <h2 className="text-xl font-bold mb-4">🚚 การจัดส่ง (Tracking)</h2>
          <div className="flex gap-4 mb-6">
            <div className="flex-1 bg-gray-50 p-4 rounded">
              <p className="text-sm text-gray-500">Provider</p>
              <p className="font-bold">{tracking.provider}</p>
            </div>
            <div className="flex-1 bg-gray-50 p-4 rounded">
              <p className="text-sm text-gray-500">Tracking No</p>
              <p className="font-bold">{tracking.trackingNo}</p>
            </div>
            <div className="flex-1 bg-gray-50 p-4 rounded">
              <p className="text-sm text-gray-500">Status</p>
              <p className="font-bold text-indigo-600">{tracking.statusText}</p>
            </div>
          </div>

          <div className="relative border-l-2 border-indigo-200 ml-4 pl-6 space-y-6">
            {tracking.history?.map((event, i) => (
              <div key={i} className="relative">
                <div className="absolute w-4 h-4 bg-ink rounded-full -left-[31px] top-1 border-4 border-white"></div>
                <p className="text-sm text-gray-500 mb-1">{new Date(event.timestamp).toLocaleString()}</p>
                <p className="font-bold">{event.status}</p>
                <p className="text-sm text-gray-600">{event.location}</p>
                {event.description && <p className="text-xs text-gray-400 mt-1">{event.description}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      <section className="no-print mb-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-slate-900">ประวัติการสื่อสารและสถานะ</h2>
        <div className="mt-4 space-y-3">
          {events.map((event) => <div key={event.id} className="border-l-2 border-indigo-300 pl-4"><p className="text-sm font-semibold text-slate-900">{eventLabels[event.event_type] ?? event.event_type} {event.to_status ? `→ ${event.to_status}` : ""}</p><p className="text-xs text-slate-500">{new Date(event.created_at).toLocaleString("th-TH")} · {event.actor_role || "ระบบ"} · {event.source || "WEB"}</p>{event.note && <p className="mt-1 text-sm text-slate-700">{event.note}</p>}</div>)}
          {events.length === 0 && <p className="text-sm text-slate-500">ยังไม่มีประวัติการสื่อสาร</p>}
        </div>
      </section>

      {showAddItems && po && po.status === "PENDING_MANAGER_REVIEW" && canManageLabOrders && (
        <PoAddItemsDialog
          poId={po.id}
          vendor={po.vendor}
          existingItemIds={(po.items ?? []).map((item) => item.item_id)}
          getAuthHeaders={getAuthHeaders}
          onAdded={async (order) => {
            // The PATCH answer is the raw row (no current stock, no print details): read the order again like the first load does.
            const fresh = await fetch(`/api/purchase-orders/${po.id}`, { headers: getAuthHeaders() }).catch(() => null);
            setPo(fresh?.ok ? (await fresh.json()) as PurchaseOrderDetail : order as PurchaseOrderDetail);
            const eventRes = await fetch(`/api/purchase-orders/${po.id}/events`, { headers: getAuthHeaders() });
            if (eventRes.ok) setEvents(((await eventRes.json()) as { items?: PurchaseOrderEvent[] }).items ?? []);
            void notify({ title: "เพิ่มรายการแล้ว", description: "เพิ่มรายการน้ำยาเข้าใบนี้แล้ว บริษัทยังไม่เห็นใบนี้จนกว่าจะกดส่ง", severity: "success" });
          }}
          onClose={() => setShowAddItems(false)}
        />
      )}

      <style jsx global>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          body { background: white !important; }
          .no-print { display: none !important; }
          .po-document { border: 0 !important; box-shadow: none !important; padding: 0 !important; }
          .po-category, tr { break-inside: avoid; }
        }
      `}</style>
    </div>
  );
}
