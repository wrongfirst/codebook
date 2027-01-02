import { elements } from "../core/elements";
import { store } from "../core/store";
import { flushPersistedStorage } from "../core/store/storage/encryptedStorage";
import { flushUserSettingsStorage } from "../core/store/storage/userSettingsStorage";
import { isFeatureEnabled } from "../core/features";
import { abortAllStreams } from "./chatPanel";
import { pushToGist } from "../core/sync/syncManager";
import { Effect } from "effect";
import { createModal, type ModalController } from "./modal";

export interface ConfirmDialogOptions {
  title?: string;
  message: string;
  confirmText?: string;
  onConfirm: () => void | Promise<void>;
}

let pendingConfirmCallback: (() => void | Promise<void>) | null = null;
let confirmModal: ModalController | null = null;

function initResetProgress() {
  if (confirmModal) return;

  confirmModal = createModal({
    modal: elements.resetProgress.modal,
    closeBtn: elements.resetProgress.closeBtn,
    onClose: () => {
      pendingConfirmCallback = null;
    },
  });

  elements.resetProgress.cancelBtn?.addEventListener("click", () => confirmModal?.close());

  elements.resetProgress.confirmBtn?.addEventListener("click", async () => {
    const callback = pendingConfirmCallback;
    confirmModal?.close();
    if (callback) {
      await callback();
    }
  });
}

export function openResetProgressDialog() {
  showConfirmDialog({
    title: "Reset Progress",
    message:
      "This permanently deletes your saved code, chat history, and completion status for this workbook (including cloud-synced progress if enabled).\n\nYour shared settings and other workbooks will not be affected.\n\nThis action is not recoverable.",
    confirmText: "Reset Progress",
    onConfirm: async () => {
      abortAllStreams();
      store.getState().resetProgress();

      if (isFeatureEnabled("cloud")) {
        const { pushCloudProgress } = await import("../core/sync/cloudSync");
        await pushCloudProgress();
      }

      const { gistSyncSettings } = store.getState();
      if (gistSyncSettings?.enabled && gistSyncSettings?.gistId && gistSyncSettings?.token) {
        await Effect.runPromise(pushToGist().pipe(Effect.ignoreLogged));
      }

      await Promise.all([flushPersistedStorage(), flushUserSettingsStorage()]);
      window.location.reload();
    },
  });
}

export function showConfirmDialog(options: ConfirmDialogOptions) {
  initResetProgress();
  if (elements.resetProgress.title) {
    elements.resetProgress.title.textContent = options.title || "Confirm Action";
  }
  if (elements.resetProgress.desc) {
    elements.resetProgress.desc.textContent = options.message;
  }
  if (elements.resetProgress.confirmBtn) {
    elements.resetProgress.confirmBtn.textContent = options.confirmText || "Confirm";
  }

  pendingConfirmCallback = options.onConfirm;
  confirmModal?.open();
}
