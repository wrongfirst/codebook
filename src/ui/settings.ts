//TODO: Are there portions here that can be pushed off to index.html?
import { elements } from "../core/elements";
import { store, STORAGE_KEY, ensureSettingsDecrypted, GistSyncSettings } from "../core/store";
import { clearPersistedStorage } from "../core/store/storage/encryptedStorage";
import { clearUserSettingsStorage } from "../core/store/storage/userSettingsStorage";
import { updateEditorVimMode } from "../core/editor";
import { ICONS } from "./icons";
import { abortAllStreams } from "./chatPanel";
import { showConfirmDialog } from "./resetProgress";
import { showPopup } from "./popup";
import {
  pullFromGist,
  pushToGist,
  initiateOAuthLogin,
  subscribeSyncStatus,
  getSyncStatus,
  SyncStateEvent,
  createAndLinkGist,
} from "../core/sync/syncManager";
import { validateToken, extractGistId } from "../core/sync/gistClient";
import { Effect } from "effect";
import { SITE_SLUG, SITE_TITLE } from "../core/siteConfig";
import { buildManualExportPayload, parseManualImport } from "../core/backup";
import { downloadJsonFile } from "./download";
import { createModal, type ModalController } from "./modal";
import { isFeatureEnabled } from "../core/features";
import { useAuthStore } from "../core/auth/authStore";
import { openProUpgradeModal } from "./proUpgradeModal";

let isManualGistExpanded = false;
let settingsModal: ModalController | null = null;

