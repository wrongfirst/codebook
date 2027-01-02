// src/core/store/storage/encryptedStorage.ts
import { StateStorage } from "zustand/middleware";

let writeQueue: Promise<void> = Promise.resolve();

export function flushPersistedStorage(): Promise<void> {
  return writeQueue;
}

function processWrite(name: string, value: string): void {
  try {
    localStorage.setItem(name, value);
  } catch {
    // Non-fatal if localStorage is full or disabled
  }
}

export const syncStateStorage: StateStorage = {
  getItem: (name: string): string | null => {
    return localStorage.getItem(name);
  },

  setItem: (name: string, value: string): void => {
    // Chain writes sequentially to prevent out-of-order execution / race conditions
    writeQueue = writeQueue
      .then(() => processWrite(name, value))
      .catch((err) => {
        console.warn("[storage] Error during queued storage write:", err);
      });
  },

  removeItem: (name: string): void => {
    writeQueue = writeQueue
      .then(() => {
        localStorage.removeItem(name);
      })
      .catch((err) => {
        console.warn("[storage] Error during queued storage removal:", err);
      });
  },
};
