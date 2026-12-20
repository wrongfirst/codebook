import hljs from 'highlight.js/lib/core';
import type { LanguageFn } from 'highlight.js';
import { escapeHtml } from './markdown';

const languageLoaders: Record<string, () => Promise<{ default: LanguageFn }>> = {
  bash: () => import('highlight.js/lib/languages/bash'),
  sh: () => import('highlight.js/lib/languages/bash'),
  shell: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  'c++': () => import('highlight.js/lib/languages/cpp'),
  diff: () => import('highlight.js/lib/languages/diff'),
  go: () => import('highlight.js/lib/languages/go'),
  golang: () => import('highlight.js/lib/languages/go'),
  ini: () => import('highlight.js/lib/languages/ini'),
  toml: () => import('highlight.js/lib/languages/ini'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  js: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  md: () => import('highlight.js/lib/languages/markdown'),
  ocaml: () => import('highlight.js/lib/languages/ocaml'),
  ml: () => import('highlight.js/lib/languages/ocaml'),
  plaintext: () => import('highlight.js/lib/languages/plaintext'),
  text: () => import('highlight.js/lib/languages/plaintext'),
  txt: () => import('highlight.js/lib/languages/plaintext'),
  python: () => import('highlight.js/lib/languages/python'),
  py: () => import('highlight.js/lib/languages/python'),
  sql: () => import('highlight.js/lib/languages/sql'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  ts: () => import('highlight.js/lib/languages/typescript'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
  yml: () => import('highlight.js/lib/languages/yaml'),
};

const canonicalName: Record<string, string> = {
  sh: 'bash',
  shell: 'bash',
  'c++': 'cpp',
  golang: 'go',
  toml: 'ini',
  js: 'javascript',
  md: 'markdown',
  ml: 'ocaml',
  text: 'plaintext',
  txt: 'plaintext',
  py: 'python',
  ts: 'typescript',
  yml: 'yaml',
};

const loadingLanguages = new Map<string, Promise<boolean>>();

async function ensureLanguageLoaded(lang: string): Promise<string | null> {
  const normalized = lang.trim().toLowerCase();
  if (!normalized) return null;

  const target = canonicalName[normalized] || normalized;
  if (hljs.getLanguage(target)) return target;

  const loader = languageLoaders[normalized] || languageLoaders[target];
  if (!loader) return null;

  let pending = loadingLanguages.get(target);
  if (!pending) {
    pending = loader()
      .then((mod) => {
        if (!hljs.getLanguage(target)) {
          hljs.registerLanguage(target, mod.default);
        }
        return true;
      })
      .catch(() => false)
      .finally(() => {
        loadingLanguages.delete(target);
      });
    loadingLanguages.set(target, pending);
  }

  const ok = await pending;
  return ok ? target : null;
}

export function highlightCodeSnippet(code: string, lang?: string): string {
  const normalized = (lang || '').trim().toLowerCase();
  const target = canonicalName[normalized] || normalized;

  if (target && hljs.getLanguage(target)) {
    try {
      return hljs.highlight(code, { language: target, ignoreIllegals: true }).value;
    } catch {
      return escapeHtml(code);
    }
  }

  return escapeHtml(code);
}

export async function warmHighlighter(lang?: string): Promise<void> {
  if (!lang) return;
  await ensureLanguageLoaded(lang);
}

export async function highlightCodeBlocksInElement(
  root: HTMLElement,
  options?: { allowDetached?: boolean }
): Promise<void> {
  const allowDetached = options?.allowDetached ?? false;
  if (!root || (!allowDetached && !root.isConnected)) return;

  const blocks = Array.from(root.querySelectorAll<HTMLElement>('pre > code.hljs'));
  if (blocks.length === 0) return;

  const blocksWithLang: Array<{ el: HTMLElement; lang: string }> = [];
  const distinctLangs = new Set<string>();

  for (const el of blocks) {
    if (el.dataset.highlighted === 'yes') continue;
    const match = el.className.match(/\blanguage-([^\s]+)/i);
    if (!match) continue;
    const lang = match[1].toLowerCase();
    blocksWithLang.push({ el, lang });
    distinctLangs.add(lang);
  }

  if (blocksWithLang.length === 0) return;

  await Promise.all(Array.from(distinctLangs).map((lang) => ensureLanguageLoaded(lang)));

  if (!allowDetached && !root.isConnected) return;

  for (const { el, lang } of blocksWithLang) {
    if ((!allowDetached && !el.isConnected) || el.dataset.highlighted === 'yes') continue;
    const target = canonicalName[lang] || lang;
    if (!hljs.getLanguage(target)) continue;
    try {
      el.innerHTML = hljs.highlight(el.textContent || '', {
        language: target,
        ignoreIllegals: true,
      }).value;
      el.dataset.highlighted = 'yes';
    } catch {
      // Leave plain escaped code in place on highlight error
    }
  }
}

