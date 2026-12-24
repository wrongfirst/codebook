import { StateCreator } from "zustand/vanilla";
import {
  AppState,
  ChatSettings,
  LastCompletedInfo,
  LastVisitedInfo,
  defaultChatSettings,
  RunnerMode,
  SettingsSlice,
} from "../../types";
import { scheduleAutoPush } from "../../sync/syncTriggers";

/**
 * Pure helper function to synchronize chat settings and active endpoint fields.
 */
function syncChatSettings(current: ChatSettings, newSettings: Partial<ChatSettings>): ChatSettings {
  const baseEndpoints = Array.isArray(newSettings.endpoints)
    ? newSettings.endpoints.map((ep) => ({ ...ep }))
    : (current.endpoints || []).map((ep) => ({ ...ep }));

  const updated: ChatSettings = {
    ...current,
    ...newSettings,
    endpoints: baseEndpoints,
  };

  // If switching selected endpoint, pull its configuration into active fields
  if (
    newSettings.selectedEndpointId &&
    newSettings.selectedEndpointId !== current.selectedEndpointId
  ) {
    const target = updated.endpoints.find((e) => e.id === newSettings.selectedEndpointId);
    if (target) {
      updated.baseUrl = target.baseUrl;
      updated.apiKey = target.apiKey;
      updated.model = target.model;
    }
  } else {
    // If active fields changed, keep current endpoint in endpoints list in sync
    const activeIndex = updated.endpoints.findIndex((e) => e.id === updated.selectedEndpointId);
    if (activeIndex >= 0) {
      updated.endpoints[activeIndex] = {
        ...updated.endpoints[activeIndex],
        baseUrl: updated.baseUrl,
        apiKey: updated.apiKey,
        model: updated.model,
      };
    }
  }

  return updated;
}

export const createSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (set, get) => ({
  chatSettings: defaultChatSettings,
  cloudSyncEnabled: true,
  preferredLanguage: undefined,
  lastVisited: undefined,
  lastCompleted: undefined,
  runnerMode: undefined,

  setChatSettings: (newSettings: Partial<ChatSettings>) => {
    const current = get().chatSettings;
    set({ chatSettings: syncChatSettings(current, newSettings) });
    scheduleAutoPush(get().gistSyncSettings);
  },

  setCloudSyncEnabled: (enabled: boolean) => {
    set({ cloudSyncEnabled: enabled });
  },

  setPreferredLanguage: (langId: string) => {
    set({ preferredLanguage: langId });
  },

  setLastVisited: (info: LastVisitedInfo) => {
    set({ lastVisited: info });
  },

  setLastCompleted: (info: LastCompletedInfo) => {
    set({ lastCompleted: info });
  },

  setRunnerMode: (mode: RunnerMode) => {
    set({ runnerMode: mode });
    scheduleAutoPush();
  },
});
