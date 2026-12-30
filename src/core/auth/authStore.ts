import { createStore } from "zustand/vanilla";
import { isJsonResponse } from "../features";

export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  tier: "free" | "pro";
  paddleCustomerId?: string | null;
  paddleSubscriptionId?: string | null;
}

interface AuthState {
  user: User | null;
  isLoading: boolean;
  checkAuth: () => Promise<User | null>;
  ensureAuth: () => Promise<User | null>;
  logout: () => Promise<void>;
  setUser: (user: User | null) => void;
}

let inFlightAuthCheck: Promise<User | null> | null = null;
let initialAuthPromise: Promise<User | null> | null = null;

export const useAuthStore = createStore<AuthState>((set, get) => ({
  user: null,
  isLoading: true,

  checkAuth: () => {
    if (inFlightAuthCheck) {
      return inFlightAuthCheck;
    }

    const request = (async () => {
      try {
        const res = await fetch("/api/auth/me");
        if (res.ok && isJsonResponse(res)) {
          const data = (await res.json()) as { user: User | null };
          set({ user: data.user, isLoading: false });
          return data.user;
        }
        set({ user: null, isLoading: false });
        return null;
      } catch (err) {
        console.warn("[Auth] Failed to check auth session:", err);
        set({ user: null, isLoading: false });
        return null;
      } finally {
        inFlightAuthCheck = null;
      }
    })();

    inFlightAuthCheck = request;
    if (!initialAuthPromise) {
      initialAuthPromise = request;
    }
    return request;
  },

  ensureAuth: () => {
    if (initialAuthPromise) {
      return initialAuthPromise;
    }
    return get().checkAuth();
  },

  logout: async () => {
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (err) {
      console.error("[Auth] Logout request failed:", err);
    } finally {
      set({ user: null });
      window.location.reload();
    }
  },

  setUser: (user) => set({ user }),
}));
