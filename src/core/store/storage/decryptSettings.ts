// src/core/store/storage/decryptSettings.ts
import { StoreApi } from "zustand/vanilla";
import { decryptSecret } from "../../crypto";
import { AppState } from "../../types";
import { withoutUserSettingsPersist } from "./userSettingsStorage";

type DecryptStoreTarget = StoreApi<AppState> | { getState: () => AppState };

let decryptionPromise: Promise<void> | null = null;
let defaultStoreApi: DecryptStoreTarget | null = null;

function hasSetState(target: DecryptStoreTarget): target is StoreApi<AppState> {
  return "setState" in target && typeof target.setState === "function";
}

function hasEncryptedSecrets(state: AppState): boolean {
  return Boolean(state.gistSyncSettings?.token?.startsWith("enc:v1:"));
}

export function registerDecryptionStore(storeApi: DecryptStoreTarget): void {
  defaultStoreApi = storeApi;
}

export function ensureSettingsDecrypted(storeApi?: DecryptStoreTarget): Promise<void> {
  if (decryptionPromise) {
    return decryptionPromise;
  }
  const target = storeApi || defaultStoreApi;
  if (!target) {
    return Promise.resolve();
  }
  return decryptStoredSettings(target);
}

export async function decryptStoredSettings(storeApi: DecryptStoreTarget): Promise<void> {
  if (decryptionPromise) {
    return decryptionPromise;
  }

  if (!hasEncryptedSecrets(storeApi.getState())) {
    return;
  }

  decryptionPromise = (async () => {
    const snapshot = storeApi.getState();

    // Decrypt shared Gist Auth Token (user_settings.gistAuth.token)
    const originalToken = snapshot.gistSyncSettings?.token;
    let decryptedToken: string | undefined;
    if (originalToken && originalToken.startsWith("enc:v1:")) {
      decryptedToken = await decryptSecret(originalToken);
    }

    // Apply decrypted secrets back to store without triggering auto-push or redundant user_settings writes.
    const latest = storeApi.getState();
    const statePatch: Partial<AppState> = {};

    if (decryptedToken !== undefined && latest.gistSyncSettings?.token === originalToken) {
      statePatch.gistSyncSettings = {
        ...latest.gistSyncSettings,
        token: decryptedToken,
      };
    }

    if (Object.keys(statePatch).length > 0) {
      withoutUserSettingsPersist(() => {
        if (hasSetState(storeApi)) {
          storeApi.setState(statePatch);
        } else if (statePatch.gistSyncSettings) {
          storeApi.getState().setGistSyncSettings({
            token: statePatch.gistSyncSettings.token,
          });
        }
      });
    }
  })().finally(() => {
    decryptionPromise = null;
  });

  return decryptionPromise;
}
