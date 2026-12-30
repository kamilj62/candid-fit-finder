import { isRecord, isUuid, jsonResponse } from "./http.ts";

export type AccountRequestContext = {
  userId: string;
  email: string;
  accessToken: string;
  authTime: number | null;
  supabaseUrl: string;
  publicKey: string;
  serviceKey: string | null;
};

export function accountCors(req: Request): Headers | null {
  const headers = new Headers({
    Vary: "Origin",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const origin = req.headers.get("origin");
  if (!origin) return headers;
  const allowed = (Deno.env.get("ALLOWED_ORIGINS") ??
    "http://localhost:8080,http://127.0.0.1:8080")
    .split(",").map((value) => value.trim()).filter(Boolean);
  if (!allowed.includes(origin)) return null;
  headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "authorization, x-client-info, apikey, content-type",
  );
  headers.set("Access-Control-Expose-Headers", "Retry-After");
  return headers;
}

export async function authenticateAccountRequest(
  req: Request,
  requireServiceKey = false,
): Promise<AccountRequestContext | Response> {
  const authorization = req.headers.get("authorization");
  if (!authorization || !/^Bearer\s+[^\s]+$/i.test(authorization)) {
    return jsonResponse({ error: "Sign in required" }, 401);
  }
  const accessToken = authorization.replace(/^Bearer\s+/i, "");
  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.replace(/\/$/, "");
  const publicKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ||
    Deno.env.get("SUPABASE_ANON_KEY");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || null;
  if (!supabaseUrl || !publicKey || (requireServiceKey && !serviceKey)) {
    return jsonResponse({ error: "Account service is unavailable" }, 503);
  }

  let response: Response;
  try {
    response = await fetch(`${supabaseUrl}/auth/v1/user`, {
      headers: { apikey: publicKey, authorization },
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    return jsonResponse(
      { error: "Account authentication is unavailable" },
      503,
    );
  }
  if ([400, 401, 403, 422].includes(response.status)) {
    return jsonResponse({ error: "Sign in required" }, 401);
  }
  if (!response.ok) {
    return jsonResponse(
      { error: "Account authentication is unavailable" },
      503,
    );
  }
  const user: unknown = await response.json();
  if (
    !isRecord(user) || !isUuid(user.id) || user.role !== "authenticated" ||
    user.is_anonymous === true || typeof user.email !== "string"
  ) {
    return jsonResponse({ error: "Sign in required" }, 401);
  }
  return {
    userId: user.id,
    email: user.email,
    accessToken,
    authTime: readAuthTime(accessToken),
    supabaseUrl,
    publicKey,
    serviceKey,
  };
}

export async function readJsonBody(
  req: Request,
  maxBytes: number,
): Promise<Record<string, unknown> | null> {
  if (!req.body) return {};
  const reader = req.body.getReader();
  let bytes = 0;
  let text = "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
    if (!text.trim()) return {};
    const parsed: unknown = JSON.parse(text + decoder.decode());
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function bearerHeaders(
  context: AccountRequestContext,
): Record<string, string> {
  return {
    apikey: context.publicKey,
    authorization: `Bearer ${context.accessToken}`,
  };
}

export function serviceHeaders(
  context: AccountRequestContext,
): Record<string, string> {
  if (!context.serviceKey) {
    throw new Error("Server account administration is unavailable");
  }
  return {
    apikey: context.serviceKey,
    authorization: `Bearer ${context.serviceKey}`,
  };
}

export function isRecentAuthentication(
  context: AccountRequestContext,
  maximumAgeSeconds = 600,
): boolean {
  if (context.authTime === null) return false;
  const age = Math.floor(Date.now() / 1000) - context.authTime;
  return age >= 0 && age <= maximumAgeSeconds;
}

function readAuthTime(token: string): number | null {
  try {
    const payload = token.split(".")[1];
    if (!payload) return null;
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(
      Math.ceil(payload.length / 4) * 4,
      "=",
    );
    const claims: unknown = JSON.parse(atob(normalized));
    return isRecord(claims) && typeof claims.auth_time === "number" &&
        Number.isInteger(claims.auth_time)
      ? claims.auth_time
      : null;
  } catch {
    return null;
  }
}
