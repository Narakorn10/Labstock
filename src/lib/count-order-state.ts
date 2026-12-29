import type { CountWorkOrderSummary } from "@/lib/api-client";

type OrderState = Pick<CountWorkOrderSummary, "status" | "expired" | "dispensedCount" | "neededCount">;

const GRAY = "bg-gray-100 text-gray-700";

/** Badge of a count work order. A closed order that was partly dispensed says so: "cancelled" alone reads as "nothing was taken". */
export function countOrderState(order: OrderState): { label: string; className: string } {
  if (order.expired) return { label: "หมดรอบ", className: GRAY };
  if (order.status === "OPEN") return { label: "กำลังนับ", className: "bg-warn-bg text-warn" };
  if (order.status === "CONFIRMED") return { label: "เสร็จแล้ว", className: "bg-ok-bg text-ok" };
  return { label: order.dispensedCount > 0 ? `ปิดใบ: เบิกแล้ว ${order.dispensedCount}/${order.neededCount}` : "ยกเลิก", className: GRAY };
}
