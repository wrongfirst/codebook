import curriculumConfig from './curriculum.yaml';
import { Exercise, Chapter, LanguageVariant, type ExerciseValidator } from '../core/types';
import { enabledLanguageIds } from '../languages/language-registry';
import { flattenCases } from '../languages/canonical';
import type { CanonicalData, FlatCanonicalTestCase } from '../languages/canonical';

// Discover all problem.md files lazily (loaded on-demand for the active exercise)
const problemFiles = import.meta.glob<string>(
  './*/problem.md',
  { query: '?raw', import: 'default' }
);

// Discover all static exercise assets lazily
const exerciseAssets = import.meta.glob<string>(
  './*/assets/*.{png,svg,jpg,jpeg,gif,webp}',
  { import: 'default' }
);

async function resolveExerciseAssets(folder: string, markdown: string): Promise<string> {
  if (!markdown) return '';

  const assetRegexes = [
    /!\[(.*?)\]\(\s*(?:\.\/)?assets\/([^\s)]+)(?:\s+["'](.*?)["'])?\s*\)/g,
    /<img\b([^>]*?)\bsrc=["'](?:\.\/)?assets\/([^"']+)["']([^>]*?)>/gi,
  ];

  const referencedFilenames = new Set<string>();
  for (const regex of assetRegexes) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(markdown)) !== null) {
      referencedFilenames.add(match[2]);
    }
  }

  const resolvedUrls = new Map<string, string>();
  await Promise.all(
    Array.from(referencedFilenames).map(async (filename) => {
      const assetKey = `./${folder}/assets/${filename}`;
      const loader = exerciseAssets[assetKey];
      if (!loader) return;
      try {
        const bundledUrl = await loader();
        if (bundledUrl) resolvedUrls.set(filename, bundledUrl);
      } catch {
        // Ignore missing/failed asset loads
      }
    })
  );

  // 1. Resolve markdown image syntax: ![alt](./assets/filename.ext) or ![alt](assets/filename.ext)
  let resolved = markdown.replace(
    /!\[(.*?)\]\(\s*(?:\.\/)?assets\/([^\s)]+)(?:\s+["'](.*?)["'])?\s*\)/g,
    (match, alt, filename, title) => {
      const bundledUrl = resolvedUrls.get(filename);
      if (!bundledUrl) return match;
      const titleAttr = title ? ` "${title}"` : '';
      return `![${alt}](${bundledUrl}${titleAttr})`;
    }
  );

  // 2. Resolve HTML <img> src attribute: <img src="./assets/filename.ext" ...>
  resolved = resolved.replace(
    /<img\b([^>]*?)\bsrc=["'](?:\.\/)?assets\/([^"']+)["']([^>]*?)>/gi,
    (match, pre, filename, post) => {
      const bundledUrl = resolvedUrls.get(filename);
      if (!bundledUrl) return match;
      return `<img${pre}src="${bundledUrl}"${post}>`;
    }
  );

  return resolved;
}

// Discover canonical-data.json files lazily
const canonicalDataFiles = import.meta.glob<CanonicalData>(
  './*/canonical-data.json',
  { import: 'default' }
);

// Discover colocated language test-runner generators lazily
const testRunnerModules = import.meta.glob<{
  buildTestCode?: (cases: FlatCanonicalTestCase[], meta: CanonicalData) => string;
  default?: (cases: FlatCanonicalTestCase[], meta: CanonicalData) => string;
}>(
  '../languages/*/test-runner.ts'
);

// Discover template, test, and solution files lazily across all exercise subfolders
const templateFiles = import.meta.glob<string>(
  './*/*/template.*',
  { query: '?raw', import: 'default' }
);

const testFiles = import.meta.glob<string>(
  './*/*/test.*',
  { query: '?raw', import: 'default' }
);

const solutionFiles = import.meta.glob<string>(
  './*/*/solution.*',
  { query: '?raw', import: 'default' }
);

type ValidatorModule = {
  default?: ExerciseValidator;
  validate?: ExerciseValidator;
};

// Discover optional exercise-level (shared) and language-level (override) validators lazily
const sharedValidatorFiles = import.meta.glob<ValidatorModule>(
  './*/validator.ts'
);

const sharedValidatorRawFiles = import.meta.glob<string>(
  './*/validator.ts',
  { query: '?raw', import: 'default' }
);

const langValidatorFiles = import.meta.glob<ValidatorModule>(
  './*/*/validator.ts'
);

const langValidatorRawFiles = import.meta.glob<string>(
  './*/*/validator.ts',
  { query: '?raw', import: 'default' }
);

function generateId(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

// Format exercise title from directory name
function formatTitle(folder: string): string {
  return folder
    .split('_')
    .map(w => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

// Build synchronous index of available languages per exercise from glob keys only (no file contents loaded)
const availableLanguagesMap = new Map<string, string[]>();
const templatePathMap = new Map<string, string>();
const testPathMap = new Map<string, string>();
const solutionPathMap = new Map<string, string>();

for (const path of Object.keys(templateFiles)) {
  const match = path.match(/^\.\/([^/]+)\/([^/]+)\/template\..+$/);
  if (!match) continue;
  const [, folder, langId] = match;
  if (!enabledLanguageIds.includes(langId)) continue;

  templatePathMap.set(`${folder}:${langId}`, path);
  const langs = availableLanguagesMap.get(folder) || [];
  if (!langs.includes(langId)) {
    langs.push(langId);
    availableLanguagesMap.set(folder, langs);
  }
}

for (const path of Object.keys(testFiles)) {
  const match = path.match(/^\.\/([^/]+)\/([^/]+)\/test\..+$/);
  if (!match) continue;
  const [, folder, langId] = match;
  testPathMap.set(`${folder}:${langId}`, path);
}

for (const path of Object.keys(solutionFiles)) {
  const match = path.match(/^\.\/([^/]+)\/([^/]+)\/solution\..+$/);
  if (!match) continue;
  const [, folder, langId] = match;
  solutionPathMap.set(`${folder}:${langId}`, path);
}

const rawChapters: Array<{ title: string; id?: string; exercises?: string[] }> =
  curriculumConfig?.chapters
    ? Object.entries(curriculumConfig.chapters).map(([title, exercises]) => ({
        title,
        exercises: Array.isArray(exercises) ? (exercises as string[]) : []
      }))
    : [];

export const curriculum: Chapter[] = rawChapters.map((ch) => {
  const chapterId = ch.id || generateId(ch.title);

  const exerciseList: Exercise[] = (ch.exercises || [])
    .map((folder) => {
      const exId = folder;
      const title = formatTitle(folder);

      const exercise: Exercise = {
        id: exId,
        title,
        description: '',
        variants: {}
      };

      return exercise;
    });

  return {
    id: chapterId,
    title: ch.title,
    exercises: exerciseList
  };
});

export const exercises: Exercise[] = curriculum.flatMap(c => c.exercises);

const descriptionCache = new Map<string, string>();
const descriptionLoadPromises = new Map<string, Promise<string>>();

export async function loadProblemDescription(exerciseId: string): Promise<string> {
  if (descriptionCache.has(exerciseId)) {
    return descriptionCache.get(exerciseId)!;
  }
  if (descriptionLoadPromises.has(exerciseId)) {
    return descriptionLoadPromises.get(exerciseId)!;
  }

  const problemPath = `./${exerciseId}/problem.md`;
  const loader = problemFiles[problemPath];
  if (!loader) {
    descriptionCache.set(exerciseId, '');
    return '';
  }

  const promise = loader()
    .then((raw) => resolveExerciseAssets(exerciseId, raw || ''))
    .then((resolved) => {
      descriptionCache.set(exerciseId, resolved);
      descriptionLoadPromises.delete(exerciseId);
      const ex = exercises.find(e => e.id === exerciseId);
      if (ex) {
        ex.description = resolved;
      }
      return resolved;
    })
    .catch((err) => {
      descriptionLoadPromises.delete(exerciseId);
      throw err;
    });

  descriptionLoadPromises.set(exerciseId, promise);
  return promise;
}

const templateCache = new Map<string, string>();
const templateLoadPromises = new Map<string, Promise<string>>();
const solutionCache = new Map<string, string>();
const solutionLoadPromises = new Map<string, Promise<string>>();
const variantCache = new Map<string, LanguageVariant>();
const variantLoadPromises = new Map<string, Promise<LanguageVariant>>();

export function getExerciseAvailableLanguages(exerciseId: string): string[] {
  return availableLanguagesMap.get(exerciseId) || [];
}

export async function loadExerciseTemplate(exerciseId: string, langId: string): Promise<string> {
  const cacheKey = `${exerciseId}:${langId}`;
  if (templateCache.has(cacheKey)) {
    return templateCache.get(cacheKey)!;
  }
  if (templateLoadPromises.has(cacheKey)) {
    return templateLoadPromises.get(cacheKey)!;
  }

  const templatePath = templatePathMap.get(cacheKey);
  if (!templatePath) {
    return '';
  }

  const promise = templateFiles[templatePath]()
    .catch(() => '')
    .then((raw) => {
      const code = raw || '';
      templateCache.set(cacheKey, code);
      templateLoadPromises.delete(cacheKey);
      return code;
    })
    .catch((err) => {
      templateLoadPromises.delete(cacheKey);
      throw err;
    });

  templateLoadPromises.set(cacheKey, promise);
  return promise;
}

export async function loadExerciseSolution(exerciseId: string, langId: string): Promise<string> {
  const cacheKey = `${exerciseId}:${langId}`;
  if (solutionCache.has(cacheKey)) {
    return solutionCache.get(cacheKey)!;
  }
  if (solutionLoadPromises.has(cacheKey)) {
    return solutionLoadPromises.get(cacheKey)!;
  }

  const solutionPath = solutionPathMap.get(cacheKey);
  if (!solutionPath) {
    return '';
  }

  const promise = solutionFiles[solutionPath]()
    .catch(() => '')
    .then((raw) => {
      const code = raw || '';
      solutionCache.set(cacheKey, code);
      solutionLoadPromises.delete(cacheKey);
      return code;
    })
    .catch((err) => {
      solutionLoadPromises.delete(cacheKey);
      throw err;
    });

  solutionLoadPromises.set(cacheKey, promise);
  return promise;
}

export async function loadExerciseVariant(
  exerciseId: string,
  langId: string,
  options?: { includeSolution?: boolean }
): Promise<LanguageVariant> {
  const cacheKey = `${exerciseId}:${langId}`;
  const includeSolution = Boolean(options?.includeSolution);

  if (variantCache.has(cacheKey)) {
    const cached = variantCache.get(cacheKey)!;
    if (includeSolution && cached.solutionCode === undefined && solutionPathMap.has(cacheKey)) {
      const solutionCode = await loadExerciseSolution(exerciseId, langId);
      if (solutionCode) {
        cached.solutionCode = solutionCode;
      }
    }
    return cached;
  }

  const templatePath = templatePathMap.get(cacheKey);
  if (!templatePath) {
    return { initialCode: '', testCode: '' };
  }

  let basePromise = variantLoadPromises.get(cacheKey);
  if (!basePromise) {
    basePromise = (async (): Promise<LanguageVariant> => {
      const canonicalPath = `./${exerciseId}/canonical-data.json`;
      const canonicalLoader = canonicalDataFiles[canonicalPath];
      const runnerPath = `../languages/${langId}/test-runner.ts`;
      const runnerLoader = testRunnerModules[runnerPath];
      const testPath = testPathMap.get(cacheKey);
      const langValidatorPath = `./${exerciseId}/${langId}/validator.ts`;
      const sharedValidatorPath = `./${exerciseId}/validator.ts`;
      const validatorModLoader = langValidatorFiles[langValidatorPath] || sharedValidatorFiles[sharedValidatorPath];
      const validatorRawLoader = langValidatorRawFiles[langValidatorPath] || sharedValidatorRawFiles[sharedValidatorPath];

      const [
        initialCode,
        canonicalData,
        runnerMod,
        fallbackTestCode,
        validatorMod,
        validatorCode,
      ] = await Promise.all([
        loadExerciseTemplate(exerciseId, langId),
        canonicalLoader ? canonicalLoader().catch(() => undefined) : Promise.resolve(undefined),
        canonicalPath in canonicalDataFiles && runnerLoader ? runnerLoader().catch(() => undefined) : Promise.resolve(undefined),
        testPath ? testFiles[testPath]().catch(() => '') : Promise.resolve(''),
        validatorModLoader ? validatorModLoader().catch(() => undefined) : Promise.resolve(undefined),
        validatorRawLoader ? validatorRawLoader().catch(() => '') : Promise.resolve(''),
      ]);

      let testCode = '';
      if (canonicalData && runnerMod) {
        const buildFn = runnerMod.buildTestCode || runnerMod.default;
        if (buildFn) {
          const cases = flattenCases(canonicalData.cases);
          testCode = buildFn(cases, canonicalData);
        }
      }
      if (!testCode) {
        testCode = fallbackTestCode || '';
      }

      const validateFn = validatorMod?.validate || validatorMod?.default;

      const variant: LanguageVariant = {
        initialCode: initialCode || '',
        testCode,
        ...(validatorCode ? { validatorCode } : {}),
        ...(validateFn ? { validate: validateFn } : {}),
      };

      variantCache.set(cacheKey, variant);
      variantLoadPromises.delete(cacheKey);

      const ex = exercises.find(e => e.id === exerciseId);
      if (ex) {
        if (!ex.variants) ex.variants = {};
        ex.variants[langId] = variant;
      }

      return variant;
    })().catch((err) => {
      variantLoadPromises.delete(cacheKey);
      throw err;
    });

    variantLoadPromises.set(cacheKey, basePromise);
  }

  if (includeSolution && solutionPathMap.has(cacheKey)) {
    const [variant, solutionCode] = await Promise.all([
      basePromise,
      loadExerciseSolution(exerciseId, langId),
    ]);
    if (solutionCode) {
      variant.solutionCode = solutionCode;
    }
    return variant;
  }

  return basePromise;
}

export const getExercise = (id: string) => {
  return exercises.find(e => e.id === id) || exercises[0];
};

export function isValidExerciseId(id: string): boolean {
  return Boolean(id && exercises.some((e) => e.id === id.trim()));
}

export function getExerciseDisplayNumber(exerciseId: string): string {
  for (let chIdx = 0; chIdx < curriculum.length; chIdx++) {
    const exIdx = curriculum[chIdx].exercises.findIndex(e => e.id === exerciseId);
    if (exIdx !== -1) {
      return `${chIdx + 1}.${exIdx + 1}`;
    }
  }
  return '';
}

export function getExerciseDisplayTitle(exerciseId: string): string {
  const ex = exercises.find(e => e.id === exerciseId);
  if (!ex) return '';
  const displayNum = getExerciseDisplayNumber(ex.id);
  return displayNum ? `${displayNum} ${ex.title}` : ex.title;
}

export function prefetchExercise(
  exerciseId: string,
  langId: string,
  options?: { speculative?: boolean }
): void {
  if (!exerciseId) return;
  if (
    options?.speculative &&
    typeof navigator !== 'undefined' &&
    Boolean((navigator as any).connection?.saveData)
  ) {
    return;
  }

  void loadProblemDescription(exerciseId).catch(() => { });

  const available = getExerciseAvailableLanguages(exerciseId);
  const targetLang = available.includes(langId) ? langId : available[0];
  if (targetLang) {
    void loadExerciseTemplate(exerciseId, targetLang).catch(() => { });
  }
}




