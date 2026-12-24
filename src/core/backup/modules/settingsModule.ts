import {
  AppState,
  ChatSettings,
  GistSyncSettings,
  defaultChatSettings,
  defaultGistSyncSettings,
} from "../../types";
import { decryptSecret } from "../../crypto";
import { ExportOptions, SettingsPayload } from "../types";

export async function exportSettings(
  state: AppState,
  options?: ExportOptions,
): Promise<SettingsPayload> {
  const includeKeys = !!options?.includeKeys;

  // Clone chat settings
  const rawChat = state.chatSettings || defaultChatSettings;
  const chatSettings: ChatSettings = {
    enabled: !!rawChat.enabled,
  };

  // Clone Gist sync settings
  const rawSync = state.gistSyncSettings || defaultGistSyncSettings;
  let gistSyncSettings: GistSyncSettings = {
    ...rawSync,
    token: "",
  };

  if (includeKeys && rawSync.token) {
    gistSyncSettings.token = await decryptSecret(rawSync.token);
  }

  return {
    vimMode: !!state.vimMode,
    chatSettings,
    gistSyncSettings,
    runnerMode: state.runnerMode,
  };
}

export function sanitizeSettings(raw: unknown, current: AppState): Partial<AppState> {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const payload = raw as any;

  const hasSettingsData =
    typeof payload.vimMode === "boolean" ||
    payload.runnerMode === "remote" ||
    payload.runnerMode === "wasm" ||
    (payload.editor && typeof payload.editor === "object") ||
    (payload.chatSettings && typeof payload.chatSettings === "object") ||
    (payload.gistSyncSettings && typeof payload.gistSyncSettings === "object");

  if (!hasSettingsData) {
    return {};
  }

  let restoredVimMode = current.vimMode;
  if (typeof payload.vimMode === "boolean") {
    restoredVimMode = payload.vimMode;
  } else if (
    payload.editor &&
    typeof payload.editor === "object" &&
    typeof payload.editor.vimMode === "boolean"
  ) {
    restoredVimMode = payload.editor.vimMode;
  }

  let restoredChatSettings = current.chatSettings || defaultChatSettings;
  if (payload.chatSettings && typeof payload.chatSettings === "object") {
    const rawCs = payload.chatSettings;
    restoredChatSettings = {
      enabled: typeof rawCs.enabled === "boolean" ? rawCs.enabled : defaultChatSettings.enabled,
    };
  }

  let restoredGistSyncSettings = current.gistSyncSettings || defaultGistSyncSettings;
  if (payload.gistSyncSettings && typeof payload.gistSyncSettings === "object") {
    const rawSync = payload.gistSyncSettings;
    restoredGistSyncSettings = {
      enabled:
        typeof rawSync.enabled === "boolean" ? rawSync.enabled : restoredGistSyncSettings.enabled,
      token:
        typeof rawSync.token === "string" && rawSync.token.trim()
          ? rawSync.token.trim()
          : restoredGistSyncSettings.token || "",
      gistId:
        typeof rawSync.gistId === "string"
          ? rawSync.gistId.trim()
          : restoredGistSyncSettings.gistId || "",
      autoSync:
        typeof rawSync.autoSync === "boolean"
          ? rawSync.autoSync
          : restoredGistSyncSettings.autoSync !== false,
      lastSyncedAt:
        typeof rawSync.lastSyncedAt === "number"
          ? rawSync.lastSyncedAt
          : restoredGistSyncSettings.lastSyncedAt,
    };
  }

  let restoredRunnerMode = current.runnerMode;
  if (payload.runnerMode === "remote" || payload.runnerMode === "wasm") {
    restoredRunnerMode = payload.runnerMode;
  }

  return {
    vimMode: restoredVimMode,
    chatSettings: restoredChatSettings,
    gistSyncSettings: restoredGistSyncSettings,
    runnerMode: restoredRunnerMode,
  };
}

export function mergeSettings(local: AppState, remote: SettingsPayload | any): Partial<AppState> {
  const localChat = local.chatSettings || defaultChatSettings;
  const remoteChat = remote.chatSettings || defaultChatSettings;

  const mergedChatSettings: ChatSettings = {
    enabled: typeof remoteChat.enabled === "boolean" ? remoteChat.enabled : localChat.enabled,
  };

  const localSync = local.gistSyncSettings || defaultGistSyncSettings;
  const remoteSync = remote.gistSyncSettings || defaultGistSyncSettings;

  const mergedSyncSettings: GistSyncSettings = {
    ...remoteSync,
    token: remoteSync.token || localSync.token || "",
    gistId: localSync.gistId || remoteSync.gistId || "",
    enabled: typeof remoteSync.enabled === "boolean" ? remoteSync.enabled : localSync.enabled,
    autoSync: typeof remoteSync.autoSync === "boolean" ? remoteSync.autoSync : localSync.autoSync,
  };

  const remoteVimMode =
    typeof (remote as any).vimMode === "boolean"
      ? (remote as any).vimMode
      : remote.editor && typeof remote.editor.vimMode === "boolean"
        ? remote.editor.vimMode
        : local.vimMode;

  return {
    vimMode: remoteVimMode,
    chatSettings: mergedChatSettings,
    gistSyncSettings: mergedSyncSettings,
  };
}
