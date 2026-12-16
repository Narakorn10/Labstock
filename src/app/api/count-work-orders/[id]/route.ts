import { NextResponse } from "next/server";
import { trackRoute } from "@/lib/app-events";
import { apiError, toApiError } from "@/lib/api-response";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { getRequestId } from "@/lib/request-observability";
import { cancelCountWorkOrder, getCountWorkOrder, saveCountWorkOrder } from "@/lib/count-work-orders";
import { getDepartmentScope } from "@/lib/scoped-db";

const parseId = (value: string) => Number(value);

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const requestId = getRequestId(request);
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId });
    const scope = await getDepartmentScope(user);
    const order = await getCountWorkOrder(user, parseId((await params).id), scope);
    if (!order) return apiError("COUNT_ORDER_NOT_FOUND", { requestId });
    const response = NextResponse.json(order);
    response.headers.set("x-request-id", requestId);
    return response;
  } catch (error) { return toApiError(error, requestId).response; }
}

export const PATCH = trackRoute<{ params: Promise<{ id: string }> }>({ action: "count.edit" }, async (request: Request, ctx, { params }) => {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId: ctx.requestId });
    ctx.user = user;
    const id = parseId((await params).id);
    ctx.details = { workOrderId: id };
    // One scope for the whole request: the same department is used to read the order and to save it.
    const scope = await getDepartmentScope(user);
    const existing = await getCountWorkOrder(user, id, scope);
    if (!existing || existing.ownerUsername.toLowerCase() !== user.username.toLowerCase() || existing.status !== "OPEN") return apiError("FORBIDDEN", { requestId: ctx.requestId, message: "แก้ไขได้เฉพาะเจ้าของใบงานที่ยังเปิดอยู่" });
    // Checked before saving: saving would close the old order and open another one.
    if (existing.expired) return apiError("COUNT_ORDER_EXPIRED", { requestId: ctx.requestId });
    const body = await request.json() as { items?: Array<{ itemId?: unknown; countedQty?: unknown }> };
    ctx.details = { workOrderId: id, count: (body.items || []).length, items: body.items };
    const result = await saveCountWorkOrder(user, String(existing.jobType || ""), (body.items || []).map((item) => ({ itemId: String(item.itemId || ""), countedQty: Number(item.countedQty) })), scope);
    if (result.id === null) return apiError("COUNT_NOTHING_TO_DISPENSE", { requestId: ctx.requestId, message: "ทุกรายการในใบงานนี้เบิกไปแล้วในรอบสัปดาห์นี้ ยกเลิกใบงานนี้ได้" });
    if (result.id !== id) return apiError("STOCK_CHANGED", { requestId: ctx.requestId, message: "ใบงานมีการเปลี่ยนแปลงระหว่างบันทึก" });
    return NextResponse.json(result);
  } catch (error) { return ctx.fail(error); }
});

export const DELETE = trackRoute<{ params: Promise<{ id: string }> }>({ action: "count.cancel" }, async (request: Request, ctx, { params }) => {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId: ctx.requestId });
    ctx.user = user;
    const id = parseId((await params).id);
    ctx.details = { workOrderId: id };
    await cancelCountWorkOrder(user, id, await getDepartmentScope(user));
    return NextResponse.json({ success: true });
  } catch (error) { return ctx.fail(error); }
});
