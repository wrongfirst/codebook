import './input.css';
import { store, ensureSettingsDecrypted } from './core/store';
import {
    exercises,
    curriculum,
    getExerciseDisplayNumber,
    loadProblemDescription,
    loadExerciseTemplate,
    prefetchExercise,
} from './exercises/exercise-registry';
import { parseMarkdown, escapeHtml } from './core/markdown';
import { renderMath, warmKatex } from './core/math';

//module imports
import { elements } from './core/elements';

//ui
import { ICONS } from './ui/icons';
import { status } from './ui/status';
import { showPopup } from './ui/popup';
import { initBranding } from './ui/branding';
import { initCourseSwitcher } from './ui/courseSwitcher';
import { renderSidebar, initSidebar } from './ui/sidebar';
import { renderProgressBar } from './ui/progressBar';
import { setupResize } from './ui/resize';
import { initTabs } from './ui/tabs';
import { initNavigation } from './ui/navigation';
import { resetEditorText } from './ui/resetEditorText';
import { setupCopyCodeButton } from './ui/copyCode';
import { setupFormatCodeButton } from './ui/formatCode';
import { initShortcuts } from './ui/shortcuts';
import { createLazyLoader } from './ui/lazy';
import { isFeatureEnabled } from './core/features';
import { renderLanguageSelector, resolveEffectiveLanguageId } from './ui/languageSelector';
import { loadLanguageExtension, prefetchInactiveLanguageAssets } from './languages/language-registry';

//freeze fetch to prevent monkey-patching by injected scripts 
Object.defineProperty(window, 'fetch', { value: window.fetch, writable: false, configurable: false });

//lazy loaders for Wave 2 (editor + syntax) and Wave 3 (runner + highlighter)
type EditorModule = typeof import('./core/editor');
let loadedEditorModule: EditorModule | null = null;
const loadEditor = createLazyLoader(async () => {
    const mod = await import('./core/editor');
    loadedEditorModule = mod;
    return mod;
});
const loadRunner = createLazyLoader(() => import('./core/runner'));
const loadLanguageModule = createLazyLoader(() => import('./language'));
type HighlighterModule = typeof import('./core/highlighter');
let loadedHighlighterModule: HighlighterModule | null = null;
const loadHighlighter = createLazyLoader(async () => {
    const mod = await import('./core/highlighter');
    loadedHighlighterModule = mod;
    return mod;
});

function perfMark(name: string): void {
    try {
        performance?.mark?.(name);
    } catch {
        // Ignore environments without User Timing API
    }
}

