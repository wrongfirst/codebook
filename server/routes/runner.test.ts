import { describe, it, expect, vi, beforeEach } from "vite-plus/test";
import { Hono } from "hono";
import runner from "./runner";
import type { Env } from "../index";

function createMockD1Database() {
  const users = new Map<string, any>();
  const sessions = new Map<string, any>();

  return {
    prepare(query: string) {
      return {
        bind(...params: any[]) {
          return {
            async first<T = any>(): Promise<T | null> {
              if (query.includes("FROM sessions s") && query.includes("JOIN users u")) {
                const [sessionId, now] = params;
                const session = sessions.get(sessionId);
                if (!session || session.expires_at <= now) return null;
                const user = users.get(session.user_id);
                if (!user) return null;
                return {
                  id: user.id,
                  email: user.email,
                  tier: user.tier,
                  created_at: user.created_at,
                  updated_at: user.updated_at,
                } as T;
              }
              return null;
            },
            async run() {
              if (query.includes("INSERT INTO users")) {
                const [id, email, tier, created_at, updated_at] = params;
                users.set(id, { id, email, tier, created_at, updated_at });
              } else if (query.includes("INSERT INTO sessions")) {
                const [id, user_id, expires_at] = params;
                sessions.set(id, { id, user_id, expires_at });
              }
              return { success: true };
            },
          };
        },
      };
    },
  };
}

