//TODO: Are there portions here that can be pushed off to index.html?
import { elements } from "../core/elements";
import { store, STORAGE_KEY } from "../core/store";
import { clearPersistedStorage } from "../core/store/storage/encryptedStorage";
import { clearUserSettingsStorage } from "../core/store/storage/userSettingsStorage";
import { updateEditorVimMode } from "../core/editor";
import { ICONS } from "./icons";
import { abortAllStreams } from "./chatPanel";
import { showConfirmDialog } from "./resetProgress";
import { showPopup } from "./popup";
import { SITE_SLUG, SITE_TITLE } from "../core/siteConfig";
import { buildManualExportPayload, parseManualImport } from "../core/backup";
import { downloadJsonFile } from "./download";
import { createModal, type ModalController } from "./modal";
import { isFeatureEnabled } from "../core/features";
import { useAuthStore } from "../core/auth/authStore";
import { openProUpgradeModal } from "./proUpgradeModal";

let settingsModal: ModalController | null = null;

function initSettings() {
  if (settingsModal) return;

  if (elements.settings.exportBackupIcon) {
    elements.settings.exportBackupIcon.innerHTML = ICONS.DOWNLOAD;
  }
  if (elements.settings.importBackupIcon) {
    elements.settings.importBackupIcon.innerHTML = ICONS.UPLOAD;
  }
  if (elements.settings.clearStorageIcon) {
    elements.settings.clearStorageIcon.innerHTML = ICONS.TRASH;
  }

  settingsModal = createModal({
    modal: elements.settings.modal,
    closeBtn: elements.settings.closeBtn,
  });

  // Bind static event listeners once
  bindStaticListeners();

  // Initial sync of settings UI
  syncSettingsUI();

  // Re-sync whenever store hydrates or updates in background
  store.subscribe(() => {
    if (settingsModal?.isOpen()) {
      const activeEl = document.activeElement;
      const isEditing =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          activeEl.tagName === "SELECT");
      if (!isEditing) {
        syncSettingsUI();
      }
    }
  });
  if (isFeatureEnabled("cloud")) {
    useAuthStore.subscribe(() => {
      if (settingsModal?.isOpen()) {
        syncSettingsUI();
      }
    });
  }
}

function bindStaticListeners() {
  // Vim toggle listener
  elements.settings.vimToggle?.addEventListener("change", (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    store.getState().setVimMode(enabled);
    updateEditorVimMode(enabled);
  });

  // Chat toggle listener
  elements.settings.chatToggle?.addEventListener("change", (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    store.getState().setChatSettings({ enabled });
    syncSettingsUI();
  });

  // Account Cloud Sync toggle listener (Pro)
  elements.settings.cloudSyncToggle?.addEventListener("change", (e) => {
    const enabled = (e.target as HTMLInputElement).checked;
    store.getState().setCloudSyncEnabled(enabled);
    syncSettingsUI();
  });

  // Export Backup button
  elements.settings.exportBackupBtn?.addEventListener("click", () => {
    handleExportBackup();
  });

  // Import Backup button & file input
  elements.settings.importBackupBtn?.addEventListener("click", () => {
    elements.settings.importBackupInput?.click();
  });

  elements.settings.importBackupInput?.addEventListener("change", (e) => {
    handleImportBackup(e);
  });

  // Clear / Nuke Local Storage button
  elements.settings.clearStorageBtn?.addEventListener("click", () => {
    handleClearLocalStorage();
  });

  // Pro upgrade prompt button
  elements.settings.proUpgradePromptBtn?.addEventListener("click", () => {
    openProUpgradeModal();
  });
}

function syncSettingsUI() {
  const { vimMode: isVimEnabled, chatSettings, cloudSyncEnabled } = store.getState();

  if (elements.settings.vimToggle) {
    elements.settings.vimToggle.checked = isVimEnabled;
  }

  const cloudEnabled = isFeatureEnabled("cloud");
  const isPro = cloudEnabled && useAuthStore.getState().user?.tier === "pro";

  if (elements.settings.chatToggle) {
    elements.settings.chatToggle.checked = isPro && !!chatSettings.enabled;
    elements.settings.chatToggle.disabled = !isPro;
  }

  if (elements.settings.cloudSyncToggle) {
    elements.settings.cloudSyncToggle.checked = isPro && cloudSyncEnabled !== false;
    elements.settings.cloudSyncToggle.disabled = !isPro;
  }

  if (elements.settings.proSettingsGroup) {
    elements.settings.proSettingsGroup.classList.toggle("opacity-60", !isPro);
  }

  if (elements.settings.proSettingsLegendPro) {
    elements.settings.proSettingsLegendPro.classList.toggle("hidden", !isPro);
  }

  if (elements.settings.proUpgradePromptBtn) {
    elements.settings.proUpgradePromptBtn.classList.toggle("hidden", !cloudEnabled || isPro);
  }

  updateStorageUsageDisplay();
}

