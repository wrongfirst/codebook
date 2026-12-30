import type { CodeRunner, ExecutionResult, RunnerStatus } from "../core/types";
import { siteConfig } from "../core/siteConfig";
import { store } from "../core/store";
import { useAuthStore } from "../core/auth/authStore";

export interface RemoteRunnerAdapterOptions {
  language: string;
  fallbackRunner: CodeRunner;
  endpoint?: string;
  healthEndpoint?: string;
  runnerMode?: "remote" | "wasm";
  getRunnerMode?: () => "remote" | "wasm" | undefined;
  onFallback?: (reason?: string) => void;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  healthTimeoutMs?: number;
}

interface HealthCacheEntry {
  ok: boolean;
  supportedLanguages: string[];
  expiresAt: number;
}

const HEALTH_CACHE_TTL_MS = 30_000;
const remoteHealthCache = new Map<string, HealthCacheEntry>();

export function clearRemoteHealthCache(): void {
  remoteHealthCache.clear();
}

export class RemoteRunnerAdapter implements CodeRunner {
  public readonly language: string;
  public readonly fallbackRunner: CodeRunner;
  protected options: RemoteRunnerAdapterOptions;

  private remoteStatus: RunnerStatus = "idle";
  private remoteInitError: string | null = null;
  private remoteReady = false;
  private remoteProbePromise: Promise<boolean> | null = null;
  private fallbackActive = false;
  private statusListeners = new Set<(status: RunnerStatus, error?: string | null) => void>();
  private fallbackStatusUnsub: (() => void) | null = null;

  constructor(options: RemoteRunnerAdapterOptions) {
    this.language = options.language;
    this.fallbackRunner = options.fallbackRunner;
    this.options = options;
  }

  get name(): string {
    return this.fallbackRunner.name;
  }

  private isUsingRemote(): boolean {
    return this.getActiveMode() === "remote" && !this.fallbackActive;
  }

  private getHealthEndpoint(): string {
    if (this.options.healthEndpoint) {
      return this.options.healthEndpoint;
    }
    const base = (this.options.endpoint || "/api/run").replace(/\/+$/, "");
    return `${base}/health`;
  }

  private setRemoteStatus(status: RunnerStatus, error: string | null = null): void {
    this.remoteStatus = status;
    this.remoteInitError = error;
    for (const listener of this.statusListeners) {
      try {
        listener(status, error);
      } catch (err) {
        console.warn("[RemoteRunnerAdapter] Status listener error:", err);
      }
    }
  }

  private activateFallback(reason?: string): void {
    if (this.fallbackActive) return;
    this.fallbackActive = true;
    this.remoteReady = false;
    this.notifyFallback(reason);
    if (
      this.statusListeners.size > 0 &&
      !this.fallbackStatusUnsub &&
      this.fallbackRunner.subscribeStatus
    ) {
      this.fallbackStatusUnsub = this.fallbackRunner.subscribeStatus((status, err) => {
        for (const listener of this.statusListeners) {
          try {
            listener(status, err);
          } catch (e) {
            console.warn("[RemoteRunnerAdapter] Status listener error:", e);
          }
        }
      });
    }
  }

