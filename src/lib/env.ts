export interface SpacePublicEnv {
  supabaseUrl: string;
  supabaseAnonKey: string;
  renderApiUrl: string;
  vercelProxyEnabled: boolean;
  isBrowser: boolean;
  isVercelHost: boolean;
}

export function getPublicEnv(): SpacePublicEnv {
  const metaEnv: Record<string, string | undefined> =
    typeof import.meta !== "undefined" && (import.meta as unknown as { env?: Record<string, string | undefined> }).env
      ? ((import.meta as unknown as { env: Record<string, string | undefined> }).env)
      : {};

  const renderApiUrl = (metaEnv.VITE_RENDER_API_URL || "").trim().replace(/\/+$/, "");
  const supabaseUrl = (metaEnv.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const supabaseAnonKey = (metaEnv.VITE_SUPABASE_ANON_KEY || "").trim();
  const proxyFlag = (metaEnv.VITE_VERCEL_PROXY_ENABLED || "").trim().toLowerCase();
  const isBrowser = typeof window !== "undefined";
  const isVercelHost = isBrowser && /\.vercel\.app$/i.test(window.location.hostname);

  return {
    supabaseUrl,
    supabaseAnonKey,
    renderApiUrl,
    vercelProxyEnabled: proxyFlag === "1" || proxyFlag === "true",
    isBrowser,
    isVercelHost,
  };
}