function initSettings() {
  if (settingsModal) return;

  if (elements.settings.gistOAuthLoginIcon) {
    elements.settings.gistOAuthLoginIcon.innerHTML = ICONS.GITHUB;
  }
  if (elements.settings.exportBackupIcon) {
    elements.settings.exportBackupIcon.innerHTML = ICONS.DOWNLOAD;
  }
  if (elements.settings.importBackupIcon) {
    elements.settings.importBackupIcon.innerHTML = ICONS.UPLOAD;
  }
  if (elements.settings.clearStorageIcon) {
    elements.settings.clearStorageIcon.innerHTML = ICONS.TRASH;
  }
  if (elements.settings.gistManualChevron) {
    elements.settings.gistManualChevron.innerHTML = ICONS.CHEVRON_RIGHT;
  }

  settingsModal = createModal({
    modal: elements.settings.modal,
    closeBtn: elements.settings.closeBtn,
  });

  // Subscribe to reactive sync status updates
  subscribeSyncStatus((event) => {
    updateSyncStatusUI(event);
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

  // Runner mode select listener
  elements.settings.runnerModeSelect?.addEventListener("change", (e) => {
    const mode = (e.target as HTMLSelectElement).value as "remote" | "wasm";
    store.getState().setRunnerMode?.(mode);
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

  // Gist Sync listeners
  elements.settings.gistOAuthLoginBtn?.addEventListener("click", () => {
    initiateOAuthLogin();
  });

  // Collapsible Manual PAT toggle
  updateManualGistToggleUI();
  elements.settings.gistManualToggleBtn?.addEventListener("click", () => {
    isManualGistExpanded = !isManualGistExpanded;
    updateManualGistToggleUI();
  });

  elements.settings.gistManualConnectBtn?.addEventListener("click", () => {
    handleManualGistConnect();
  });

  elements.settings.gistSyncNowBtn?.addEventListener("click", () => {
    handleSyncNow();
  });

  elements.settings.gistPullBtn?.addEventListener("click", () => {
    handlePullGist();
  });

  elements.settings.gistUnlinkBtn?.addEventListener("click", () => {
    handleUnlinkGist();
  });

  elements.settings.gistAutosyncToggle?.addEventListener("change", (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    store.getState().setGistSyncSettings({ autoSync: checked });
  });
}

function syncSettingsUI() {
  const {
    vimMode: isVimEnabled,
    chatSettings,
    cloudSyncEnabled,
    gistSyncSettings,
  } = store.getState();

  if (elements.settings.vimToggle) {
    elements.settings.vimToggle.checked = isVimEnabled;
  }

  const runnerMode = store.getState().runnerMode || "wasm";
  if (elements.settings.runnerModeSelect) {
    elements.settings.runnerModeSelect.value = runnerMode;
  }

  const cloudEnabled = isFeatureEnabled("cloud");
  const isPro = cloudEnabled && useAuthStore.getState().user?.tier === "pro";

  if (elements.settings.chatToggle) {
    elements.settings.chatToggle.checked = isPro && !!chatSettings.enabled;
    elements.settings.chatToggle.disabled = !isPro;
  }

  if (elements.settings.cloudSyncSection) {
    elements.settings.cloudSyncSection.classList.toggle("hidden", !isPro);
    elements.settings.cloudSyncSection.classList.toggle("flex", isPro);
  }
  if (elements.settings.cloudSyncToggle) {
    elements.settings.cloudSyncToggle.checked = cloudSyncEnabled !== false;
  }

  renderManagedAISection(isPro, cloudEnabled);
  renderGistSection(gistSyncSettings);

  updateStorageUsageDisplay();
}

function renderManagedAISection(isPro: boolean, cloudEnabled: boolean) {
  const container = elements.settings.chatManagedSection;
  const fields = elements.settings.chatFields;
  if (!container || !fields) return;

  if (!cloudEnabled || isPro) {
    fields.classList.add("hidden");
    container.innerHTML = "";
    return;
  }

  fields.classList.remove("hidden");
  container.innerHTML = `
            <div class="p-2.5 rounded-lg border border-border-default bg-bg-app flex items-center justify-between">
                <span class="text-xs text-fg-muted">Upgrade to Pro to enable Rubber Duck AI tutoring.</span>
                <button type="button" id="chat-upgrade-pro-btn" class="text-xs font-medium text-amber-500 hover:text-amber-400 cursor-pointer">Upgrade to Pro &rarr;</button>
            </div>
        `;

  container.querySelector("#chat-upgrade-pro-btn")?.addEventListener("click", () => {
    openProUpgradeModal();
  });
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

function updateSyncStatusUI(event: SyncStateEvent) {
  const badge = elements.settings.gistSyncBadge;
  const dot = elements.settings.gistSyncDot;
  const badgeText = elements.settings.gistSyncBadgeText;
  const syncNowBtn = elements.settings.gistSyncNowBtn;
  const syncNowText = elements.settings.gistSyncNowText;

  if (!badge || !dot || !badgeText) return;

  const gistSettings = store.getState().gistSyncSettings;
  const isAuthenticated = Boolean(gistSettings?.enabled && gistSettings?.token);

  if (!isAuthenticated) {
    badge.classList.remove("hidden");
    badge.classList.add("flex");
    dot.className = "w-1.5 h-1.5 rounded-full bg-fg-muted";
    badgeText.textContent = "Not connected";
    badgeText.className = "text-fg-muted";
    return;
  }

  badge.classList.remove("hidden");
  badge.classList.add("flex");

  if (event.status === "syncing") {
    dot.className = "w-1.5 h-1.5 rounded-full bg-yellow-400 animate-pulse";
    badgeText.textContent = "Syncing...";
    badgeText.className = "text-yellow-400 font-medium";
    if (syncNowBtn) syncNowBtn.disabled = true;
    if (syncNowText) syncNowText.textContent = "Syncing...";
  } else if (event.status === "error") {
    dot.className = "w-1.5 h-1.5 rounded-full bg-red-500";
    badgeText.textContent = "Sync Error";
    badgeText.className = "text-red-400 font-medium";
    if (syncNowBtn) syncNowBtn.disabled = false;
    if (syncNowText) syncNowText.textContent = "Sync Now";
  } else if (event.status === "offline") {
    dot.className = "w-1.5 h-1.5 rounded-full bg-fg-muted";
    badgeText.textContent = "Offline";
    badgeText.className = "text-fg-muted";
    if (syncNowBtn) syncNowBtn.disabled = true;
    if (syncNowText) syncNowText.textContent = "Sync Now";
  } else {
    // Synced / Idle while authenticated (linked or awaiting first lazy Gist creation)
    dot.className = "w-1.5 h-1.5 rounded-full bg-green-500";
    if (gistSettings?.gistId && event.lastSyncedAt) {
      const timeAgo = formatTimeAgo(event.lastSyncedAt);
      badgeText.textContent = `Synced ${timeAgo}`;
    } else {
      badgeText.textContent = "Connected";
    }
    badgeText.className = "text-green-500 font-medium";
    if (syncNowBtn) syncNowBtn.disabled = false;
    if (syncNowText) syncNowText.textContent = "Sync Now";
  }
}

function formatTimeAgo(timestamp: number): string {
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (elapsedSeconds < 10) return "just now";
  if (elapsedSeconds < 60) return `${elapsedSeconds}s ago`;
  const elapsedMinutes = Math.floor(elapsedSeconds / 60);
  if (elapsedMinutes < 60) return `${elapsedMinutes}m ago`;
  const elapsedHours = Math.floor(elapsedMinutes / 60);
  if (elapsedHours < 24) return `${elapsedHours}h ago`;
  const elapsedDays = Math.floor(elapsedHours / 24);
  return `${elapsedDays}d ago`;
}

let cachedGitHubUsername: string | null = null;
let isValidatingGitHubUser = false;

function renderGistSection(settings: GistSyncSettings) {
  const isAuthenticated = Boolean(settings.enabled && settings.token);
  const hasLinkedGist = Boolean(settings.gistId);
  const loggedOutView = elements.settings.gistLoggedOutView;
  const loggedInView = elements.settings.gistLoggedInView;
  const usernameEl = elements.settings.gistAccountUsername;
  const openLink = elements.settings.gistOpenLink;
  const autosyncToggle = elements.settings.gistAutosyncToggle;

  if (isAuthenticated) {
    loggedOutView?.classList.add("hidden");
    loggedInView?.classList.remove("hidden");
    loggedInView?.classList.add("flex");

    if (openLink) {
      if (hasLinkedGist) {
        openLink.href = `https://gist.github.com/${extractGistId(settings.gistId)}`;
        openLink.classList.remove("hidden");
        openLink.classList.add("flex");
      } else {
        openLink.href = "#";
        openLink.classList.add("hidden");
        openLink.classList.remove("flex");
      }
    }

    if (autosyncToggle) {
      autosyncToggle.checked = settings.autoSync !== false;
    }

    if (usernameEl) {
      if (cachedGitHubUsername) {
        usernameEl.textContent = `Connected as @${cachedGitHubUsername}`;
      } else {
        usernameEl.textContent = "Connected to GitHub";
        if (!isValidatingGitHubUser) {
          isValidatingGitHubUser = true;
          ensureSettingsDecrypted()
            .then(() => {
              const activeToken = store.getState().gistSyncSettings?.token;
              if (activeToken && !activeToken.startsWith("enc:v1:")) {
                return Effect.runPromise(validateToken(activeToken)).then((res) => {
                  if (res.valid && res.username) {
                    cachedGitHubUsername = res.username;
                    if (elements.settings.gistAccountUsername) {
                      elements.settings.gistAccountUsername.textContent = `Connected as @${res.username}`;
                    }
                  }
                });
              }
            })
            .catch(() => {})
            .finally(() => {
              isValidatingGitHubUser = false;
            });
        }
      }
    }
  } else {
    cachedGitHubUsername = null;
    loggedOutView?.classList.remove("hidden");
    loggedInView?.classList.add("hidden");
    loggedInView?.classList.remove("flex");
  }

  updateSyncStatusUI(getSyncStatus());
}

function updateManualGistToggleUI() {
  syncDisclosureUI(
    elements.settings.gistManualView,
    elements.settings.gistManualChevron,
    elements.settings.gistManualToggleLabel,
    isManualGistExpanded,
    {
      expanded: "Hide Personal Access Token (PAT) setup",
      collapsed: "Or connect manually with Personal Access Token (PAT)",
    },
  );
}

function showGistStatus(message: string, isError = false) {
  showTimedBanner(elements.settings.gistStatusMsg, message, isError, 6000);
}

async function handleSyncNow() {
  showGistStatus("Syncing progress to GitHub Gist...");
  try {
    await Effect.runPromise(pushToGist());
    syncSettingsUI();
    showGistStatus("Synced successfully with GitHub Gist.");
  } catch (err: any) {
    showGistStatus(`Sync failed: ${err?.message || "Network error"}`, true);
  }
}

async function handlePullGist() {
  showGistStatus("Pulling latest progress from GitHub Gist...");
  try {
    await Effect.runPromise(pullFromGist({ smartMerge: true }));
    showGistStatus("Progress pulled and merged successfully.");
    syncSettingsUI();
  } catch (err: any) {
    showGistStatus(`Pull failed: ${err?.message || "Network error"}`, true);
  }
}

function handleUnlinkGist() {
  showConfirmDialog({
    title: "Disconnect GitHub Sync",
    message:
      "Are you sure you want to disconnect? Your local progress will be preserved, but cloud syncing will stop across all books on this device.",
    confirmText: "Disconnect",
    onConfirm: () => {
      cachedGitHubUsername = null;
      store.getState().unlinkGist();
      syncSettingsUI();
      showGistStatus("Disconnected from GitHub Gist.");
    },
  });
}

async function handleManualGistConnect() {
  const tokenInput = elements.settings.gistManualToken;
  const idInput = elements.settings.gistManualId;
  if (!tokenInput || !idInput) return;

  const token = tokenInput.value.trim();
  const gistId = idInput.value.trim();

  if (!token) {
    showGistStatus("Error: GitHub Personal Access Token is required.", true);
    return;
  }

  const { gistManualConnectBtn } = elements.settings;
  if (gistManualConnectBtn) {
    gistManualConnectBtn.disabled = true;
    gistManualConnectBtn.textContent = "Connecting...";
  }

  try {
    if (gistId) {
      // Connect to existing Gist
      const now = Date.now();
      store.getState().setGistSyncSettings({
        enabled: true,
        token,
        gistId,
        autoSync: true,
        lastSyncedAt: now,
      });
      showPopup("Syncing from GitHub...", 3000);
      try {
        await Effect.runPromise(pullFromGist({ smartMerge: true }));
        showGistStatus("Connected and pulled from Gist successfully.");
        showPopup("Connected to GitHub!");
        tokenInput.value = "";
        idInput.value = "";
        syncSettingsUI();
      } catch (err: any) {
        store.getState().unlinkGist();
        showGistStatus(`Failed to pull from Gist: ${err?.message || "Network error"}`, true);
      }
    } else {
      // Create new Gist
      try {
        await Effect.runPromise(createAndLinkGist(token));
        showGistStatus("New Gist created and linked successfully.");
        showPopup("Connected to GitHub!");
        tokenInput.value = "";
        idInput.value = "";
        syncSettingsUI();
      } catch (err: any) {
        showGistStatus(`Failed to create Gist: ${err?.message || "Network error"}`, true);
      }
    }
  } finally {
    if (gistManualConnectBtn) {
      gistManualConnectBtn.disabled = false;
      gistManualConnectBtn.textContent = "Connect Manually";
    }
  }
}
