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

      // Validation errors carry a list of { path, message } issues. Surface
      // them so a 422 explains which field failed instead of a bare status.
      if (Array.isArray(details)) {
        const issues = details
          .filter(
            (issue): issue is { path?: string; message?: string } =>
              typeof issue === "object" && issue !== null,
          )
          .map((issue) => `${issue.path ? `${issue.path}: ` : ""}${issue.message ?? "invalid"}`)
          .slice(0, 5);
        if (issues.length > 0) message = `${message} ${issues.join("; ")}`;
      }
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
