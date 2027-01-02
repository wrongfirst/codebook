import { Hono } from "hono";
import type { D1Database } from "@cloudflare/workers-types";
import authRoutes from "./routes/auth";
import billingRoutes from "./routes/billing";
import syncRoutes from "./routes/sync";
import chatRoutes from "./routes/chat";
import runnerRoutes from "./routes/runner";

export interface Env {
  DB?: D1Database;
  AI?: unknown;
  RESEND_API_KEY?: string;
  AUTH_FROM_EMAIL?: string;
  PADDLE_API_KEY?: string;
  PADDLE_WEBHOOK_SECRET?: string;
  PADDLE_CLIENT_TOKEN?: string;
  PADDLE_PRICE_ID?: string;
  PADDLE_ANNUAL_PRICE_ID?: string;
  PADDLE_ENV?: string;
  CF_ACCOUNT_ID?: string;
  CF_AI_GATEWAY?: string;
  CF_AIG_TOKEN?: string | { get(): Promise<string> };
  AI_MODEL?: string;
  AI_REASONING_EFFORT?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_HOSTNAMES?: string;
  RUNNER_TUNNEL_URL?: string;
  RUNNER_SECRET?: string;
}

const app = new Hono<{ Bindings: Env }>();

app.route("/api/auth", authRoutes);
app.route("/api/billing", billingRoutes);
app.route("/api/sync", syncRoutes);
app.route("/api/chat", chatRoutes);
app.route("/api/run", runnerRoutes);

app.get("/api/health", (c) => {
  return c.json({
    status: "ok",
    service: "codebook",
    timestamp: Date.now(),
  });
});

export default app;
