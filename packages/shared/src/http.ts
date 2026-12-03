/**
 * Small HTTP helpers shared by route handlers and the outbound worker.
 * They never leak internal error text to clients unless explicitly marked safe.
 */

export const ERROR_CODES = {
  badRequest: "bad_request",
  unauthorized: "unauthorized",
  forbidden: "forbidden",
  notFound: "not_found",
  conflict: "conflict",
  payloadTooLarge: "payload_too_large",
  rateLimited: "rate_limited",
  unprocessable: "unprocessable",
  upstream: "upstream_error",
  internal: "internal_error",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  unprocessable: 422,
  upstream_error: 502,
  internal_error: 500,
};

export interface ApiErrorInit {
  code: ErrorCode;
  message: string;
  details?: unknown;
  status?: number;
  headers?: Record<string, string>;
}

export function apiError(init: ApiErrorInit): Response {
  const status = init.status ?? STATUS_BY_CODE[init.code];
  return Response.json(
    { error: { code: init.code, message: init.message, ...(init.details === undefined ? {} : { details: init.details }) } },
    { status, headers: { "cache-control": "no-store", ...init.headers } },
  );
}

export function jsonOk<T>(data: T, init?: { status?: number; headers?: Record<string, string> }): Response {
  return Response.json(data, {
    status: init?.status ?? 200,
    headers: { "cache-control": "no-store", ...init?.headers },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

export interface ParsedBody<T> {
  ok: true;
  value: T;
}

export interface ParsedBodyFailure {
  ok: false;
  response: Response;
}

/** Parse a JSON request body with a hard size ceiling (default 1 MiB). */
export async function readJsonBody(
  request: Request,
  maxBytes = 1024 * 1024,
): Promise<ParsedBody<unknown> | ParsedBodyFailure> {
  const contentLength = request.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    return {
      ok: false,
      response: apiError({ code: ERROR_CODES.payloadTooLarge, message: "Request body is too large." }),
    };
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return {
      ok: false,
      response: apiError({
        code: ERROR_CODES.badRequest,
        message: "Content-Type must be application/json.",
      }),
    };
  }

  const text = await request.text();
  if (text.length > maxBytes) {
    return {
      ok: false,
      response: apiError({ code: ERROR_CODES.payloadTooLarge, message: "Request body is too large." }),
    };
  }

  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return {
      ok: false,
      response: apiError({ code: ERROR_CODES.badRequest, message: "Malformed JSON body." }),
    };
  }
}

export function getClientIp(headers: Headers): string | null {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]?.trim() ?? null;
  return headers.get("cf-connecting-ip") ?? headers.get("x-real-ip") ?? null;
}

/** Constant-time string comparison for signatures and tokens. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  }
  return diff === 0;
}

export function bytesToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
