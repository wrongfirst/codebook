import { byId } from "./helpers";

export const settingsElements = {
  settings: {
    get modal() {
      return byId("settings-modal");
    },
    get closeBtn() {
      return byId<HTMLButtonElement>("close-settings-btn");
    },
    get vimToggle() {
      return byId<HTMLInputElement>("vim-mode-toggle");
    },
    get chatToggle() {
      return byId<HTMLInputElement>("chat-mode-toggle");
    },
    get proSettingsGroup() {
      return byId("pro-settings-group");
    },
    get proSettingsLegendPro() {
      return byId("pro-settings-legend-pro");
    },
    get proUpgradePromptBtn() {
      return byId<HTMLButtonElement>("pro-upgrade-prompt-btn");
    },
    get cloudSyncToggle() {
      return byId<HTMLInputElement>("cloud-sync-toggle");
    },
    get exportBackupBtn() {
      return byId<HTMLButtonElement>("export-backup-btn");
    },
    get exportBackupIcon() {
      return byId("export-backup-icon");
    },
    get importBackupBtn() {
      return byId<HTMLButtonElement>("import-backup-btn");
    },
    get importBackupIcon() {
      return byId("import-backup-icon");
    },
    get importBackupInput() {
      return byId<HTMLInputElement>("import-backup-input");
    },
    get includeKeysCheckbox() {
      return byId<HTMLInputElement>("backup-include-keys");
    },
    get backupStatusMsg() {
      return byId("backup-status-msg");
    },
    get storageUsageDisplay() {
      return byId("storage-usage-display");
    },
    get clearSharedSettingsCheckbox() {
      return byId<HTMLInputElement>("clear-shared-settings-checkbox");
    },
    get clearStorageBtn() {
      return byId<HTMLButtonElement>("clear-storage-btn");
    },
    get clearStorageIcon() {
      return byId("clear-storage-icon");
    },
  },
};
