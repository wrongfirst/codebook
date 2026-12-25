import { Hono } from "hono";
import type { Env } from "../index";
import { getSessionIdFromCookie, validateSession } from "../auth/session";

const chat = new Hono<{ Bindings: Env }>();

chat.post("/", async (c) => {
  const db = c.env.DB;
  if (!db) {
    return c.json({ error: "Database unavailable" }, 500);
  }

  const sessionId = getSessionIdFromCookie(c);
  if (!sessionId) {
    return c.json({ error: "Authentication required" }, 401);
  }

  const user = await validateSession(db, sessionId);
  if (!user) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  if (user.tier !== "pro") {
    return c.json({ error: "Pro subscription required for managed AI tutoring" }, 403);
  }

  // Enforce daily rate limit (100 queries/day)
  const dateKey = new Date().toISOString().slice(0, 10);
  const usage = await db
    .prepare("SELECT request_count FROM ai_usage WHERE user_id = ? AND date_key = ?")
    .bind(user.id, dateKey)
    .first<{ request_count: number }>();

  const currentCount = usage?.request_count ?? 0;
  if (currentCount >= 100) {
    return c.json(
      { error: "Daily AI limit reached (100 queries/day). Resets at midnight UTC." },
      429,
    );
  }

  let body: { messages?: Array<{ role: string; content: string }> };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON payload" }, 400);
  }

  if (!body.messages || !Array.isArray(body.messages)) {
    return c.json({ error: "Missing messages array" }, 400);
  }

  // Increment usage count
  await db
    .prepare(`
      INSERT INTO ai_usage (user_id, date_key, request_count)
      VALUES (?, ?, 1)
      ON CONFLICT(user_id, date_key) DO UPDATE SET request_count = request_count + 1
    `)
    .bind(user.id, dateKey)
    .run();

  try {
    const model = c.env.AI_MODEL || "@cf/openai/gpt-oss-120b";
    let aiStream: ReadableStream;

    if (c.env.CF_AI_GATEWAY && !model.startsWith("@cf/")) {
      if (!c.env.CF_ACCOUNT_ID) {
        return c.json({ error: "CF_ACCOUNT_ID is required for AI Gateway requests" }, 500);
      }

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (c.env.CF_AIG_TOKEN) {
        const aigToken =
          typeof c.env.CF_AIG_TOKEN === "string"
            ? c.env.CF_AIG_TOKEN
            : await c.env.CF_AIG_TOKEN.get();
        if (aigToken) {
          headers["cf-aig-authorization"] = `Bearer ${aigToken}`;
        }
      }

      const gatewayUrl = `https://gateway.ai.cloudflare.com/v1/${c.env.CF_ACCOUNT_ID}/${c.env.CF_AI_GATEWAY}/compat/chat/completions`;
      const gatewayRes: Response = await fetch(gatewayUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: body.messages,
          stream: true,
          ...(c.env.AI_REASONING_EFFORT ? { reasoning_effort: c.env.AI_REASONING_EFFORT } : {}),
        }),
      });

      if (!gatewayRes.ok || !gatewayRes.body) {
        const errText = await gatewayRes.text().catch(() => "");
        console.error("[AI Gateway Error]:", gatewayRes.status, errText);
        return c.json(
          { error: errText || `AI Gateway request failed (${gatewayRes.status})` },
          500,
        );
      }

      aiStream = gatewayRes.body;
    } else {
      const ai = c.env.AI as any;
      if (!ai) {
        return c.json({ error: "Workers AI binding unavailable" }, 500);
      }

      const gatewayOptions = c.env.CF_AI_GATEWAY
        ? { gateway: { id: c.env.CF_AI_GATEWAY } }
        : undefined;
      aiStream = await ai.run(
        model,
        {
          messages: body.messages,
          stream: true,
        },
        gatewayOptions,
      );
    }

    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let buffer = "";

    const processLine = (
      line: string,
      controller: TransformStreamDefaultController<Uint8Array>,
    ) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) return;

      const dataStr = trimmed.slice(5).trim();
      if (dataStr === "[DONE]") {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        return;
      }

      try {
        const parsed = JSON.parse(dataStr);
        const rawToken = parsed.response ?? parsed.choices?.[0]?.delta?.content;
        if ((typeof rawToken === "string" && rawToken.length > 0) || typeof rawToken === "number") {
          const openAiChunk = JSON.stringify({
            choices: [{ delta: { content: String(rawToken) } }],
          });
          controller.enqueue(encoder.encode(`data: ${openAiChunk}\n\n`));
        }
      } catch {
        // Passthrough if already valid or unparseable
      }
    };

    const transformStream = new TransformStream({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          processLine(line, controller);
        }
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer.trim()) {
          processLine(buffer, controller);
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      },
    });

    const readable = aiStream.pipeThrough(transformStream);

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (err: any) {
    console.error("[Workers AI Error]:", err);
    return c.json({ error: err.message || "Workers AI request failed" }, 500);
  }
});

export default chat;
