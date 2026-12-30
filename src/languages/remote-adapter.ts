import type { CodeRunner, ExecutionResult, RunnerStatus } from "../core/types";
import { siteConfig } from "../core/siteConfig";
import { store } from "../core/store";
import { useAuthStore } from "../core/auth/authStore";

export interface RemoteRunnerAdapterOptions {
  language: string;
  fallbackRunner: CodeRunner;
  endpoint?: string;
  runnerMode?: "remote" | "wasm";
  getRunnerMode?: () => "remote" | "wasm" | undefined;
  onFallback?: (reason?: string) => void;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export class RemoteRunnerAdapter implements CodeRunner {
  public readonly language: string;
  public readonly fallbackRunner: CodeRunner;
  protected options: RemoteRunnerAdapterOptions;

  constructor(options: RemoteRunnerAdapterOptions) {
    this.language = options.language;
    this.fallbackRunner = options.fallbackRunner;
    this.options = options;
  }

  get name(): string {
    return this.fallbackRunner.name;
  }

  getStatus(): RunnerStatus {
    if (this.fallbackRunner.getStatus) {
      return this.fallbackRunner.getStatus();
    }
    return this.fallbackRunner.getInitError?.() ? "error" : "ready";
  }

  async isReady(): Promise<boolean> {
    return this.fallbackRunner.isReady();
  }

  async whenReady(): Promise<void> {
    if (this.fallbackRunner.whenReady) {
      return this.fallbackRunner.whenReady();
    }
    await this.fallbackRunner.isReady();
  }

  getInitError(): string | null {
    return this.fallbackRunner.getInitError ? this.fallbackRunner.getInitError() : null;
  }

  subscribeStatus(listener: (status: RunnerStatus, error?: string | null) => void): () => void {
    if (this.fallbackRunner.subscribeStatus) {
      return this.fallbackRunner.subscribeStatus(listener);
    }
    listener(this.getStatus(), this.getInitError());
    return () => {};
  }

  async lint(code: string): Promise<any> {
    if (this.fallbackRunner.lint) {
      return this.fallbackRunner.lint(code);
    }
    return [];
  }

  async reset(): Promise<void> {
    if (this.fallbackRunner.reset) {
      return this.fallbackRunner.reset();
    }
  }

  terminate(): void {
    this.fallbackRunner.terminate?.();
  }

  private getActiveMode(): "remote" | "wasm" {
    if (this.options.getRunnerMode) {
      const mode = this.options.getRunnerMode();
      if (mode) return mode;
    }
    if (this.options.runnerMode) {
      return this.options.runnerMode;
    }
    try {
      const userPreference = store?.getState?.()?.runnerMode;
      if (userPreference) return userPreference;
    } catch {
      // In isolated environments
    }
    if (siteConfig.runner_mode) {
      return siteConfig.runner_mode;
    }
    try {
      if (useAuthStore?.getState?.()?.user?.tier === "pro") {
        return "remote";
      }
    } catch {
      // In isolated environments
    }
    return "wasm";
  }

  private notifyFallback(reason = "Switched to in-browser runner"): void {
    try {
      this.options.onFallback?.(reason);
    } catch (err) {
      console.warn("[RemoteRunnerAdapter] Failed to notify fallback:", err);
    }
  }

  private async executeFallback(
    userCode: string,
    testCode?: string,
    reason?: string,
  ): Promise<ExecutionResult> {
    this.notifyFallback(reason);
    return this.fallbackRunner.run(userCode, testCode);
  }

  async run(userCode: string, testCode: string = ""): Promise<ExecutionResult> {
    const mode = this.getActiveMode();
    if (mode === "wasm") {
      return this.fallbackRunner.run(userCode, testCode);
    }

    const fetchFn = this.options.fetchFn || (typeof fetch !== "undefined" ? fetch : undefined);
    if (!fetchFn) {
      return this.executeFallback(userCode, testCode);
    }

    const endpoint = this.options.endpoint || "/api/run";
    const timeoutMs = this.options.timeoutMs ?? 30_000;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetchFn(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          language: this.language,
          userCode,
          testCode,
        }),
        credentials: "same-origin",
        signal: controller.signal,
      });

      if (!response.ok) {
        return this.executeFallback(userCode, testCode);
      }

      const data = await response.json();
      if (typeof data === "object" && data !== null && typeof data.success === "boolean") {
        return {
          success: data.success,
          output: typeof data.output === "string" ? data.output : "",
          error: typeof data.error === "string" ? data.error : undefined,
        };
      }

      return this.executeFallback(userCode, testCode);
    } catch {
      return this.executeFallback(userCode, testCode);
    } finally {
      clearTimeout(timeoutId);
    }
  }
}

export function createRemoteRunnerAdapter(options: RemoteRunnerAdapterOptions): RemoteRunnerAdapter;
export function createRemoteRunnerAdapter(
  language: string,
  fallbackRunner: CodeRunner,
  options?: Partial<RemoteRunnerAdapterOptions>,
): RemoteRunnerAdapter;
export function createRemoteRunnerAdapter(
  languageOrOptions: string | RemoteRunnerAdapterOptions,
  maybeFallbackRunner?: CodeRunner,
  maybeOptions?: Partial<RemoteRunnerAdapterOptions>,
): RemoteRunnerAdapter {
  if (typeof languageOrOptions === "string") {
    if (maybeFallbackRunner instanceof RemoteRunnerAdapter) {
      return maybeFallbackRunner;
    }
    return new RemoteRunnerAdapter({
      ...maybeOptions,
      language: languageOrOptions,
      fallbackRunner: maybeFallbackRunner!,
    });
  }
  if (languageOrOptions.fallbackRunner instanceof RemoteRunnerAdapter) {
    return languageOrOptions.fallbackRunner;
  }
  return new RemoteRunnerAdapter(languageOrOptions);
}
