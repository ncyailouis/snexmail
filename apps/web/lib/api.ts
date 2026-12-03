import {
  ERROR_CODES,
  apiError,
  getClientIp,
  readJsonBody,
  type SessionUser,
} from "@mail/shared";
import type { z } from "zod";
import { readSession } from "./session";

/**
 * Route-handler plumbing: JSON parsing, validation, errors and a same-origin
 * check for state-changing requests.
 */

export interface RouteContext {
  params: Promise<Record<string, string>>;
}

export type ApiHandler<C = RouteContext> = (request: Request, context: C) => Promise<Response>;

/** Wraps a handler so an unexpected exception becomes a clean 500. */
export function withApi<C = RouteContext>(handler: ApiHandler<C>): ApiHandler<C> {
  return async (request, context) => {
    try {
      return await handler(request, context);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "api.unhandled",
          method: request.method,
          path: new URL(request.url).pathname,
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      return apiError({
        code: ERROR_CODES.internal,
        message: "Something went wrong while processing the request.",
      });
    }
  };
}

export class ApiProblem extends Error {
  readonly response: Response;
  constructor(response: Response) {
    super("API problem");
    this.response = response;
  }
}

/** Returns the signed-in user or a ready-made 401 response. */
export async function requireApiUser(): Promise<SessionUser | Response> {
  const session = await readSession();
  if (!session) {
    return apiError({ code: ERROR_CODES.unauthorized, message: "Sign in to continue." });
  }
  if (!session.user.emailVerified) {
    return apiError({
      code: ERROR_CODES.forbidden,
      message: "This account has not been activated. Contact your administrator.",
    });
  }
  return session.user;
}

export function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

/** Platform-level administrator guard (distinct from mailbox roles). */
export async function requirePlatformAdmin(): Promise<SessionUser | Response> {
  const user = await requireApiUser();
  if (isResponse(user)) return user;
  if (user.role !== "admin") {
    return forbidden("Administrator access is required.");
  }
  return user;
}

/** Rejects cross-site writes even if a cookie were sent by a browser. */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const expectedHost = request.headers.get("host");
    return new URL(origin).host === expectedHost;
  } catch {
    return false;
  }
}

export async function requireJsonSameOrigin(request: Request): Promise<Response | null> {
  if (!isSameOrigin(request)) {
    return apiError({ code: ERROR_CODES.forbidden, message: "Cross-site request rejected." });
  }
  return null;
}

export type ParseResult<T> = { ok: true; data: T } | { ok: false; response: Response };

export async function parseJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes = 1024 * 1024,
): Promise<ParseResult<T>> {
  const body = await readJsonBody(request, maxBytes);
  if (!body.ok) return body;

  const parsed = schema.safeParse(body.value);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError({
        code: ERROR_CODES.unprocessable,
        message: "The request body is invalid.",
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      }),
    };
  }
  return { ok: true, data: parsed.data };
}

export function parseQuery<T>(url: URL, schema: z.ZodType<T>): ParseResult<T> {
  const values: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (!(key in values)) values[key] = value;
  }
  const parsed = schema.safeParse(values);
  if (!parsed.success) {
    return {
      ok: false,
      response: apiError({
        code: ERROR_CODES.badRequest,
        message: "The query string is invalid.",
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      }),
    };
  }
  return { ok: true, data: parsed.data };
}

export function requestMeta(request: Request): { ip: string | null; userAgent: string | null } {
  return {
    ip: getClientIp(request.headers),
    userAgent: request.headers.get("user-agent")?.slice(0, 500) ?? null,
  };
}

export function notFound(message = "Not found."): Response {
  return apiError({ code: ERROR_CODES.notFound, message });
}

export function forbidden(message = "You do not have permission to do that."): Response {
  return apiError({ code: ERROR_CODES.forbidden, message });
}
