import { NextResponse } from "next/server";
import { apiError, toApiError } from "@/lib/api-response";
import { getAuthenticatedUser } from "@/lib/auth-utils";
import { listRecentlyCountedItems } from "@/lib/count-work-orders";
import { getRequestId } from "@/lib/request-observability";
import { getDepartmentScope } from "@/lib/scoped-db";

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    const user = await getAuthenticatedUser(request);
    if (!user) return apiError("AUTH_REQUIRED", { requestId });
    const scope = await getDepartmentScope(user);
    const response = NextResponse.json(await listRecentlyCountedItems(user, scope));
    response.headers.set("x-request-id", requestId);
    return response;
  } catch (error) {
    return toApiError(error, requestId).response;
  }
}
