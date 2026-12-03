export async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
    credentials: "same-origin",
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let details: unknown = null;
    try {
      const body = (await response.json()) as {
        error?: { message?: string; details?: unknown };
      };
      if (body.error?.message) message = body.error.message;
      details = body.error?.details ?? null;
    } catch {
      // Non-JSON error body.
    }
    const error = new Error(message) as Error & { status?: number; details?: unknown };
    error.status = response.status;
    error.details = details;
    throw error;
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}
