import { Hono } from "hono";
import type { Env } from "../index";
import { getSessionIdFromCookie, validateSession } from "../auth/session";
import { getClientIp } from "../auth/rateLimit";

interface RunPayload {
  language?: unknown;
  userCode?: unknown;
  testCode?: unknown;
}

const HEALTH_CACHE_TTL_MS = 15_000;
const HEALTH_RL_WINDOW_MS = 60_000;
const HEALTH_RL_MAX_REQUESTS = 20;

let healthCache: {
  payload: { status: string; supportedLanguages: string[] };
  httpStatus: 200 | 502;
  expiresAt: number;
} | null = null;

const healthRateMap = new Map<string, { count: number; resetAt: number }>();

function checkHealthRateLimit(ip: string): { allowed: boolean; retryAfter: number } {
  const now = Date.now();
  // Periodic cleanup if map grows large
  if (healthRateMap.size > 1000) {
    for (const [k, v] of healthRateMap) {
      if (v.resetAt <= now) healthRateMap.delete(k);
    }
  }
  const entry = healthRateMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    healthRateMap.set(ip, { count: 1, resetAt: now + HEALTH_RL_WINDOW_MS });
    return { allowed: true, retryAfter: 0 };
  }
  if (entry.count >= HEALTH_RL_MAX_REQUESTS) {
    return {
      allowed: false,
      retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  entry.count += 1;
  return { allowed: true, retryAfter: 0 };
}

const runner = new Hono<{ Bindings: Env }>();

runner.get("/health", async (c) => {
  const ip = getClientIp(c.req.raw) ?? "unknown";
  const rl = checkHealthRateLimit(ip);
  if (!rl.allowed) {
    c.header("Retry-After", String(rl.retryAfter));
    return c.json({ error: "Too many health check requests" }, 429);
  }

  const now = Date.now();
  if (healthCache && healthCache.expiresAt > now) {
    return c.json(healthCache.payload, healthCache.httpStatus);
  }

  const tunnelUrl = c.env.RUNNER_TUNNEL_URL;
  if (!tunnelUrl) {
    return c.json({ status: "unconfigured", supportedLanguages: [] }, 502);
  }

  const upstreamUrl = `${tunnelUrl.replace(/\/+$/, "")}/api/v1/health`;
  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: "GET",
      signal: AbortSignal.timeout(3000),
    });

    if (!upstreamRes.ok) {
      const payload = { status: "unavailable", supportedLanguages: [] };
      healthCache = { payload, httpStatus: 502, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS };
      return c.json(payload, 502);
    }

    const data = (await upstreamRes.json()) as {
      status?: string;
      supportedLanguages?: string[];
    };
    const payload = {
      status: data.status === "ok" ? "ok" : "unavailable",
      supportedLanguages: Array.isArray(data.supportedLanguages) ? data.supportedLanguages : [],
    };
    const httpStatus: 200 | 502 = payload.status === "ok" ? 200 : 502;
    healthCache = { payload, httpStatus, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS };
    return c.json(payload, httpStatus);
  } catch {
    const payload = { status: "unavailable", supportedLanguages: [] };
    healthCache = { payload, httpStatus: 502, expiresAt: Date.now() + HEALTH_CACHE_TTL_MS };
    return c.json(payload, 502);
  }
});

runner.post("/", async (c) => {
  const db = c.env.DB;
  if (!db) {
    return c.json({ error: "Database unavailable" }, 500);
  }

  const sessionId = getSessionIdFromCookie(c);
  if (!sessionId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const user = await validateSession(db, sessionId);
  if (!user) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (user.tier !== "pro") {
    return c.json({ error: "Pro subscription required for remote runner" }, 403);
  }

  let body: RunPayload;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  if (
    !body ||
    typeof body !== "object" ||
    typeof body.language !== "string" ||
    !body.language.trim() ||
    typeof body.userCode !== "string"
  ) {
    return c.json({ error: "Missing or invalid required fields (language, userCode)" }, 400);
  }

  const tunnelUrl = c.env.RUNNER_TUNNEL_URL;
  if (!tunnelUrl) {
    return c.json({ error: "Bad Gateway: Runner tunnel unconfigured" }, 502);
  }

  const upstreamUrl = `${tunnelUrl.replace(/\/+$/, "")}/api/v1/execute`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-User-Id": String(user.id),
  };

  const clientIp = c.req.header("cf-connecting-ip") || c.req.header("x-forwarded-for");
  if (clientIp) {
    headers["X-Forwarded-For"] = clientIp;
  }

  if (c.env.RUNNER_SECRET) {
    headers["X-Runner-Secret"] = c.env.RUNNER_SECRET;
  }

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        language: body.language,
        userCode: body.userCode,
        testCode: typeof body.testCode === "string" ? body.testCode : "",
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (upstreamRes.status === 429) {
      try {
        const data = await upstreamRes.json();
        return c.json(data, 429);
      } catch {
        return c.json(
          { error: "Rate limit exceeded. Please wait a moment before trying again." },
          429,
        );
      }
    }

    if (upstreamRes.status === 504) {
      return c.json({ error: "Gateway Timeout" }, 504);
    }

    if (!upstreamRes.ok) {
      return c.json({ error: "Bad Gateway: Upstream error" }, 502);
    }

    const data = await upstreamRes.json();
    return c.json(data);
  } catch (err: any) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      return c.json({ error: "Gateway Timeout" }, 504);
    }
    return c.json({ error: "Bad Gateway: Connection failed" }, 502);
  }
});

export default runner;