export function openSettingsModal() {
  initSettings();
  openModal();
}

function openModal() {
  syncSettingsUI();
  settingsModal?.open();
}

function syncDisclosureUI(
  panel: HTMLElement | null,
  chevron: HTMLElement | null,
  label: HTMLElement | null,
  expanded: boolean,
  labels: { expanded: string; collapsed: string },
) {
  if (panel) {
    panel.classList.toggle("hidden", !expanded);
    panel.classList.toggle("flex", expanded);
  }
  if (chevron) {
    chevron.classList.toggle("rotate-90", expanded);
  }
  if (label) {
    label.textContent = expanded ? labels.expanded : labels.collapsed;
  }
}

function showTimedBanner(
  el: HTMLElement | null,
  message: string,
  isError: boolean,
  durationMs: number,
) {
  if (!el) return;
  el.textContent = message;
  el.className = `text-xs rounded-md p-2 transition-all ${
    isError
      ? "bg-red-500/10 border border-red-500/20 text-red-400 block"
      : "bg-green-500/10 border border-green-500/20 text-green-400 block"
  }`;
  setTimeout(() => {
    if (el.textContent === message) {
      el.className = "hidden text-xs rounded-md p-2";
      el.textContent = "";
    }
  }, durationMs);
}

function showBackupStatus(message: string, isError: boolean = false) {
  showTimedBanner(elements.settings.backupStatusMsg, message, isError, 5000);
}

async function handleExportBackup() {
  try {
    const state = store.getState();
    const includeKeys = !!elements.settings.includeKeysCheckbox?.checked;

    const dataStr = await buildManualExportPayload(state, { includeKeys });
    downloadJsonFile(`${SITE_SLUG}-backup`, dataStr);

    showBackupStatus("Backup exported successfully.");
  } catch (err: any) {
    showBackupStatus(`Export failed: ${err?.message || "Unknown error"}`, true);
  }
}

async function handleImportBackup(e: Event) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;

  try {
    const text = await file.text();
    const result = parseManualImport(text, store.getState());

    if (!result.success || !result.data) {
      showBackupStatus(result.error || "Import failed: The selected file is not valid JSON.", true);
      input.value = "";
      return;
    }

    // Apply backup to store
    store.getState().restoreBackup(result.data);

    // Sync editor vim mode and UI
    if (typeof result.data.vimMode === "boolean") {
      updateEditorVimMode(result.data.vimMode);
    }
    syncSettingsUI();
    updateStorageUsageDisplay();

    showBackupStatus("Backup restored successfully.");
  } catch (err: any) {
    showBackupStatus(`Import failed: ${err?.message || "Unknown error"}`, true);
  } finally {
    input.value = "";
  }
}

function formatBytes(bytes: number, decimals = 1): string {
  if (bytes <= 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const formatted = parseFloat((bytes / Math.pow(k, i)).toFixed(dm));
  return `${formatted} ${sizes[i] || "B"}`;
}

function calculateLocalStorageUsage(): { bytes: number; formatted: string } {
  let totalBytes = 0;
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    if (val !== null) {
      // UTF-16 strings take ~2 bytes per character
      totalBytes = (STORAGE_KEY.length + val.length) * 2;
    }
  } catch {
    // Handle potential sandbox/quota restrictions
  }
  return {
    bytes: totalBytes,
    formatted: formatBytes(totalBytes),
  };
}

function updateStorageUsageDisplay() {
  if (elements.settings.storageUsageDisplay) {
    const usage = calculateLocalStorageUsage();
    elements.settings.storageUsageDisplay.textContent = `${usage.formatted} used`;
  }
}

function handleClearLocalStorage() {
  const alsoClearShared = !!elements.settings.clearSharedSettingsCheckbox?.checked;
  const title = alsoClearShared
    ? `Nuke Local Storage (${SITE_TITLE} + Shared)`
    : `Nuke Local Storage (${SITE_TITLE})`;
  const message = alsoClearShared
    ? `Are you sure you want to wipe local storage for ${SITE_TITLE} AND your shared settings? This will permanently delete this book's progress, saved code, and chat history, plus clear Vim mode, Rubber Duck API keys, and GitHub sign-in across all books on this origin. This action cannot be undone.`
    : `Are you sure you want to delete local storage for ${SITE_TITLE}? This will permanently wipe your exercise progress, saved code, chat history, and Gist link for this book only. Your shared settings (Vim mode, Rubber Duck, GitHub account) and other books will remain intact. This action cannot be undone.`;
  const confirmText = alsoClearShared ? "Nuke Book & Shared" : "Nuke Book Storage";

  showConfirmDialog({
    title,
    message,
    confirmText,
    onConfirm: () => {
      abortAllStreams();
      clearPersistedStorage(STORAGE_KEY);
      if (alsoClearShared) {
        clearUserSettingsStorage();
      }
      window.location.reload();
    },
  });
}

// ==========================================
// Gist Sync UI Renderers and Handlers
// ==========================================
