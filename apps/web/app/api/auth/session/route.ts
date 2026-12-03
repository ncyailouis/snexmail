import { ERROR_CODES, apiError, jsonOk } from "@mail/shared";
import { readSession } from "@/lib/session";
import { withApi } from "@/lib/api";

export const dynamic = "force-dynamic";

export const GET = withApi(async () => {
  const session = await readSession();
  if (!session) {
    return apiError({ code: ERROR_CODES.unauthorized, message: "Not signed in." });
  }
  return jsonOk({ user: session.user });
});
