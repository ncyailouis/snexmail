import { jsonOk } from "@mail/shared";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return jsonOk({ status: "ok", service: "web", time: new Date().toISOString() });
}
