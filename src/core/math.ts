export interface RenderMathOptions {
  throwOnError?: boolean;
}

const KATEX_CSS_URL = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css';
const KATEX_CSS_INTEGRITY = 'sha384-n8MVd4RsNIU0tAv4ct0nTaAbDJwPJzDEaqSD1odI+WdtXRGWt2kTvGFasHpSy3SV';
const KATEX_JS_URL = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js';
const KATEX_JS_INTEGRITY = 'sha384-XjKyOOlGwcjNTAIQHIpgOno0Hl1YQqzUOEleOLALmuqehneUG+vnGctmUb0ZY0l8';
const KATEX_AUTO_RENDER_URL = 'https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js';
const KATEX_AUTO_RENDER_INTEGRITY = 'sha384-+VBxd3r6XgURycqtZ117nYw44OOcIax56Z4dCRWbxyPt0Koah1uHoK0o4+/RRE05';

const pendingElements = new Set<HTMLElement>();
let katexLoadPromise: Promise<void> | null = null;

function containsMathDelimiters(text: string): boolean {
  return text.includes('$') || text.includes('\\(') || text.includes('\\[');
}

function loadScript(src: string, integrity: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`) as HTMLScriptElement | null;
    if (existing) {
      if (existing.dataset.loaded === 'true') {
        resolve();
        return;
      }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = src;
    script.integrity = integrity;
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.addEventListener('load', () => {
      script.dataset.loaded = 'true';
      resolve();
    }, { once: true });
    script.addEventListener('error', () => reject(new Error(`Failed to load ${src}`)), { once: true });
    document.head.appendChild(script);
  });
}

function ensureKatexStylesheet(): void {
  if (document.querySelector(`link[href="${KATEX_CSS_URL}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = KATEX_CSS_URL;
  link.integrity = KATEX_CSS_INTEGRITY;
  link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
}

function applyRenderMath(element: HTMLElement, options?: RenderMathOptions): void {
  try {
    (window as any).renderMathInElement(element, {
      delimiters: [
        { left: '$$', right: '$$', display: true },
        { left: '$', right: '$', display: false },
        { left: '\\(', right: '\\)', display: false },
        { left: '\\[', right: '\\]', display: true },
      ],
      throwOnError: options?.throwOnError ?? false,
    });
  } catch {
    // Ignore KaTeX rendering errors on malformed math
  }
}

function flushPendingElements(options?: RenderMathOptions): void {
  if (typeof (window as any).renderMathInElement !== 'function') return;
  for (const el of pendingElements) {
    if (el.isConnected) {
      applyRenderMath(el, options);
    }
  }
  pendingElements.clear();
}

function ensureKatexLoaded(options?: RenderMathOptions): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (typeof (window as any).renderMathInElement === 'function') {
    flushPendingElements(options);
    return;
  }

  if (!katexLoadPromise) {
    ensureKatexStylesheet();
    katexLoadPromise = loadScript(KATEX_JS_URL, KATEX_JS_INTEGRITY)
      .then(() => loadScript(KATEX_AUTO_RENDER_URL, KATEX_AUTO_RENDER_INTEGRITY))
      .then(() => {
        flushPendingElements(options);
      })
      .catch(() => {
        katexLoadPromise = null;
      });
  } else {
    void katexLoadPromise.then(() => flushPendingElements(options));
  }
}

export function warmKatex(): void {
  ensureKatexLoaded();
}

export function renderMath(element: HTMLElement, options?: RenderMathOptions): void {
  if (!element) return;
  if (!containsMathDelimiters(element.textContent || '')) return;

  if (typeof (window as any).renderMathInElement === 'function') {
    applyRenderMath(element, options);
  } else {
    pendingElements.add(element);
    ensureKatexLoaded(options);
  }
}

