import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-response";
import { trackRoute } from "@/lib/app-events";
import { getAuthenticatedUser, roleHasMenu } from "@/lib/auth-utils";
import { saveFoundLot, type FoundLot } from "@/lib/found-lot";
import { getDepartmentScope } from "@/lib/scoped-db";

/** Adds a lot found on the shelf while dispensing. Same permission as the central count, which can also add lots. */
export const POST = trackRoute({ action: "count.found_lot" }, async (request: Request, ctx) => {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId: ctx.requestId });
    ctx.user = user;
    if (user.role === "Vendor" || !await roleHasMenu(user.role, "count_central")) return apiError("FORBIDDEN", { requestId: ctx.requestId });
    const scope = await getDepartmentScope(user);
    const input = await request.json() as FoundLot;
    const result = await saveFoundLot(user, input, scope);
    ctx.details = { itemId: input?.itemId, lotNo: input?.lotNo, qty: input?.qty, fromInventoryId: input?.fromInventoryId ?? null, status: result.status };
    return NextResponse.json(result);
  } catch (error) {
    return ctx.fail(error);
  }
});
