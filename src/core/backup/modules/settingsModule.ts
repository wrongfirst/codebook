import { AppState, ChatSettings, defaultChatSettings } from "../../types";
import { ExportOptions, SettingsPayload } from "../types";

export async function exportSettings(
  state: AppState,
  _options?: ExportOptions,
): Promise<SettingsPayload> {
  // Clone chat settings
  const rawChat = state.chatSettings || defaultChatSettings;
  const chatSettings: ChatSettings = {
    enabled: !!rawChat.enabled,
  };

  return {
    vimMode: !!state.vimMode,
    chatSettings,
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
    (payload.chatSettings && typeof payload.chatSettings === "object");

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

  let restoredRunnerMode = current.runnerMode;
  if (payload.runnerMode === "remote" || payload.runnerMode === "wasm") {
    restoredRunnerMode = payload.runnerMode;
  }

  return {
    vimMode: restoredVimMode,
    chatSettings: restoredChatSettings,
    runnerMode: restoredRunnerMode,
  };
}
