"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import CountRefillResult, { problemsFromError, problemsFromFailures, type RefillOutcome } from "@/components/count-refill-result";
import CountEntryControl from "@/components/count-entry-control";
import FoundLotForm from "@/components/found-lot-form";
import RefillLotPicker from "@/components/refill-lot-picker";
import ShortRefillAmount from "@/components/short-refill-amount";
import { useAuth } from "@/components/auth-provider";
import { apiClient, type Lot } from "@/lib/api-client";
import { parseApiError } from "@/lib/api-errors-client";
import { countRunFinished, countRunTiming } from "@/lib/work-timing";
import { usePopup } from "@/components/popup/popup-provider";
import { bangkokToday } from "@/lib/bangkok-date";
import { countOrderState } from "@/lib/count-order-state";
import { checkRows, expiredQty, rowsFor, rowsStartingWith, takeable, usableQty, type LotChoice, type LotRow, type RefillLot } from "@/lib/refill-allocation";

type Allocation = { inventoryId: number; qty: number; lotNo?: string | null; createdAt?: string };
type Item = { itemId: string; name: string; unit: string; weeklyTarget: number; countedQty: number | ""; requiredQty: number; revision: number; isActive?: boolean; allocations?: Allocation[]; countedAt?: string | null; edited?: boolean };
type Order = { id: number; ownerUsername: string; jobType: string; status: "OPEN" | "CONFIRMED" | "CANCELLED"; expired?: boolean; items: Item[] };
type Plan = { lots: Lot[]; rows: LotRow[]; available: number; expired: number; complete: boolean; /** Whole boxes that can be taken now */ max: number; take: number };

const isDispensed = (item: Item) => (item.allocations?.length || 0) > 0;
const isPending = (item: Item) => item.isActive !== false && !isDispensed(item) && Number(item.requiredQty) > 0;
/** What a dispensed item still lacked: the stock was short and the item was finished with what there was. */
const missing = (item: Item) => Math.max(Number(item.weeklyTarget) - Number(item.countedQty), 0) - (item.allocations || []).reduce((sum, allocation) => sum + Number(allocation.qty), 0);
const formatDateTime = (value?: string) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat("th-TH", { dateStyle: "short", timeStyle: "short" }).format(date) : "-";
};

