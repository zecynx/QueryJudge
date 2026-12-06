export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(`API error ${status}: ${code}`);
    this.name = "ApiError";
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const versioned =
    path === "/api" ? "/v1" : path.startsWith("/api/") ? `/v1/${path.slice("/api/".length)}` : path;
  const res = await fetch(versioned, {
    credentials: "same-origin",
    ...options,
  });

  if (!res.ok) {
    let code = "unknown";
    try {
      const body = (await res.json()) as { error?: string };
      if (typeof body.error === "string") {
        code = body.error;
      }
    } catch {
      // Non-JSON error body; keep the fallback code.
    }
    throw new ApiError(res.status, code);
  }

  // 204 No Content (e.g. DELETE) has no body to parse.
  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}
