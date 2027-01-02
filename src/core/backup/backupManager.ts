import { SITE_TITLE, SITE_SLUG } from "../siteConfig";
import { AppState } from "../types";
import { ExportOptions, MetadataPayload, ModularBackupPayload } from "./types";
import { exportLessons, sanitizeLessons } from "./modules/lessonsModule";
import { exportConversations, sanitizeConversations } from "./modules/conversationsModule";
import { exportSettings, sanitizeSettings } from "./modules/settingsModule";

const BACKUP_VERSION = 1;

function createMetadata(): MetadataPayload {
  return {
    version: BACKUP_VERSION,
    siteTitle: SITE_TITLE,
    siteSlug: SITE_SLUG,
    storageKey: `${SITE_SLUG}_storage`,
    exportedAt: new Date().toISOString(),
    updatedAt: Date.now(),
  };
}

/**
 * Builds a single structured JSON string for manual file export.
 */
export async function buildManualExportPayload(
  state: AppState,
  options?: ExportOptions,
): Promise<string> {
  const payload: ModularBackupPayload = {
    metadata: createMetadata(),
    lessons: exportLessons(state),
    conversations: exportConversations(state),
    settings: await exportSettings(state, options),
  };

  return JSON.stringify(payload, null, 2);
}

/**
 * Parses and sanitizes a manual backup import file.
 */
export function parseManualImport(
  rawJson: string,
  currentState: AppState,
): { success: boolean; data?: Partial<AppState>; siteTitle?: string; error?: string } {
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== "object") {
      return { success: false, error: "Backup file is not valid JSON." };
    }

    const metadata: Partial<MetadataPayload> = parsed.metadata || {};
    const siteTitle = metadata.siteTitle || parsed.siteTitle;

    // Reject if explicitly from a different site
    if (siteTitle && siteTitle !== SITE_TITLE) {
      return {
        success: false,
        error: `Import rejected: Backup is for "${siteTitle}", but current site is "${SITE_TITLE}".`,
      };
    }

    const lessonsData = sanitizeLessons(parsed.lessons, currentState);
    const conversationsData = sanitizeConversations(parsed.conversations, currentState);
    const settingsData = sanitizeSettings(parsed.settings, currentState);

    const combined: Partial<AppState> = {
      ...lessonsData,
      ...conversationsData,
      ...settingsData,
    };

    if (Object.keys(combined).length === 0) {
      return { success: false, error: "Backup file does not contain valid state data." };
    }

    return {
      success: true,
      data: combined,
      siteTitle,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || "Failed to parse backup JSON." };
  }
}
