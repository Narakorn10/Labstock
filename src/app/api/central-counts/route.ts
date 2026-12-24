import { NextResponse } from "next/server";
import { apiError, toApiError } from "@/lib/api-response";
import { trackRoute } from "@/lib/app-events";
import { getAuthenticatedUser, roleHasMenu, type AuthenticatedUser } from "@/lib/auth-utils";
import { centralCountReady, getCentralCountState, saveCentralCounts, type CentralEntry } from "@/lib/central-count-store";
import { getRequestId } from "@/lib/request-observability";
import { getDepartmentScope } from "@/lib/scoped-db";

const MAX_ENTRIES = 500;

const mayCount = async (user: AuthenticatedUser) => user.role !== "Vendor" && await roleHasMenu(user.role, "count_central");

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId });
    if (!await mayCount(user)) return apiError("FORBIDDEN", { requestId });
    const response = NextResponse.json(await getCentralCountState(await getDepartmentScope(user)));
    response.headers.set("x-request-id", requestId);
    return response;
  } catch (error) {
    return toApiError(error, requestId).response;
  }
}

export const POST = trackRoute({ action: "central_count.save" }, async (request: Request, ctx) => {
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId: ctx.requestId });
    ctx.user = user;
    if (!await mayCount(user)) return apiError("FORBIDDEN", { requestId: ctx.requestId });
    const scope = await getDepartmentScope(user);
    const body = await request.json() as { entries?: CentralEntry[] };
    const entries = Array.isArray(body.entries) ? body.entries : [];
    ctx.details = { count: entries.length };
    if (!entries.length || entries.length > MAX_ENTRIES) return NextResponse.json({ error: "ไม่มีรายการที่จะบันทึก หรือมากเกินไป" }, { status: 400 });
    if (!await centralCountReady()) return NextResponse.json({ error: "ยังไม่เปิดใช้การนับคลังกลาง (รอปรับฐานข้อมูล)" }, { status: 503 });
    return NextResponse.json(await saveCentralCounts(user, entries, scope));
  } catch (error) {
    return ctx.fail(error);
  }
});
