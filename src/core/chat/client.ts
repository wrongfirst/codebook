// src/core/chat/client.ts
import { Effect, Stream, Option, Duration } from "effect";
import { store } from "../store";
import { useAuthStore } from "../auth/authStore";
import { isFeatureEnabled } from "../features";
import { buildSystemPrompt, formatUserPromptWithContext } from "./context";
import {
  ChatAuthError,
  ChatConfigError,
  ChatError,
  ChatInactivityTimeoutError,
  ChatNetworkError,
  ChatNotFoundError,
  ChatRateLimitError,
} from "./errors";

export type StreamStatus = "connecting" | "thinking";

export interface StreamOptions {
  userPrompt: string;
  conversationId?: string;
  onStatus?: (status: StreamStatus) => void;
  timeoutDuration?: Duration.DurationInput;
}

/**
 * Sends a streaming chat completion request to the configured OpenAI-compatible endpoint.
 * Ingests rich context from the active exercise and streams response token chunks back in real-time.
 * Enforces inactivity watchdog timeouts via Effect Stream to prevent token runaway and hangs.
 */
export function streamCompletion(options: StreamOptions): Stream.Stream<string, ChatError> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const { userPrompt, conversationId, onStatus } = options;
      const timeoutDuration = options.timeoutDuration ?? "120 seconds";
      const state = store.getState();
      const settings = state.chatSettings;
      const { activeLessonSlug } = state;
      const cloudEnabled = isFeatureEnabled("cloud");
      const user = cloudEnabled ? useAuthStore.getState().user : null;
      const isPro = user?.tier === "pro";

      if (!settings?.enabled) {
        return yield* Effect.fail(
          new ChatConfigError({
            message: "Rubber Duck is currently disabled. Please enable it in Settings.",
          }),
        );
      }

      if (!cloudEnabled || !isPro) {
        return yield* Effect.fail(
          new ChatAuthError({
            message: "Pro subscription required for Rubber Duck AI tutoring.",
            status: 403,
          }),
        );
      }

      const endpoint = "/api/chat";
      const { systemPrompt } = yield* Effect.promise(() => buildSystemPrompt());

      // Retrieve past messages for the active conversation of this exercise
      const convId = conversationId || state.activeConversationId[activeLessonSlug];
      const convs = state.chatConversations[activeLessonSlug] || [];
      const activeConv = convs.find((c) => c.id === convId) || convs[0];
      const history = (activeConv?.messages || [])
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m) => ({ role: m.role, content: m.content }));

      // Check if the current user prompt is already recorded in history
      const lastMsg = history[history.length - 1];
      const isAlreadyInHistory =
        lastMsg && lastMsg.role === "user" && lastMsg.content === userPrompt;

      const enrichedUserPrompt = yield* Effect.promise(() =>
        formatUserPromptWithContext(userPrompt),
      );
      const outgoingHistory = [...history];
      if (isAlreadyInHistory) {
        outgoingHistory[outgoingHistory.length - 1] = {
          role: "user",
          content: enrichedUserPrompt,
        };
      }

      const messages = [
        { role: "system", content: systemPrompt },
        ...outgoingHistory,
        ...(isAlreadyInHistory ? [] : [{ role: "user", content: enrichedUserPrompt }]),
      ];

      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };

      onStatus?.("connecting");

      const response = yield* Effect.tryPromise({
        try: (signal) =>
          fetch(endpoint, {
            method: "POST",
            headers,
            credentials: "same-origin",
            body: JSON.stringify({
              messages,
              stream: true,
            }),
            signal,
          }),
        catch: (cause) =>
          new ChatNetworkError({
            message: "Network connection failed during chat completion",
            cause,
          }),
      }).pipe(
        Effect.timeout("30 seconds"),
        Effect.catchTag("TimeoutException", () =>
          Effect.fail(
            new ChatInactivityTimeoutError({
              message: "Connection timed out after 30s. The AI endpoint failed to respond.",
              timeoutMs: 30000,
            }),
          ),
        ),
      );

      if (!response.ok) {
        const errorText = yield* Effect.tryPromise({
          try: () => response.text(),
          catch: () => Promise.resolve(""),
        }).pipe(Effect.catchAll(() => Effect.succeed("")));

        let errorMessage = `HTTP ${response.status} (${response.statusText})`;
        try {
          const parsed = JSON.parse(errorText);
          if (parsed.error?.message) {
            errorMessage = parsed.error.message;
          } else if (parsed.error && typeof parsed.error === "string") {
            errorMessage = parsed.error;
          }
        } catch {
          if (errorText) {
            errorMessage = errorText.slice(0, 120);
          }
        }

        if (response.status === 401) {
          return yield* Effect.fail(
            new ChatAuthError({
              message: `Authentication failed (401): ${errorMessage}. Please check your credentials.`,
              status: 401,
            }),
          );
        } else if (response.status === 403) {
          return yield* Effect.fail(
            new ChatAuthError({
              message: `Access denied (403): ${errorMessage}. Pro subscription required for managed AI.`,
              status: 403,
            }),
          );
        } else if (response.status === 404) {
          return yield* Effect.fail(
            new ChatNotFoundError({
              message: `Endpoint or model not found (404): ${errorMessage}. Please verify your Base URL and Model name.`,
            }),
          );
        } else if (response.status === 429) {
          return yield* Effect.fail(
            new ChatRateLimitError({
              message: `Rate limit exceeded (429): ${errorMessage}.`,
            }),
          );
        }

        return yield* Effect.fail(new ChatNetworkError({ message: `API Error: ${errorMessage}` }));
      }

      if (!response.body) {
        return yield* Effect.fail(
          new ChatNetworkError({
            message: "Response body is empty (streaming not supported by provider)",
          }),
        );
      }

      onStatus?.("thinking");

      const rawByteStream = Stream.fromReadableStream(
        () => response.body!,
        (cause) => new ChatNetworkError({ message: "Stream read failed", cause }),
      );

      const tokenStream = rawByteStream.pipe(
        Stream.decodeText("utf-8"),
        Stream.splitLines,
        Stream.mapEffect((rawLine) =>
          Effect.gen(function* () {
            const line = rawLine.trim();
            if (!line || line.startsWith(":") || !line.startsWith("data:")) {
              return Option.none<string>();
            }

            const dataStr = line.slice(5).trim();
            if (dataStr === "[DONE]") {
              return Option.none<string>();
            }

            try {
              const parsed = JSON.parse(dataStr);
              if (parsed.error) {
                const errMsg = parsed.error.message || JSON.stringify(parsed.error);
                const errCode = parsed.error.code;
                if (errCode === 429 || /rate\s*limit/i.test(errMsg)) {
                  return yield* Effect.fail(
                    new ChatRateLimitError({
                      message: `Rate limit exceeded (429): ${errMsg}. Please try again shortly.`,
                    }),
                  );
                } else if (errCode === 401 || /auth|unauthorized|api.?key/i.test(errMsg)) {
                  return yield* Effect.fail(
                    new ChatAuthError({
                      message: `Authentication failed: ${errMsg}. Please check your API key.`,
                      status: 401,
                    }),
                  );
                }
                return yield* Effect.fail(
                  new ChatNetworkError({ message: `API Error: ${errMsg}` }),
                );
              }

              const delta = parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.text;
              if ((typeof delta === "string" && delta.length > 0) || typeof delta === "number") {
                return Option.some(String(delta));
              }
            } catch {
              // ignore malformed JSON chunk in stream
            }
            return Option.none<string>();
          }),
        ),
        Stream.filterMap((opt) => opt),
        Stream.timeoutFail(
          () =>
            new ChatInactivityTimeoutError({
              message: "Request timed out. The AI endpoint stopped responding.",
              timeoutMs: 120000,
            }),
          timeoutDuration,
        ),
      );

      return tokenStream;
    }),
  );
}