export default function WorkOrderDetail({ params }: { params: Promise<{ id: string }> }) {
  const { user } = useAuth();
  const { confirm } = usePopup();
  const id = Number(use(params).id); const [order, setOrder] = useState<Order | null>(null); const [lots, setLots] = useState<Lot[]>([]); const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false); const [result, setResult] = useState<RefillOutcome[] | null>(null);
  const [choices, setChoices] = useState<Record<string, LotChoice>>({});
  /** Amount the user typed for a short item; only used while the amount that can be taken is still the same */
  const [takes, setTakes] = useState<Record<string, { max: number; take: number }>>({});
  /** Items counted on an earlier day that the user agreed to dispense with the old count */
  const [useOldCount, setUseOldCount] = useState<Record<string, boolean>>({});
  /** State, not read at each render: confirming compares it with the clock to catch a page left open past midnight */
  const [today, setToday] = useState(() => bangkokToday());
  const reload = useCallback(() => Promise.all([apiClient.getCountWorkOrder(id), apiClient.getCountWorkOrderLots(id)]).then(([o, l]) => { setOrder(o); setLots(l); }), [id]);
  useEffect(() => { reload().catch((e) => setMessage(e.response?.data?.error || "โหลดใบงานไม่สำเร็จ")); }, [reload]);

  // Lots per item still waiting: FEFO until the user picks the lot that was really taken. Only covered items are sent.
  const plans = useMemo(() => new Map<string, Plan>((order?.items || []).filter(isPending).map((item) => {
    const needed = Number(item.requiredQty);
    const itemLots = (lots as Array<Lot & { itemId?: string }>).filter((lot) => lot.itemId?.toLowerCase() === item.itemId.toLowerCase()).map((lot) => ({ ...lot, qty: Number(lot.qty) }));
    const available = usableQty(itemLots, today);
    const max = takeable(itemLots, needed, today);
    const complete = available >= needed;
    const typed = takes[item.itemId];
    const take = !complete && typed?.max === max ? typed.take : max;
    return [item.itemId, { lots: itemLots, max, take, rows: rowsFor(choices[item.itemId], itemLots, take, today), available, expired: expiredQty(itemLots, today), complete }];
  })), [choices, lots, order, takes, today]);

  if (!order) return <p className="p-6">{message || "กำลังโหลด..."}</p>;
  const open = order.status === "OPEN";
  const editable = open && !order.expired;
  const openItems = order.items.filter((item) => !isDispensed(item));
  const dispensedItems = order.items.filter(isDispensed);
  const pendingItems = order.items.filter(isPending);
  const neededCount = dispensedItems.length + openItems.filter((item) => Number(item.requiredQty) > 0).length;
  const isEarlier = (item: Item) => !item.edited && (!item.countedAt || bangkokToday(new Date(item.countedAt)) !== today);
  const isHeld = (item: Item) => isEarlier(item) && !useOldCount[item.itemId];
  const readyItems = pendingItems.filter((item) => plans.get(item.itemId)!.take > 0 && !isHeld(item));
  const heldCount = pendingItems.filter(isHeld).length;
  const wrongCount = readyItems.filter((item) => { const plan = plans.get(item.itemId)!; return checkRows(plan.rows, plan.lots, plan.take, today); }).length;

  const editedItems = openItems.filter((item) => item.edited);
  const setCounted = (itemId: string, countedQty: number | "") => setOrder({
    ...order,
    items: order.items.map((x) => x.itemId === itemId ? { ...x, edited: true, countedQty, requiredQty: countedQty === "" ? x.requiredQty : Math.max(Number(x.weeklyTarget) - countedQty, 0) } : x),
  });

  const handleConfirm = async () => {
    if (today !== bangkokToday()) {
      setToday(bangkokToday());
      setUseOldCount({});
      setMessage("ขึ้นวันใหม่แล้ว กรุณาตรวจรายการแล้วกดยืนยันอีกครั้ง");
      return;
    }
    setBusy(true);
    const outcome: RefillOutcome = { workOrderId: id, dispensed: [], problems: [] };
    const complete = readyItems;
    // Same day, same device as the count, or no timing at all.
    const timing = user && !complete.some(isEarlier) ? countRunTiming(user.username, today) : undefined;
    pendingItems.filter((item) => !plans.get(item.itemId)!.take).forEach((item) => {
      const available = plans.get(item.itemId)?.available || 0;
      outcome.problems.push({ itemId: item.itemId, name: item.name, kind: available ? "PARTIAL_STOCK" : "NO_STOCK", requiredQty: Number(item.requiredQty), available });
    });
    // With nothing waiting (e.g. only deactivated items left) an empty confirm closes the order.
    if (complete.length || !pendingItems.length) {
      try {
        const res = await apiClient.confirmCountWorkOrder(id, complete.flatMap((item) => plans.get(item.itemId)!.rows.map((row) => ({ itemId: item.itemId, ...row }))), timing);
        outcome.dispensed = res.dispensed;
        if (user && timing && res.dispensed.length) countRunFinished(user.username, today);
        outcome.problems.push(...problemsFromFailures(res.failed));
        setMessage(res.message);
      } catch (error: unknown) {
        outcome.problems.push(...problemsFromError(error));
      }
    }
    setResult([outcome]);
    await reload().catch(() => undefined);
    setBusy(false);
  };

  const applyLots = (item: Item, next: RefillLot[], foundId: number | null) => {
    const key = item.itemId.toLowerCase();
    const itemLots = next.map((lot) => ({ ...lot, itemId: item.itemId, expDate: lot.expDate ?? "", receivedOn: lot.receivedOn ?? "" }));
    setLots((current) => [...(current as Array<Lot & { itemId?: string }>).filter((lot) => lot.itemId?.toLowerCase() !== key), ...itemLots]);
    if (foundId === null) return;
    const take = takeable(itemLots, Number(item.requiredQty), today);
    setTakes((current) => ({ ...current, [item.itemId]: { max: take, take } }));
    setChoices((current) => ({ ...current, [item.itemId]: { needed: take, rows: rowsStartingWith(foundId, itemLots, take, today) } }));
  };

  const handleCancel = async () => {
    const agreed = await confirm({
      title: "ยกเลิกใบงานนี้?",
      description: dispensedItems.length
        ? `เบิกไปแล้ว ${dispensedItems.length} จาก ${neededCount} รายการ ของที่เบิกแล้วจะไม่คืนเข้าคลัง ส่วนที่เหลือจะเบิกจากใบนี้ไม่ได้อีก`
        : "ยังไม่ได้เบิกรายการใด หลังยกเลิกจะเบิกจากใบนี้ไม่ได้อีก",
      confirmLabel: "ยกเลิกใบงาน",
      cancelLabel: "ไม่ยกเลิก",
      destructive: true,
    });
    if (!agreed) return;
    setBusy(true);
    try {
      await apiClient.cancelCountWorkOrder(id);
      setMessage("ยกเลิกใบงานแล้ว");
      await reload().catch(() => undefined);
    } catch (error: unknown) {
      setMessage(parseApiError(error, "ยกเลิกใบงานไม่สำเร็จ").message);
    } finally {
      setBusy(false);
    }
  };

  const renderStatus = (item: Item) => {
    if (item.isActive === false) return <b className="rounded-full bg-gray-100 px-3 py-1 text-sm text-gray-600">ปิดใช้งานแล้ว · ไม่ต้องเบิก</b>;
    if (Number(item.requiredQty) <= 0) return <b className="text-sm text-gray-500">ไม่ต้องเบิก</b>;
    const plan = plans.get(item.itemId);
    const stock = !editable ? null : plan?.complete
      ? <span className="rounded-full bg-ok-bg px-2.5 py-1 text-xs font-medium text-ok">Lot ครบ</span>
      : <span className="rounded-full bg-warn-bg px-2.5 py-1 text-xs font-medium text-warn">{plan?.available ? `คลังมี ${plan.available} จาก ${item.requiredQty}` : "ไม่มีของในคลัง"}</span>;
    return <span className="flex items-center gap-2"><b className="text-blue-700">ต้องเบิก {item.requiredQty} {item.unit}</b>{stock}</span>;
  };

  return <section className="mx-auto max-w-5xl space-y-5">
    <div><h1 className="text-2xl font-black">ใบงาน: {order.jobType || "ทุกหน่วยงาน"}</h1><p className="text-sm text-gray-500">สถานะ {countOrderState({ ...order, dispensedCount: dispensedItems.length, neededCount }).label} · Lot ที่แสดงเป็นยอดสดจากคลังกลาง</p></div>
    {order.expired && <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-800">ใบงานของสัปดาห์ก่อน ดูได้อย่างเดียว กรุณา<Link href="/count" className="underline underline-offset-4">นับใหม่</Link></p>}
    {message && <p className="rounded-xl bg-amber-50 p-3 font-bold text-amber-800">{message}</p>}
    <div className="space-y-3">{openItems.map((item) => <article key={item.itemId} className="rounded-2xl border bg-white p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="font-black">{item.name}</p><p className="text-xs text-gray-500">เป้าหมาย {item.weeklyTarget} {item.unit} · revision {item.revision}</p></div><div className="font-bold"><p className="mb-1 text-sm">นับได้</p><CountEntryControl itemId={item.itemId} name={item.name} unit={item.unit} target={Number(item.weeklyTarget)} actual={item.countedQty === "" ? "" : Number(item.countedQty)} disabled={!editable || busy || item.isActive === false} onChange={(value) => setCounted(item.itemId, value)} onEnter={() => undefined} /></div>{renderStatus(item)}</div>
      {editable && isPending(item) && (() => {
        const plan = plans.get(item.itemId)!;
        return <>
          {isEarlier(item) && <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-800">
            <span>นับเมื่อ {formatDateTime(item.countedAt || undefined)}{isHeld(item) ? " แก้ยอดนับให้เป็นปัจจุบัน หรือ" : " · ใช้ยอดเดิม"}</span>
            {isHeld(item) && <button type="button" onClick={() => setUseOldCount((current) => ({ ...current, [item.itemId]: true }))} className="min-h-11 rounded-[10px] border border-amber-300 bg-white px-4">ใช้ยอดเดิม</button>}
          </div>}
          {!plan.complete && plan.max > 0 && !isHeld(item) && <ShortRefillAmount itemName={item.name} unit={item.unit} needed={Number(item.requiredQty)} max={plan.max} take={plan.take} disabled={busy} onChange={(take) => setTakes((current) => ({ ...current, [item.itemId]: { max: plan.max, take } }))} />}
          {plan.take > 0 && !isHeld(item) && <RefillLotPicker itemName={item.name} unit={item.unit} lots={plan.lots} needed={plan.take} rows={plan.rows} today={today} disabled={busy} onChange={(rows) => setChoices((current) => ({ ...current, [item.itemId]: { needed: plan.take, rows } }))} />}
          {!isHeld(item) && <FoundLotForm itemId={item.itemId} itemName={item.name} unit={item.unit} lots={plan.lots} disabled={busy} onLots={(next, foundId) => applyLots(item, next, foundId)} />}
          {plan.expired > 0 && <p className="mt-2 text-xs font-medium text-warn">มี Lot หมดอายุ {plan.expired} {item.unit} ไม่นำมาเบิก</p>}
        </>;
      })()}
      </article>)}</div>
    {editable && editedItems.length > 0 && <p className="text-sm font-bold text-amber-800">แก้ยอดนับ {editedItems.length} รายการแล้ว กด “บันทึกยอดแก้ไข” ก่อนยืนยันเบิก</p>}
    {editable && wrongCount > 0 && <p role="alert" className="font-bold text-crit">แก้ Lot อีก {wrongCount} รายการก่อนยืนยัน</p>}
    {editable && heldCount > 0 && <p className="text-sm font-bold text-amber-800">{heldCount} รายการนับไว้วันก่อน จะไม่เบิกจนกว่าจะแก้ยอดหรือกด “ใช้ยอดเดิม”</p>}
    {open && <div className="flex flex-wrap gap-3">
      {editable && <>
      <button disabled={busy || !editedItems.length || editedItems.some((x) => x.countedQty === "")} onClick={() => apiClient.updateCountWorkOrder(id, editedItems.map((x) => ({ itemId: x.itemId, countedQty: Number(x.countedQty) }))).then(() => { setMessage("บันทึก revision แล้ว"); reload(); }).catch((e) => setMessage(e.response?.data?.error || "บันทึกไม่สำเร็จ"))} className="rounded-xl border px-5 py-3 font-bold disabled:opacity-50">บันทึกยอดแก้ไข</button>
      <button disabled={busy || editedItems.length > 0 || wrongCount > 0 || (pendingItems.length > 0 && !readyItems.length)} onClick={handleConfirm} className="rounded-xl bg-ink px-5 py-3 font-bold text-white disabled:opacity-50">{busy ? "กำลังเบิก..." : pendingItems.length ? `ยืนยันเบิก ${readyItems.length} รายการ` : "ปิดใบงาน"}</button>
      <button disabled={busy} onClick={() => reload().then(() => setMessage("โหลด Lot ล่าสุดแล้ว")).catch((e) => setMessage(e.response?.data?.error || "โหลดใบงานไม่สำเร็จ"))} className="rounded-xl border px-5 py-3 font-bold disabled:opacity-50">โหลด Lot ล่าสุด</button>
      </>}
      <button disabled={busy} onClick={handleCancel} className="rounded-xl border border-red-200 px-5 py-3 font-bold text-red-700 disabled:opacity-50">ยกเลิกใบงาน</button>
    </div>}
    {dispensedItems.length > 0 && <details className="rounded-2xl border bg-white p-4">
      <summary className="cursor-pointer font-black">เบิกแล้ว ({dispensedItems.length} รายการ)</summary>
      <div className="mt-3 space-y-2">{dispensedItems.map((item) => <div key={item.itemId} className="rounded-xl bg-gray-50 p-3"><p className="font-bold">{item.name}{missing(item) > 0 && <span className="ml-2 text-sm font-medium text-warn">เบิกได้ไม่ครบ ขาด {missing(item)} {item.unit}</span>}</p>{item.allocations!.map((allocation) => <p key={allocation.inventoryId} className="text-xs text-gray-600">Lot {allocation.lotNo || allocation.inventoryId} · {allocation.qty} {item.unit} · {formatDateTime(allocation.createdAt)}</p>)}</div>)}</div>
    </details>}
    <CountRefillResult outcomes={result} onClose={() => setResult(null)} showOrderLinks={false} />
  </section>;
}
