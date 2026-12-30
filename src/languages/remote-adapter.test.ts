import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";
import {
  RemoteRunnerAdapter,
  clearRemoteHealthCache,
  createRemoteRunnerAdapter,
} from "./remote-adapter";
import type { CodeRunner, ExecutionResult } from "../core/types";
import * as popupModule from "../ui/popup";
import { siteConfig } from "../core/siteConfig";
import { store } from "../core/store";

describe("RemoteRunnerAdapter", () => {
  let mockFallbackRunner: CodeRunner;
  let mockFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFallbackRunner = {
      name: "mock-python",
      isReady: vi.fn().mockResolvedValue(true),
      whenReady: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn().mockReturnValue("ready"),
      getInitError: vi.fn().mockReturnValue(null),
      subscribeStatus: vi.fn().mockReturnValue(() => {}),
      lint: vi.fn().mockResolvedValue([{ line: 1, message: "lint err" }]),
      reset: vi.fn().mockResolvedValue(undefined),
      terminate: vi.fn(),
      run: vi.fn().mockResolvedValue({
        success: true,
        output: "fallback output",
      } as ExecutionResult),
    };

    mockFetch = vi.fn();
    store.setState({ runnerMode: undefined });
  });

  describe("Runner Mode Configuration Seam", () => {
    it('delegates directly to fallback runner when runner_mode is "wasm" without calling fetch', async () => {
      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        runnerMode: "wasm",
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("def solution(): return 1", "test()");

      expect(mockFetch).not.toHaveBeenCalled();
      expect(mockFallbackRunner.run).toHaveBeenCalledWith("def solution(): return 1", "test()");
      expect(result).toEqual({
        success: true,
        output: "fallback output",
      });
    });

    it("respects siteConfig.runner_mode when no instance option is provided", async () => {
      const origMode = siteConfig.runner_mode;
      siteConfig.runner_mode = "wasm";

      try {
        const adapter = new RemoteRunnerAdapter({
          language: "python",
          fallbackRunner: mockFallbackRunner,
          fetchFn: mockFetch as any,
        });

        const result = await adapter.run("def solution(): return 1", "test()");

        expect(mockFetch).not.toHaveBeenCalled();
        expect(mockFallbackRunner.run).toHaveBeenCalledWith("def solution(): return 1", "test()");
        expect(result).toEqual({
          success: true,
          output: "fallback output",
        });
      } finally {
        siteConfig.runner_mode = origMode;
      }
    });

    it("prioritizes user preference store.runnerMode over siteConfig.runner_mode", async () => {
      const origMode = siteConfig.runner_mode;
      siteConfig.runner_mode = "remote";
      store.getState().setRunnerMode?.("wasm");

      try {
        const adapter = new RemoteRunnerAdapter({
          language: "python",
          fallbackRunner: mockFallbackRunner,
          fetchFn: mockFetch as any,
        });

        const result = await adapter.run("def solution(): return 1");
        expect(mockFetch).not.toHaveBeenCalled();
        expect(mockFallbackRunner.run).toHaveBeenCalledWith("def solution(): return 1", "");
        expect(result.output).toBe("fallback output");
      } finally {
        siteConfig.runner_mode = origMode;
      }
    });

    it('uses user preference store.runnerMode="remote" even if siteConfig is wasm', async () => {
      const origMode = siteConfig.runner_mode;
      siteConfig.runner_mode = "wasm";
      store.getState().setRunnerMode?.("remote");

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, output: "remote-override" }),
      });

      try {
        const adapter = new RemoteRunnerAdapter({
          language: "python",
          fallbackRunner: mockFallbackRunner,
          fetchFn: mockFetch as any,
        });

        const result = await adapter.run("def solution(): return 1");
        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(result.output).toBe("remote-override");
      } finally {
        siteConfig.runner_mode = origMode;
      }
    });

    it("supports dynamic getRunnerMode getter to toggle mode at runtime", async () => {
      let currentMode: "remote" | "wasm" = "remote";

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, output: "remote-1" }),
      });

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        getRunnerMode: () => currentMode,
        fetchFn: mockFetch as any,
      });

      // 1. Remote run
      const res1 = await adapter.run("run-remote");
      expect(res1.output).toBe("remote-1");
      expect(mockFetch).toHaveBeenCalledTimes(1);

      // 2. Toggle to wasm
      currentMode = "wasm";
      const res2 = await adapter.run("run-wasm");
      expect(res2.output).toBe("fallback output");
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("Remote Execution Seam", () => {
    it("dispatches request to /api/run with same-origin credentials and returns result on success", async () => {
      const remoteResult: ExecutionResult = {
        success: true,
        output: "Remote test passed!\nALL TESTS PASSED!",
      };

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => remoteResult,
      });

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        runnerMode: "remote",
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("def solution(): return 42", "assert solution() == 42");

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch).toHaveBeenCalledWith(
        "/api/run",
        expect.objectContaining({
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            language: "python",
            userCode: "def solution(): return 42",
            testCode: "assert solution() == 42",
          }),
          credentials: "same-origin",
        }),
      );
      expect(mockFallbackRunner.run).not.toHaveBeenCalled();
      expect(result).toEqual(remoteResult);
    });

    it("supports custom endpoint URL", async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ success: true, output: "custom endpoint ok" }),
      });

      const adapter = new RemoteRunnerAdapter({
        language: "go",
        fallbackRunner: mockFallbackRunner,
        endpoint: "/custom/run",
        fetchFn: mockFetch as any,
      });

      await adapter.run("package main", "");

      expect(mockFetch).toHaveBeenCalledWith("/custom/run", expect.anything());
    });

    it("returns compiler or assertion error result returned by remote backend without fallback", async () => {
      const errorResult: ExecutionResult = {
        success: false,
        output: "",
        error: "main.py:1: SyntaxError: invalid syntax",
      };

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => errorResult,
      });

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        runnerMode: "remote",
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("def broken", "");

      expect(mockFallbackRunner.run).not.toHaveBeenCalled();
      expect(result).toEqual(errorResult);
    });
  });

  describe("Automatic In-Browser Fallback Seam", () => {
    it("falls back silently to in-browser runner when HTTP 403 (Pro tier required)", async () => {
      const showPopupSpy = vi.spyOn(popupModule, "showPopup").mockImplementation(() => {});

      mockFetch.mockResolvedValue({
        ok: false,
        status: 403,
        json: async () => ({ error: "Pro subscription required for remote runner" }),
      });

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("def solution(): return 1", "test()");

      expect(mockFallbackRunner.run).toHaveBeenCalledWith("def solution(): return 1", "test()");
      expect(showPopupSpy).not.toHaveBeenCalled();
      expect(result).toEqual({
        success: true,
        output: "fallback output",
      });

      showPopupSpy.mockRestore();
    });

    it.each([401, 500, 502, 504])(
      "falls back to in-browser runner when HTTP %i occurs",
      async (statusCode) => {
        const onFallback = vi.fn();

        mockFetch.mockResolvedValue({
          ok: false,
          status: statusCode,
          json: async () => ({ error: `Error ${statusCode}` }),
        });

        const adapter = new RemoteRunnerAdapter({
          language: "python",
          fallbackRunner: mockFallbackRunner,
          onFallback,
          fetchFn: mockFetch as any,
        });

        const result = await adapter.run("user_code()", "test_code()");

        expect(mockFallbackRunner.run).toHaveBeenCalledWith("user_code()", "test_code()");
        expect(onFallback).toHaveBeenCalledWith("Switched to in-browser runner");
        expect(result).toEqual({
          success: true,
          output: "fallback output",
        });
      },
    );

    it("falls back to in-browser runner when network error occurs", async () => {
      const onFallback = vi.fn();

      mockFetch.mockRejectedValue(new TypeError("Failed to fetch"));

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        onFallback,
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("code", "test");

      expect(mockFallbackRunner.run).toHaveBeenCalledWith("code", "test");
      expect(onFallback).toHaveBeenCalledWith("Switched to in-browser runner");
      expect(result).toEqual({
        success: true,
        output: "fallback output",
      });
    });

    it("falls back to in-browser runner when request times out", async () => {
      const onFallback = vi.fn();

      mockFetch.mockImplementation(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_, reject) => {
            init.signal.addEventListener("abort", () => {
              reject(new DOMException("The operation was aborted", "AbortError"));
            });
          }),
      );

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        timeoutMs: 50,
        onFallback,
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("code", "test");

      expect(mockFallbackRunner.run).toHaveBeenCalledWith("code", "test");
      expect(onFallback).toHaveBeenCalledWith("Switched to in-browser runner");
      expect(result).toEqual({
        success: true,
        output: "fallback output",
      });
    });

    it("falls back to in-browser runner when remote response is malformed", async () => {
      const onFallback = vi.fn();

      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => "<html>Not JSON</html>",
      });

      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
        onFallback,
        fetchFn: mockFetch as any,
      });

      const result = await adapter.run("code", "test");

      expect(mockFallbackRunner.run).toHaveBeenCalledWith("code", "test");
      expect(onFallback).toHaveBeenCalledWith("Switched to in-browser runner");
      expect(result).toEqual({
        success: true,
        output: "fallback output",
      });
    });
  });

  describe("CodeRunner Interface Delegation Seam", () => {
    it("forwards name, status, readiness, errors, and listeners to fallback runner", async () => {
      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
      });

      expect(adapter.name).toBe("mock-python");

      const isReady = await adapter.isReady();
      expect(isReady).toBe(true);
      expect(mockFallbackRunner.isReady).toHaveBeenCalled();

      await adapter.whenReady?.();
      expect(mockFallbackRunner.whenReady).toHaveBeenCalled();

      expect(adapter.getStatus?.()).toBe("ready");
      expect(mockFallbackRunner.getStatus).toHaveBeenCalled();

      expect(adapter.getInitError?.()).toBeNull();
      expect(mockFallbackRunner.getInitError).toHaveBeenCalled();

      const listener = vi.fn();
      const unsub = adapter.subscribeStatus?.(listener);
      expect(mockFallbackRunner.subscribeStatus).toHaveBeenCalledWith(listener);
      expect(typeof unsub).toBe("function");
    });

    it("forwards lint, reset, and terminate to fallback runner", async () => {
      const adapter = new RemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
      });

      const diags = await adapter.lint?.("x = 1");
      expect(mockFallbackRunner.lint).toHaveBeenCalledWith("x = 1");
      expect(diags).toEqual([{ line: 1, message: "lint err" }]);

      await adapter.reset?.();
      expect(mockFallbackRunner.reset).toHaveBeenCalled();

      adapter.terminate?.();
      expect(mockFallbackRunner.terminate).toHaveBeenCalled();
    });

    it("createRemoteRunnerAdapter factory function creates an instance properly", () => {
      const adapter = createRemoteRunnerAdapter({
        language: "python",
        fallbackRunner: mockFallbackRunner,
      });

      expect(adapter).toBeInstanceOf(RemoteRunnerAdapter);
      expect(adapter.language).toBe("python");
      expect(adapter.fallbackRunner).toBe(mockFallbackRunner);

      const adapter2 = createRemoteRunnerAdapter("ocaml", mockFallbackRunner, {
        endpoint: "/test",
      });
      expect(adapter2).toBeInstanceOf(RemoteRunnerAdapter);
      expect(adapter2.language).toBe("ocaml");
      expect(adapter2.fallbackRunner).toBe(mockFallbackRunner);
    });
  });

  describe("Remote Readiness & Health Probe Seam", () => {
    beforeEach(() => {
      clearRemoteHealthCache();
    });

    it("becomes ready via /api/run/health in remote mode without initializing fallback WASM runner", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({
          status: "ok",
          supportedLanguages: ["python", "cpp"],
        }),
      });

      const adapter = new RemoteRunnerAdapter({
        language: "cpp",
        fallbackRunner: mockFallbackRunner,
        runnerMode: "remote",
        fetchFn: fetchMock as any,
      });

      expect(adapter.getStatus()).toBe("idle");
      await adapter.whenReady();

      expect(adapter.getStatus()).toBe("ready");
      expect(await adapter.isReady()).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/run/health",
        expect.objectContaining({ method: "GET" }),
      );
      expect(mockFallbackRunner.whenReady).not.toHaveBeenCalled();
      expect(mockFallbackRunner.isReady).not.toHaveBeenCalled();
    });

    it("falls back to initializing WASM runner when /api/run/health is unavailable", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: vi.fn().mockResolvedValue({ status: "unavailable" }),
      });
      const onFallback = vi.fn();

      const adapter = new RemoteRunnerAdapter({
        language: "cpp",
        fallbackRunner: mockFallbackRunner,
        runnerMode: "remote",
        fetchFn: fetchMock as any,
        onFallback,
      });

      await adapter.whenReady();

      expect(onFallback).toHaveBeenCalled();
      expect(mockFallbackRunner.whenReady).toHaveBeenCalledTimes(1);
    });

    it("probes /api/run/health automatically when subscribeStatus attaches to an idle remote adapter", async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: vi.fn().mockResolvedValue({
          status: "ok",
          supportedLanguages: ["python", "cpp"],
        }),
      });

      const adapter = new RemoteRunnerAdapter({
        language: "cpp",
        fallbackRunner: mockFallbackRunner,
        runnerMode: "remote",
        fetchFn: fetchMock as any,
      });

      const statuses: string[] = [];
      const unsub = adapter.subscribeStatus((s) => statuses.push(s));

      await vi.waitFor(() => {
        expect(statuses).toContain("ready");
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(mockFallbackRunner.subscribeStatus).not.toHaveBeenCalled();
      unsub();
    });
  });
});
