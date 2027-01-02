//TODO: Are there portions here that can be pushed off to index.html?
import { elements } from "../core/elements";
import { store } from "../core/store";
import { updateEditorVimMode } from "../core/editor";
import { ICONS } from "./icons";
import { openResetProgressDialog } from "./resetProgress";
import { showPopup } from "./popup";
import { SITE_SLUG } from "../core/siteConfig";
import { buildManualExportPayload, parseManualImport } from "../core/backup";
import { downloadJsonFile } from "./download";
import { createModal, type ModalController } from "./modal";
import { isFeatureEnabled } from "../core/features";
import { useAuthStore } from "../core/auth/authStore";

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
    elements.settings.clearStorageIcon.innerHTML = ICONS.RESET;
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

  // Reset Progress button
  elements.settings.clearStorageBtn?.addEventListener("click", () => {
    openResetProgressDialog();
  });

  // Pro upgrade prompt button
  elements.settings.proUpgradePromptBtn?.addEventListener("click", () => {
    window.location.href = "/pricing";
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

    const dataStr = await buildManualExportPayload(state, { includeKeys: false });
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

    showBackupStatus("Backup restored successfully.");
  } catch (err: any) {
    showBackupStatus(`Import failed: ${err?.message || "Unknown error"}`, true);
  } finally {
    input.value = "";
  }
}
