import { siteConfig } from "../core/siteConfig";
import type { Extension } from "@codemirror/state";
import type { CodeRunner } from "../core/types";
import type { LanguageMetadata } from "./types";
import { createRemoteRunnerAdapter } from "./remote-adapter";

// Discover metadata synchronously for immediate UI rendering
const metadataModules = import.meta.glob<{
  metadata?: LanguageMetadata;
  default?: LanguageMetadata;
}>("./*/metadata.ts", { eager: true });

// Discover adapters, syntax, and linters lazily (loaded on-demand for active language)
const adapterModules = import.meta.glob<{
  runner?: CodeRunner;
  default?: CodeRunner;
  [key: string]: any;
}>("./*/adapter.ts");

const syntaxModules = import.meta.glob<{
  syntaxExtension?: Extension;
  lintExtension?: Extension;
  default?: Extension;
}>("./*/syntax.ts");

const linterModules = import.meta.glob<{ lintExtension?: Extension; default?: Extension }>(
  "./*/linter.ts",
);

// Maps for metadata, syntax, and linters
const metadataMap = new Map<string, LanguageMetadata>();
const syntaxMap = new Map<string, Extension>();
const linterMap = new Map<string, Extension>();

for (const path in metadataModules) {
  const match = path.match(/\.\/([^/]+)\/metadata\.ts$/);
  if (!match) continue;
  const langId = match[1];

  const metaMod = metadataModules[path];
  const metadata = metaMod.metadata || metaMod.default;

  if (metadata) {
    metadataMap.set(langId, metadata);
  }

}

// Extract site config for enabled languages & default language
const config = siteConfig;
const allDiscoveredIds = Array.from(metadataMap.keys());

const rawLanguages: string[] = Array.isArray(config.languages)
  ? config.languages
  : config.default_language
    ? [config.default_language]
    : allDiscoveredIds;

export const enabledLanguageIds = rawLanguages.filter((id) => metadataMap.has(id));

export const defaultLanguageId: string =
  config.default_language ||
  (enabledLanguageIds.length > 0 ? enabledLanguageIds[0] : allDiscoveredIds[0] || "");

// Cache for loaded CodeRunner instances and pending load promises
const runnerCache = new Map<string, CodeRunner>();
const runnerLoadPromises = new Map<string, Promise<CodeRunner>>();

export function isMobileDevice(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;

  const nav = navigator as any;

  // 1. Direct hardware memory constraint detection (devices with <= 4GB RAM)
  if (typeof nav.deviceMemory === "number" && nav.deviceMemory <= 4) {
    return true;
  }

  // 2. Modern Client Hints API
  if (nav.userAgentData?.mobile !== undefined) {
    return Boolean(nav.userAgentData.mobile);
  }

  // 3. Media Query (coarse touch pointer + mobile viewport)
  if (typeof window.matchMedia === "function") {
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    const isMobileWidth = window.matchMedia("(max-width: 768px)").matches;
    if (isTouch && isMobileWidth) return true;
  }

  // 4. Fallback touch and screen check
  const isSmallScreen = typeof window.innerWidth === "number" && window.innerWidth <= 768;
  const hasTouch = typeof nav.maxTouchPoints === "number" && nav.maxTouchPoints > 1;
  return isSmallScreen && hasTouch;
}

// Track active heavy language runners for LRU eviction
const activeHeavyRunners: string[] = [];
const evictionTimers = new Map<string, ReturnType<typeof setTimeout>>();

const EASING_GRACE_PERIOD_MS = 300_000; // 300 seconds (5 minutes)

function terminateRunner(id: string): void {
  const timer = evictionTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    evictionTimers.delete(id);
  }

  const idx = activeHeavyRunners.indexOf(id);
  if (idx !== -1) {
    activeHeavyRunners.splice(idx, 1);
  }

  const runner = runnerCache.get(id);
  if (runner && typeof runner.terminate === "function") {
    try {
      runner.terminate();
    } catch (err) {
      console.warn(`[LanguageRegistry] Failed to terminate runner '${id}':`, err);
    }
  }
}

export function notifyLanguageActivated(id: string): void {
  const meta = metadataMap.get(id);
  if (!meta || meta.weight !== "heavy") return;

  // 1. Cancel any pending eviction timer for this re-activated language
  if (evictionTimers.has(id)) {
    clearTimeout(evictionTimers.get(id));
    evictionTimers.delete(id);
  }

  // 2. Move activated language to the end of MRU list
  const idx = activeHeavyRunners.indexOf(id);
  if (idx !== -1) {
    activeHeavyRunners.splice(idx, 1);
  }
  activeHeavyRunners.push(id);

  // 3. Schedule 5-minute grace-period easing for inactive runners exceeding steady limit
  const steadyLimit = isMobileDevice() ? 1 : 2;
  const excessCount = activeHeavyRunners.length - steadyLimit;
  if (excessCount > 0) {
    for (let i = 0; i < excessCount; i++) {
      const candidateId = activeHeavyRunners[i];
      if (candidateId && candidateId !== id && !evictionTimers.has(candidateId)) {
        const timer = setTimeout(() => {
          evictionTimers.delete(candidateId);
          const currentIdx = activeHeavyRunners.indexOf(candidateId);
          if (currentIdx !== -1 && currentIdx < activeHeavyRunners.length - steadyLimit) {
            terminateRunner(candidateId);
          }
        }, EASING_GRACE_PERIOD_MS);
        evictionTimers.set(candidateId, timer);
      }
    }
  }
}