describe("POST /api/run endpoint", () => {
  let db: any;
  let app: Hono<{ Bindings: Env }>;

  beforeEach(() => {
    vi.restoreAllMocks();
    db = createMockD1Database();
    app = new Hono<{ Bindings: Env }>();
    app.route("/api/run", runner);
  });

  const mockEnv = (overrides?: Partial<Env>): Env => ({
    DB: db,
    RESEND_API_KEY: "test-resend",
    RUNNER_TUNNEL_URL: "https://runner-tunnel.example.com",
    RUNNER_SECRET: "test-runner-secret-key",
    ...overrides,
  });

  // 1. Unauthenticated requests
  it("returns 401 Unauthorized when session cookie is missing", async () => {
    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          language: "python",
          userCode: "print(42)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(401);
    const body = (await res.json()) as any;
    expect(body.error).toBe("Unauthorized");
  });

  it("returns 401 Unauthorized when session is invalid or expired", async () => {
    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: "session=invalid-session-token",
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(42)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(401);
    const body = (await res.json()) as any;
    expect(body.error).toBe("Unauthorized");
  });

  // 2. Free tier authorization rejection
  it("returns 403 Forbidden when user is on free tier", async () => {
    const userId = "usr_free_123";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "free@example.com", "free", now, now)
      .run();

    const sessionId = "sess_free_valid";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(42)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body.error).toBe("Pro subscription required for remote runner");
  });

  // 3. Payload validation
  it("returns 400 Bad Request when JSON is malformed", async () => {
    const userId = "usr_pro_badjson";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "badjson@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_badjson";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: "invalid-json{{{",
      },
      mockEnv(),
    );

    expect(res.status).toBe(400);
  });

  it("returns 400 Bad Request when language or userCode is missing/invalid", async () => {
    const userId = "usr_pro_missing";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "missing@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_missing";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "",
          testCode: "test()",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(400);
  });

  // 4. Authorized Pro tier users & successful upstream forwarding
  it("forwards authorized Pro user request to upstream runner with X-Runner-Secret, X-User-Id, and X-Forwarded-For", async () => {
    const userId = "usr_pro_valid";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "pro@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_valid";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: any = null;

    globalThis.fetch = vi
      .fn()
      .mockImplementation(async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = url.toString();
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        capturedBody = JSON.parse(init?.body as string);

        return new Response(
          JSON.stringify({
            success: true,
            output: "Test passed: test 42\nALL TESTS PASSED!",
            error: null,
            durationMs: 45,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      });

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": "203.0.113.195",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "def solution():\n    return 42",
          testCode: "Tests.equal_check('test 42', 42, solution())",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(200);
    expect(capturedUrl).toBe("https://runner-tunnel.example.com/api/v1/execute");
    expect(capturedHeaders["X-Runner-Secret"]).toBe("test-runner-secret-key");
    expect(capturedHeaders["X-User-Id"]).toBe(userId);
    expect(capturedHeaders["X-Forwarded-For"]).toBe("203.0.113.195");
    expect(capturedHeaders["Content-Type"]).toBe("application/json");
    expect(capturedBody).toEqual({
      language: "python",
      userCode: "def solution():\n    return 42",
      testCode: "Tests.equal_check('test 42', 42, solution())",
    });

    const data = (await res.json()) as any;
    expect(data).toEqual({
      success: true,
      output: "Test passed: test 42\nALL TESTS PASSED!",
      error: null,
      durationMs: 45,
    });
  });

  it("relays runner compilation/runtime error responses cleanly with HTTP 200", async () => {
    const userId = "usr_pro_exec_err";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "pro_err@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_err";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          success: false,
          output: "",
          error: "SyntaxError: unexpected EOF while parsing",
          durationMs: 12,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "def broken(",
          testCode: "",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(200);
    const data = (await res.json()) as any;
    expect(data).toEqual({
      success: false,
      output: "",
      error: "SyntaxError: unexpected EOF while parsing",
      durationMs: 12,
    });
  });

  it("relays HTTP 429 Too Many Requests cleanly from upstream runner", async () => {
    const userId = "usr_pro_429";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "pro_429@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_429";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "Rate limit exceeded. Please wait a moment before trying again.",
        }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "Retry-After": "1",
          },
        },
      ),
    );

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(1)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(429);
    const data = (await res.json()) as any;
    expect(data.error).toBe("Rate limit exceeded. Please wait a moment before trying again.");
  });

  // 5. Upstream errors & gateway failures
  it("returns 502 Bad Gateway when RUNNER_TUNNEL_URL is not configured", async () => {
    const userId = "usr_pro_nounset";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "nounset@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_nounset";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(1)",
        }),
      },
      mockEnv({ RUNNER_TUNNEL_URL: undefined }),
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as any;
    expect(body.error).toContain("Bad Gateway");
  });

  it("returns 502 Bad Gateway when network connection to upstream runner fails", async () => {
    const userId = "usr_pro_netfail";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "netfail@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_netfail";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    globalThis.fetch = vi.fn().mockRejectedValue(new Error("fetch failed: ECONNREFUSED"));

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(1)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as any;
    expect(body.error).toContain("Bad Gateway");
  });

  it("returns 502 Bad Gateway when upstream runner returns HTTP 500/502/503", async () => {
    const userId = "usr_pro_up500";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "up500@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_up500";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Internal Server Error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(1)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(502);
    const body = (await res.json()) as any;
    expect(body.error).toContain("Bad Gateway");
  });

  it("returns 504 Gateway Timeout when upstream runner returns HTTP 504", async () => {
    const userId = "usr_pro_up504";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "up504@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_up504";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: "Gateway Timeout" }), {
        status: 504,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(1)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(504);
    const body = (await res.json()) as any;
    expect(body.error).toContain("Gateway Timeout");
  });

  it("returns 504 Gateway Timeout when fetch times out (TimeoutError)", async () => {
    const userId = "usr_pro_timeout";
    const now = Date.now();
    await db
      .prepare("INSERT INTO users (id, email, tier, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(userId, "timeout@example.com", "pro", now, now)
      .run();

    const sessionId = "sess_pro_timeout";
    await db
      .prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)")
      .bind(sessionId, userId, now + 100000)
      .run();

    const timeoutError = new Error("The operation was aborted due to timeout");
    timeoutError.name = "TimeoutError";
    globalThis.fetch = vi.fn().mockRejectedValue(timeoutError);

    const res = await app.request(
      "/api/run",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `session=${sessionId}`,
        },
        body: JSON.stringify({
          language: "python",
          userCode: "print(1)",
        }),
      },
      mockEnv(),
    );

    expect(res.status).toBe(504);
    const body = (await res.json()) as any;
    expect(body.error).toContain("Gateway Timeout");
  });
});