/**
 * Generates a concise topic title for an existing conversation using Managed AI.
 * Used by the automated `/rename` slash command without adding messages to chat history.
 */
export function generateConversationTitle(
  conversationId: string,
): Effect.Effect<string | null, ChatError> {
  return Effect.gen(function* () {
    const state = store.getState();
    const settings = state.chatSettings;
    const { activeLessonSlug } = state;
    const cloudEnabled = isFeatureEnabled("cloud");
    const user = cloudEnabled ? useAuthStore.getState().user : null;
    const isPro = user?.tier === "pro";

    if (!settings?.enabled || !cloudEnabled || !isPro) {
      return null;
    }

    const convs = state.chatConversations[activeLessonSlug] || [];
    const activeConv = convs.find((c) => c.id === conversationId);
    const history = (activeConv?.messages || [])
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({ role: m.role, content: m.content }));

    if (history.length === 0) {
      return "Chat";
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const messages = [
      {
        role: "system",
        content:
          "You are a concise conversation summarizer. Output a 1-3 word topic title summarizing the user discussion enclosed in <title>...</title> tags (e.g. <title>Binary Search</title>). Respond ONLY with the title tags, no other text.",
      },
      ...history,
      {
        role: "user",
        content:
          "Summarize the topic of this conversation in a 1-3 word title enclosed in <title>...</title> tags.",
      },
    ];

    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch("/api/chat", {
          method: "POST",
          headers,
          credentials: "same-origin",
          body: JSON.stringify({
            messages,
          }),
          signal,
        }),
      catch: (cause) =>
        new ChatNetworkError({
          message: "Failed to generate title",
          cause,
        }),
    }).pipe(
      Effect.timeout("15 seconds"),
      Effect.catchAll(() => Effect.succeed(null)),
    );

    if (!response || !response.ok) {
      return null;
    }

    const text = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: () => Promise.resolve(""),
    }).pipe(Effect.catchAll(() => Effect.succeed("")));

    let rawContent = "";
    try {
      const data = JSON.parse(text);
      const choice = data.choices?.[0];
      rawContent = choice?.message?.content || choice?.text || "";
      // Fallback if model output is in reasoning_content
      if (!rawContent.trim() && choice?.message?.reasoning_content) {
        const rMatch = choice.message.reasoning_content.match(/<title>([^<]*)<\/title>/i);
        if (rMatch) {
          rawContent = rMatch[0];
        }
      }
    } catch {
      // In case the endpoint returned SSE streaming text even without stream: true
      const lines = text.split("\n");
      for (const line of lines) {
        if (line.startsWith("data:") && !line.includes("[DONE]")) {
          try {
            const parsed = JSON.parse(line.slice(5).trim());
            rawContent += parsed.choices?.[0]?.delta?.content || parsed.choices?.[0]?.text || "";
          } catch {}
        }
      }
    }

    const match =
      rawContent.match(/<title>([^<]*)<\/title>/i) ||
      rawContent.match(/^\s*<title>([^<]*)<\/title>/i);
    let title: string | null = null;
    if (match) {
      title = match[1]
        .trim()
        .replace(/[#*_`]/g, "")
        .slice(0, 24);
    } else if (rawContent.trim()) {
      title = rawContent
        .trim()
        .replace(/[#*_`]/g, "")
        .replace(/^title:\s*/i, "")
        .slice(0, 24);
    }

    return title || null;
  });
}