export function getEnabledLanguages(): LanguageMetadata[] {
  return enabledLanguageIds
    .map((id) => metadataMap.get(id))
    .filter((meta): meta is LanguageMetadata => meta !== undefined);
}

export function getLanguageMetadata(id: string): LanguageMetadata | undefined {
  return metadataMap.get(id);
}

export function getLoadedLanguageRunner(id: string): CodeRunner | null {
  return runnerCache.get(id) || null;
}

let lintHelperPromise: Promise<typeof import('./lint-helper')> | null = null;
function loadLintHelper(): Promise<typeof import('./lint-helper')> {
  if (!lintHelperPromise) {
    lintHelperPromise = import('./lint-helper').then((mod) => {
      mod.setLanguageRunnerLookup(getLoadedLanguageRunner);
      return mod;
    });
  }
  return lintHelperPromise;
}

export async function loadLanguageRunner(id: string): Promise<CodeRunner> {
  if (!enabledLanguageIds.includes(id)) {
    throw new Error(
      `Language '${id}' is not enabled in site.toml.\n` +
        `Enabled languages: ${enabledLanguageIds.join(", ")}`,
    );
  }

  if (runnerCache.has(id)) {
    return runnerCache.get(id)!;
  }

  if (runnerLoadPromises.has(id)) {
    return runnerLoadPromises.get(id)!;
  }

  const adapterPath = `./${id}/adapter.ts`;
  const importFn = adapterModules[adapterPath];
  if (!importFn) {
    throw new Error(
      `Adapter module for language '${id}' is not registered under 'src/languages/${id}/adapter.ts'.`,
    );
  }

  const promise = importFn()
    .then((adapterMod) => {
      const rawRunner = adapterMod.runner || adapterMod.default || Object.values(adapterMod)[0];
      if (!rawRunner) {
        throw new Error(`Failed to find CodeRunner export in 'src/languages/${id}/adapter.ts'.`);
      }
      const runner = createRemoteRunnerAdapter(id, rawRunner);
      runnerCache.set(id, runner);
      runnerLoadPromises.delete(id);
      return runner;
    })
    .catch((err) => {
      runnerLoadPromises.delete(id);
      throw err;
    });

  runnerLoadPromises.set(id, promise);
  return promise;
}

export async function loadLanguageLinter(id: string): Promise<Extension | undefined> {
  if (linterMap.has(id)) {
    return linterMap.get(id);
  }

  const linterPath = `./${id}/linter.ts`;
  const linterLoader = linterModules[linterPath];
  if (linterLoader) {
    const linterMod = await linterLoader();
    const linter = linterMod.lintExtension || linterMod.default;
    if (linter) {
      linterMap.set(id, linter);
      return linter;
    }
  }

  const { createDynamicLanguageLinter } = await loadLintHelper();
  const autoLinter = createDynamicLanguageLinter(id);
  linterMap.set(id, autoLinter);
  return autoLinter;
}

export async function loadLanguageExtension(id: string): Promise<Extension> {
  let syntax = syntaxMap.get(id);
  if (!syntax) {
    const syntaxPath = `./${id}/syntax.ts`;
    const syntaxLoader = syntaxModules[syntaxPath];
    if (syntaxLoader) {
      const syntaxMod = await syntaxLoader();
      syntax = syntaxMod.syntaxExtension || syntaxMod.default;
      if (syntax) {
        syntaxMap.set(id, syntax);
      }
    }
  }

  const linter = await loadLanguageLinter(id);
  const extensions: Extension[] = [];
  if (syntax) extensions.push(syntax);
  if (linter) extensions.push(linter);
  return extensions;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const prefetchedUrls = new Set<string>();

function prefetchUrl(url: string): void {
  if (!url || prefetchedUrls.has(url) || typeof document === "undefined") return;
  prefetchedUrls.add(url);
  try {
    if ("fetch" in window) {
      fetch(url, { mode: "cors", priority: "low" as any }).catch(() => {});
    } else {
      const link = document.createElement("link");
      link.rel = "prefetch";
      link.href = url;
      document.head.appendChild(link);
    }
  } catch {}
}

let isPrefetching = false;

/**
 * Downloads adapter bundles and CDN compiler assets into browser HTTP cache
 * during browser idle time, without creating Web Workers or allocating WebAssembly RAM.
 */
export async function prefetchInactiveLanguageAssets(activeLangId?: string): Promise<void> {
  if (isPrefetching) return;
  isPrefetching = true;

  const activeId = activeLangId || defaultLanguageId;
  const otherLangIds = enabledLanguageIds.filter((id) => id !== activeId);

  for (const langId of otherLangIds) {
    try {
      await sleep(200);

      // 1. Prefetch the dynamic adapter JS module (adapter is lazy, so no worker is spawned)
      const adapterPath = `./${langId}/adapter.ts`;
      const importFn = adapterModules[adapterPath];
      if (importFn) {
        await importFn().catch(() => {});
      }

      // 2. Prefetch heavy external CDN compiler scripts declared in metadata
      const meta = metadataMap.get(langId);
      if (meta?.prefetchUrls) {
        for (const url of meta.prefetchUrls) {
          prefetchUrl(url);
        }
      }
    } catch (err) {
      console.warn(`[LanguageRegistry] Asset prefetch for '${langId}' deferred:`, err);
    }
  }
}
