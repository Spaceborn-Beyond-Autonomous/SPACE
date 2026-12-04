import type { WorkerJobEvent } from "../core/types";
import { getPublicEnv } from "./env";
import { getAccessToken } from "./supabaseClient";

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  orgId?: string;
  signal?: AbortSignal;
}

const PERSISTENT_PREFIXES = [
  "/api/projects",
  "/api/workers",
  "/api/git",
  "/api/mcp",
  "/api/a2a",
  "/api/lsp",
  "/api/agents",
  "/api/eda",
  "/api/pcb",
  "/api/robotics",
  "/api/orgs",
  "/api/extensions",
];

function isPersistentBackendRoute(path: string): boolean {
  return PERSISTENT_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export function resolveApiUrl(path: string): string {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const env = getPublicEnv();

  if (env.renderApiUrl && isPersistentBackendRoute(cleanPath)) {
    return `${env.renderApiUrl}${cleanPath}`;
  }

  if (env.vercelProxyEnabled && isPersistentBackendRoute(cleanPath)) {
    return `/api/proxy${cleanPath.replace(/^\/api/, "")}`;
  }

  return cleanPath;
}

export function canUseWebSockets(): boolean {
  const env = getPublicEnv();
  if (!env.isBrowser) return false;
  if (env.renderApiUrl) return true;
  if (env.isVercelHost || env.vercelProxyEnabled) return false;
  return true;
}

export function resolveWsUrl(wsPath: string): string | null {
  if (!canUseWebSockets()) return null;
  const cleanPath = wsPath.startsWith("/") ? wsPath : `/${wsPath}`;
  const env = getPublicEnv();

  if (env.renderApiUrl) {
    const wsBase = env.renderApiUrl.replace(/^https:/i, "wss:").replace(/^http:/i, "ws:");
    return `${wsBase}${cleanPath}`;
  }

  if (typeof window !== "undefined") {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}${cleanPath}`;
  }

  return null;
}

export async function resolveAuthedWsUrl(wsPath: string, orgId?: string): Promise<string | null> {
  const baseWs = resolveWsUrl(wsPath);
  if (!baseWs) return null;

  let token: string | null = null;
  try {
    token = await getAccessToken();
  } catch {
    token = null;
  }

  try {
    const url = new URL(baseWs);
    if (token) {
      url.searchParams.set("token", token);
    }
    if (orgId) {
      url.searchParams.set("orgId", orgId);
    }
    return url.toString();
  } catch {
    return baseWs;
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {}
): Promise<T> {
  const url = resolveApiUrl(path);
  const headers: Record<string, string> = {
    ...(options.headers || {}),
  };

  if (options.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }

  if (options.orgId) {
    headers["X-Space-Org"] = options.orgId;
  }

  try {
    const token = await getAccessToken();
    if (token && !headers.Authorization) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // Offline / local dev mode without Supabase session
  }

  const res = await fetch(url, {
    method: options.method || "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const msg =
      typeof parsed === "object" && parsed !== null && "error" in parsed
        ? String((parsed as { error: unknown }).error)
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }

  return parsed as T;
}

export const apiClient = {
  get: <T = unknown>(path: string, options?: Omit<ApiRequestOptions, "method" | "body">) =>
    apiRequest<T>(path, { ...options, method: "GET" }),
  post: <T = unknown>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, "method" | "body">) =>
    apiRequest<T>(path, { ...options, method: "POST", body }),
  put: <T = unknown>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, "method" | "body">) =>
    apiRequest<T>(path, { ...options, method: "PUT", body }),
  patch: <T = unknown>(path: string, body?: unknown, options?: Omit<ApiRequestOptions, "method" | "body">) =>
    apiRequest<T>(path, { ...options, method: "PATCH", body }),
  del: <T = unknown>(path: string, options?: Omit<ApiRequestOptions, "method" | "body">) =>
    apiRequest<T>(path, { ...options, method: "DELETE" }),
};

/**
 * Subscribes to live job events over WebSocket when available, or falls back
 * automatically to SSE (`GET /api/workers/jobs/:id/stream`) on Vercel serverless.
 */
export function subscribeJobEventsStream(
  jobId: string,
  onEvent: (event: WorkerJobEvent) => void,
  onError?: (err: unknown) => void,
  orgId?: string
): () => void {
  let closed = false;
  let activeWs: WebSocket | null = null;
  let activeEs: EventSource | null = null;

  void (async () => {
    let token: string | null = null;
    try {
      token = await getAccessToken();
    } catch {
      token = null;
    }
    if (closed) return;

    const wsUrl = await resolveAuthedWsUrl(`/ws/workers?jobId=${encodeURIComponent(jobId)}`, orgId);
    if (closed) return;

    if (wsUrl && typeof WebSocket !== "undefined") {
      const ws = new WebSocket(wsUrl);
      activeWs = ws;
      ws.onmessage = (msg) => {
        try {
          onEvent(JSON.parse(String(msg.data)) as WorkerJobEvent);
        } catch {
          // ignore malformed frame
        }
      };
      ws.onerror = (err) => {
        onError?.(err);
      };
      return;
    }

    // SSE fallback when WebSockets are unavailable (e.g., Vercel without VITE_RENDER_API_URL)
    const sseBase = resolveApiUrl(`/api/workers/jobs/${encodeURIComponent(jobId)}/stream`);
    const params = new URLSearchParams();
    if (token) params.set("token", token);
    if (orgId) params.set("orgId", orgId);
    const qs = params.toString();
    const sseUrl = qs ? `${sseBase}${sseBase.includes("?") ? "&" : "?"}${qs}` : sseBase;

    if (typeof EventSource !== "undefined") {
      const es = new EventSource(sseUrl);
      activeEs = es;
      es.onmessage = (msg) => {
        try {
          onEvent(JSON.parse(String(msg.data)) as WorkerJobEvent);
        } catch {
          // ignore
        }
      };
      es.onerror = (err) => {
        onError?.(err);
      };
    }
  })();

  return () => {
    closed = true;
    try {
      activeWs?.close();
    } catch {
      // ignore
    }
    try {
      activeEs?.close();
    } catch {
      // ignore
    }
  };
}
