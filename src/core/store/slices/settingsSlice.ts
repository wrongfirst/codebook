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

export const createSettingsSlice: StateCreator<AppState, [], [], SettingsSlice> = (set, get) => ({
  chatSettings: defaultChatSettings,
  cloudSyncEnabled: true,
  preferredLanguage: undefined,
  lastVisited: undefined,
  lastCompleted: undefined,
  runnerMode: undefined,

  setChatSettings: (newSettings: Partial<ChatSettings>) => {
    const current = get().chatSettings;
    set({ chatSettings: { ...current, ...newSettings } });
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
  },
});
