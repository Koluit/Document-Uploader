import { QueryClient, QueryFunction } from "@tanstack/react-query";

// Required by the server's CSRF check on state-changing requests.
const REQUEST_HEADERS = { "X-Requested-With": "document-uploader" };

export class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterSeconds: number) {
    super(message);
  }
}

async function throwIfResNotOk(res: Response) {
  if (res.ok) return;
  // Access may have been revoked: re-check so the screen updates.
  if (res.status === 403) queryClient.invalidateQueries({ queryKey: ["/api/me"] });
  const body = await res.json().catch(() => null);
  throw new RequestError(
    body?.message || `Request failed (HTTP ${res.status}).`,
    res.status,
    Number(res.headers.get("retry-after")) || 0,
  );
}

export async function apiRequest(
  method: string,
  url: string,
  data?: unknown | undefined,
): Promise<Response> {
  const res = await fetch(url, {
    method,
    headers: data ? { ...REQUEST_HEADERS, "Content-Type": "application/json" } : REQUEST_HEADERS,
    body: data ? JSON.stringify(data) : undefined,
    credentials: "include",
  });

  await throwIfResNotOk(res);
  return res;
}

const getQueryFn: QueryFunction = async ({ queryKey }) => {
  const res = await fetch(queryKey.join("/") as string, { credentials: "include" });
  await throwIfResNotOk(res);
  return await res.json();
};

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn,
      refetchInterval: false,
      refetchOnWindowFocus: false,
      staleTime: 0,
      retry: false,
    },
    mutations: {
      retry: false,
    },
  },
});