  private async probeRemoteHealth(): Promise<boolean> {
    if (this.remoteReady) return true;
    if (this.fallbackActive) return false;
    if (this.remoteProbePromise) return this.remoteProbePromise;

    this.remoteProbePromise = (async () => {
      const fetchFn = this.options.fetchFn || (typeof fetch !== "undefined" ? fetch : undefined);
      if (!fetchFn) {
        this.activateFallback("Remote runner unavailable");
        return false;
      }

      const healthEndpoint = this.getHealthEndpoint();
      const now = Date.now();
      const cached = remoteHealthCache.get(healthEndpoint);
      if (cached && cached.expiresAt > now) {
        if (cached.ok && cached.supportedLanguages.includes(this.language)) {
          this.remoteReady = true;
          this.setRemoteStatus("ready", null);
          return true;
        }
        this.activateFallback("Remote runner unavailable");
        return false;
      }

      this.setRemoteStatus("loading", null);
      const timeoutMs = this.options.healthTimeoutMs ?? 3_000;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetchFn(healthEndpoint, {
          method: "GET",
          credentials: "same-origin",
          signal: controller.signal,
        });

        if (!res.ok) {
          remoteHealthCache.set(healthEndpoint, {
            ok: false,
            supportedLanguages: [],
            expiresAt: Date.now() + HEALTH_CACHE_TTL_MS,
          });
          this.activateFallback("Remote runner unavailable");
          return false;
        }

        const data = (await res.json()) as {
          status?: string;
          supportedLanguages?: string[];
        };
        const ok = data?.status === "ok";
        const langs = Array.isArray(data?.supportedLanguages) ? data.supportedLanguages : [];

        remoteHealthCache.set(healthEndpoint, {
          ok,
          supportedLanguages: langs,
          expiresAt: Date.now() + HEALTH_CACHE_TTL_MS,
        });

        if (ok && langs.includes(this.language)) {
          this.remoteReady = true;
          this.setRemoteStatus("ready", null);
          return true;
        }

        this.activateFallback("Remote runner unavailable");
        return false;
      } catch {
        this.activateFallback("Remote runner unavailable");
        return false;
      } finally {
        clearTimeout(timeoutId);
        this.remoteProbePromise = null;
      }
    })();

    return this.remoteProbePromise;
  }

  getStatus(): RunnerStatus {
    if (this.isUsingRemote()) {
      return this.remoteStatus;
    }
    if (this.fallbackRunner.getStatus) {
      return this.fallbackRunner.getStatus();
    }
    return this.fallbackRunner.getInitError?.() ? "error" : "ready";
  }

  async isReady(): Promise<boolean> {
    if (this.isUsingRemote()) {
      const ok = await this.probeRemoteHealth();
      if (ok) return true;
    }
    return this.fallbackRunner.isReady();
  }

  async whenReady(): Promise<void> {
    if (this.isUsingRemote()) {
      const ok = await this.probeRemoteHealth();
      if (ok) return;
    }
    if (this.fallbackRunner.whenReady) {
      return this.fallbackRunner.whenReady();
    }
    await this.fallbackRunner.isReady();
  }

  getInitError(): string | null {
    if (this.isUsingRemote()) {
      return this.remoteInitError;
    }
    return this.fallbackRunner.getInitError ? this.fallbackRunner.getInitError() : null;
  }

  subscribeStatus(listener: (status: RunnerStatus, error?: string | null) => void): () => void {
    if (!this.isUsingRemote()) {
      if (this.fallbackRunner.subscribeStatus) {
        return this.fallbackRunner.subscribeStatus(listener);
      }
      listener(this.getStatus(), this.getInitError());
      return () => {};
    }

    this.statusListeners.add(listener);
    listener(this.remoteStatus, this.remoteInitError);
    if (this.remoteStatus === "idle") {
      void this.probeRemoteHealth();
    }
    return () => {
      this.statusListeners.delete(listener);
      if (this.statusListeners.size === 0 && this.fallbackStatusUnsub) {
        this.fallbackStatusUnsub();
        this.fallbackStatusUnsub = null;
      }
    };
  }

  async lint(code: string): Promise<any> {
    if (this.fallbackRunner.lint) {
      return this.fallbackRunner.lint(code);
    }
    return [];
  }

  async reset(): Promise<void> {
    this.remoteReady = false;
    this.remoteStatus = "idle";
    this.remoteInitError = null;
    this.remoteProbePromise = null;
    this.fallbackActive = false;
    if (this.fallbackStatusUnsub) {
      this.fallbackStatusUnsub();
      this.fallbackStatusUnsub = null;
    }
    if (this.fallbackRunner.reset) {
      return this.fallbackRunner.reset();
    }
  }

  terminate(): void {
    if (this.fallbackStatusUnsub) {
      this.fallbackStatusUnsub();
      this.fallbackStatusUnsub = null;
    }
    this.statusListeners.clear();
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