function loadGoogleFontsAsync(): void {
    const href = 'https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap';
    if (document.querySelector(`link[href="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
}

//initialisation
initBranding();
initShortcuts();

//render Run button icon immediately in Wave 1 (disabled until Wave 3 runner is ready)
if (elements.runBtn) {
    elements.runBtn.innerHTML = `<span class="btn-icon-accent">${ICONS.STOP}</span><span>Run</span>`;
}

//lazy-loaded modals: render visible chrome icons immediately, load modules on first click
if (elements.settingsBtn) {
    elements.settingsBtn.innerHTML = ICONS.SETTINGS;
    const loadSettings = createLazyLoader(() => import('./ui/settings'));
    elements.settingsBtn.addEventListener('click', () => {
        void loadSettings().then((m) => m.openSettingsModal());
    });
}

if (elements.resetProgressBtn) {
    elements.resetProgressBtn.innerHTML = ICONS.RESET;
    const loadResetProgress = createLazyLoader(() => import('./ui/resetProgress'));
    elements.resetProgressBtn.addEventListener('click', () => {
        void loadResetProgress().then((m) => m.openResetProgressDialog());
    });
}

if (isFeatureEnabled('cloud')) {
    void Promise.all([
        import('./ui/authWidget'),
        import('./ui/proUpgradeModal'),
        import('./core/sync/cloudSync'),
    ])
        .then(([authWidget, proUpgrade, cloudSync]) => {
            authWidget.initAuthWidget();
            proUpgrade.initProUpgradeModal();
            cloudSync.initCloudSync();
        })
        .catch((err) => {
            console.warn('[main] Failed to initialize cloud modules:', err);
        });
}

//load speedrun modal only in dev environments
if (import.meta.env.DEV) {
    import('./ui/speedrunModal').then(m => m.initSpeedrunButton());
}

const switchTab = initTabs(
    elements.tabs.problem,
    elements.tabs.code,
    elements.problemAndChatPanel,
    elements.editorOutputPanel
);

const navActions = initNavigation(
    elements.nav.prev,
    elements.nav.next,
    store,
    switchTab
);

initSidebar();

//theme
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    loadedEditorModule?.updateEditorTheme(e.matches);
    render();
});

//render
let lastRenderedExerciseId: string | null = null;
let lastRenderedLanguageId: string | null = null;
let lastRenderedCompletedIds: string[] = [];
let lastRenderedSavedCode: string | null = null;
let descriptionRenderSeq = 0;
let editorSyncSeq = 0;
let wave2Scheduled = false;
let wave3WarmupStarted = false;

function prefetchNextExercise(exerciseId: string, languageId: string): void {
    const idx = exercises.findIndex(e => e.id === exerciseId);
    if (idx !== -1 && idx + 1 < exercises.length) {
        prefetchExercise(exercises[idx + 1].id, languageId, { speculative: true });
    }
}

async function syncEditorForCurrentExercise(
    exerciseId: string,
    languageId: string,
    seq: number
): Promise<void> {
    const [editorMod, initialCode, languageExtension] = await Promise.all([
        loadEditor(),
        loadExerciseTemplate(exerciseId, languageId),
        loadLanguageExtension(languageId),
    ]);

    if (seq !== editorSyncSeq) return;
    const { activeLessonSlug, currentLanguageId } = store.getState();
    if (activeLessonSlug !== exerciseId || currentLanguageId !== languageId) return;

    const code = store.getState().getUserCode(exerciseId, languageId) || initialCode;
    editorMod.loadExerciseCode(exerciseId, languageId, code, languageExtension);
}

function schedulePostWave1Boot(): void {
    if (wave2Scheduled) return;
    wave2Scheduled = true;

    const startDeferredWaves = () => {
        // Non-blocking Google Fonts swap
        loadGoogleFontsAsync();

        // Wave 2: mount CodeMirror editor with active exercise template + language syntax/linter
        const { activeLessonSlug, currentLanguageId } = store.getState();
        const seq = ++editorSyncSeq;

        // Wave 3: initialize language runner + warm shared renderers + prefetch next lesson
        const startWave3 = () => {
            perfMark('wave2:editor-ready');

            if (!wave3WarmupStarted) {
                wave3WarmupStarted = true;
                const { activeLessonSlug: curExId, currentLanguageId: curLangId } = store.getState();
                // Warm shared renderers once in parallel with runner init (no-op if Wave 1 already loaded them)
                void loadHighlighter()
                    .then((m) => m.warmHighlighter(curLangId))
                    .catch(() => { });
                warmKatex();
                prefetchNextExercise(curExId, curLangId);
            }

            void Promise.all([loadRunner(), loadLanguageModule()])
                .then(([{ runner }, { activeRunner }]) => {
                    runner.init();
                    return activeRunner.whenReady?.();
                })
                .then(() => {
                    perfMark('wave3:runner-ready');
                    const scheduleBackgroundPrefetch = () => {
                        const currentLang = store.getState().currentLanguageId;
                        prefetchInactiveLanguageAssets(currentLang).catch(() => { });
                    };

                    if ('requestIdleCallback' in window) {
                        (window as any).requestIdleCallback(scheduleBackgroundPrefetch, { timeout: 8000 });
                    } else {
                        setTimeout(scheduleBackgroundPrefetch, 2000);
                    }
                })
                .catch((err) => {
                    console.warn('[main] Active runner initialization or prefetch deferred:', err);
                });
        };

        void syncEditorForCurrentExercise(activeLessonSlug, currentLanguageId, seq)
            .catch((err) => {
                console.warn('[main] Wave 2 editor mount failed:', err);
            })
            .finally(startWave3);
    };

    if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => startDeferredWaves());
    } else {
        setTimeout(startDeferredWaves, 0);
    }
}

function render() {
    const { activeLessonSlug, currentLanguageId, completedSlugs } = store.getState();

    const prevExerciseId = lastRenderedExerciseId;
    const prevLanguageId = lastRenderedLanguageId;
    const prevSavedCode = lastRenderedSavedCode;

    const currentEx = exercises.find(e => e.id === activeLessonSlug);
    if (!currentEx) return;

    // Resolve unsupported language fallback synchronously before rendering/syncing to avoid a double render
    const effectiveLanguageId = resolveEffectiveLanguageId(currentEx, currentLanguageId);
    if (effectiveLanguageId !== currentLanguageId) {
        store.getState().setLanguage(effectiveLanguageId, { updatePreference: false });
        return;
    }

    const savedUserCode = store.getState().getUserCode(activeLessonSlug, currentLanguageId) ?? null;

    const isInitial = prevExerciseId === null || prevLanguageId === null;
    const isExerciseChanged = prevExerciseId !== null && activeLessonSlug !== prevExerciseId;
    const isLanguageChanged = prevLanguageId !== null && currentLanguageId !== prevLanguageId;
    const isCompletedChanged = completedSlugs.length !== lastRenderedCompletedIds.length ||
        completedSlugs.some((id, idx) => id !== lastRenderedCompletedIds[idx]);
    const isUserCodeChanged = !isInitial && !isExerciseChanged && !isLanguageChanged && savedUserCode !== prevSavedCode;

    //render only on key changes and not when say chat responses are streaming in
    if (!isInitial && !isExerciseChanged && !isLanguageChanged && !isCompletedChanged && !isUserCodeChanged) {
        return;
    }

    lastRenderedExerciseId = activeLessonSlug;
    lastRenderedLanguageId = currentLanguageId;
    lastRenderedCompletedIds = [...completedSlugs];
    lastRenderedSavedCode = savedUserCode;

    // If exercise or language changed (or initial load), update problem statement, language selector and editor
    if (isInitial || isExerciseChanged || isLanguageChanged) {
        const displayNum = getExerciseDisplayNumber(currentEx.id);
        const headerTitle = displayNum ? `${displayNum} ${currentEx.title}` : currentEx.title;
        const titleHtml = `<h1 class="text-2xl md:text-3xl font-bold mb-4 md:mb-6 text-fg-primary">${escapeHtml(headerTitle)}</h1>`;

        if (isInitial || isExerciseChanged) {
            const seq = ++descriptionRenderSeq;
            const renderDescriptionContent = async (markdown: string) => {
                if (seq !== descriptionRenderSeq || !elements.description.desktop) return;
                const descHtml = parseMarkdown(markdown);
                const staging = document.createElement('div');
                staging.innerHTML = titleHtml + descHtml;
                renderMath(staging);

                // If highlighter is already warmed, highlight off-DOM before swapping for a single atomic paint
                if (loadedHighlighterModule) {
                    await loadedHighlighterModule.highlightCodeBlocksInElement(staging, { allowDetached: true });
                    if (seq !== descriptionRenderSeq || !elements.description.desktop) return;
                    elements.description.desktop.replaceChildren(...staging.childNodes);
                } else {
                    elements.description.desktop.replaceChildren(...staging.childNodes);
                    const targetEl = elements.description.desktop;
                    void loadHighlighter().then((m) => {
                        if (seq !== descriptionRenderSeq) return;
                        return m.highlightCodeBlocksInElement(targetEl);
                    });
                }

                if (isInitial) {
                    perfMark('wave1:paint');
                } else {
                    prefetchNextExercise(currentEx.id, currentLanguageId);
                }
            };

            if (currentEx.description) {
                void renderDescriptionContent(currentEx.description);
            } else {
                // Only show title-only placeholder on initial empty boot; on lesson switches keep previous content until ready
                if (isInitial && elements.description.desktop) {
                    elements.description.desktop.innerHTML = titleHtml;
                }
                void loadProblemDescription(currentEx.id).then(renderDescriptionContent);
            }
        }

        if (isExerciseChanged && elements.chat.scrollContainer) {
            elements.chat.scrollContainer.scrollTop = 0;
        }

        //update problem pane chapter header
        if (elements.problemChapterTitle) {
            const currentChapter = curriculum.find(c => c.exercises.some(e => e.id === currentEx.id));
            elements.problemChapterTitle.textContent = currentChapter?.title ?? '';
        }

        //update nav
        if (navActions) navActions.updateNavState(activeLessonSlug);

        //language selector
        renderLanguageSelector(elements.languageSelectorContainer, currentEx);

        // On initial load, defer editor + runner until after Wave 1 paints; on subsequent switches, sync immediately
        if (isInitial) {
            schedulePostWave1Boot();
        } else {
            const seq = ++editorSyncSeq;
            void syncEditorForCurrentExercise(activeLessonSlug, currentLanguageId, seq);
        }

        //reset output on exercise or language switch
        if (isExerciseChanged || isLanguageChanged) {
            elements.output.textContent = "// Ready...";
            const statusSeq = editorSyncSeq;
            void loadLanguageModule().then(({ activeRunner }) => {
                if (statusSeq !== editorSyncSeq) return;
                if (activeRunner.getStatus?.() === 'ready') {
                    status.setReady();
                }
            });
        }
    } else if (isUserCodeChanged && loadedEditorModule) {
        // In-place update of editor code when store changes externally (e.g. backup restore or Gist pull)
        if (savedUserCode !== null) {
            loadedEditorModule.setEditorCode(savedUserCode);
        } else {
            const seq = ++editorSyncSeq;
            void syncEditorForCurrentExercise(activeLessonSlug, currentLanguageId, seq);
        }
    }

    //sidebar & progress (updates on exercise switch or completion changes)
    renderSidebar(elements.sidebar.list, curriculum, activeLessonSlug, completedSlugs);
    renderProgressBar(elements.progressContainer, curriculum, activeLessonSlug, completedSlugs);
}


//event listeners
store.subscribe(render);

//run button
elements.runBtn.addEventListener('click', () => {
    void loadRunner().then((m) => m.runner.run());
});

//format button
if (elements.formatCodeBtn) {
    setupFormatCodeButton(elements.formatCodeBtn, () => loadedEditorModule?.formatEditorCode() ?? false);
}

//copy button
if (elements.copyCodeBtn) {
    setupCopyCodeButton(elements.copyCodeBtn, () => loadedEditorModule?.getCode() ?? '');
}

//reset button
if (elements.resetBtn) {
    resetEditorText(elements.resetBtn, ICONS.TRASH, () => {
        const { activeLessonSlug, currentLanguageId } = store.getState();
        const currentEx = exercises.find(e => e.id === activeLessonSlug);
        if (!currentEx) return;
        void Promise.all([
            loadExerciseTemplate(activeLessonSlug, currentLanguageId),
            loadEditor(),
        ]).then(([initialCode, editorMod]) => {
            editorMod.setEditorCode(initialCode);
            store.getState().saveUserCode(activeLessonSlug, currentLanguageId, initialCode);
            showPopup('Reset to starter code');
        });
    });
}

//clear output
if (elements.clearOutputBtn) {
    elements.clearOutputBtn.innerHTML = ICONS.TRASH;
    elements.clearOutputBtn.addEventListener('click', () => {
        if (elements.output) elements.output.textContent = "";
    });
}

//routing
const navigateToFirstExercise = () => {
    const firstExId = exercises[0]?.id;
    if (firstExId) {
        window.location.hash = `#${firstExId}`;
        store.getState().setCurrent(firstExId);
    }
};

//header course switcher (falls back to navigating to first exercise when directory.json is unavailable)
initCourseSwitcher(navigateToFirstExercise);

window.addEventListener('hashchange', () => {
    const id = window.location.hash.slice(1);
    if (exercises.find(e => e.id === id)) {
        store.getState().setCurrent(id);
    } else if (!id && exercises.length > 0) {
        store.getState().setCurrent(exercises[0].id);
    }
});

//resize logic
setupResize(elements.resize.dragHDesktop, elements.resize.paneProblem, 'horizontal');
setupResize(elements.resize.dragVOutput, elements.resize.paneOutput, 'vertical', true);


//startup: setup initial state before Wave 1 render
const hashId = window.location.hash.slice(1);
const storedExerciseId = store.getState().activeLessonSlug;

if (hashId && exercises.some(e => e.id === hashId)) {
    store.getState().setCurrent(hashId);
} else if (storedExerciseId && exercises.some(e => e.id === storedExerciseId)) {
    history.replaceState(null, '', `#${storedExerciseId}`);
} else if (exercises.length > 0) {
    store.getState().setCurrent(exercises[0].id);
    history.replaceState(null, '', `#${exercises[0].id}`);
}

//initial render
render();

//lazy-load Rubber Duck chat panel only when enabled (on startup or when toggled on later)
let chatPanelLoaded = false;
let unsubChatBootstrap: (() => void) | null = null;
const ensureChatPanelLoaded = () => {
    if (chatPanelLoaded || !store.getState().chatSettings?.enabled) return;
    chatPanelLoaded = true;
    void import('./ui/chatPanel')
        .then((m) => {
            m.initChatPanel();
            unsubChatBootstrap?.();
            unsubChatBootstrap = null;
        })
        .catch((err) => {
            chatPanelLoaded = false;
            console.warn('[main] Failed to initialize chat panel:', err);
        });
};
unsubChatBootstrap = store.subscribe(ensureChatPanelLoaded);
ensureChatPanelLoaded();

//kick off background credential decryption and startup sync (non-blocking, lazy-loaded when sync/OAuth is active)
ensureSettingsDecrypted(store)
    .then(() => {
        const { gistSyncSettings } = store.getState();
        const hasOAuthCode = new URLSearchParams(window.location.search).has('code');
        const hasSyncConfig = Boolean(gistSyncSettings?.enabled && gistSyncSettings?.token);
        if (hasOAuthCode || hasSyncConfig) {
            return import('./core/sync/syncManager').then((m) => m.runStartupSync());
        }
    })
    .catch((err) => {
        console.warn('[main] Startup decryption or sync check failed:', err);
    });

