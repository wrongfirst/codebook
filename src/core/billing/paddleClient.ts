import { useAuthStore } from "../auth/authStore";
import { isJsonResponse } from "../features";

declare global {
  interface Window {
    Paddle?: any;
  }
}

export type BillingInterval = "monthly" | "annual";

interface BillingConfig {
  clientToken: string | null;
  priceId: string | null;
  annualPriceId: string | null;
  environment: "sandbox" | "production";
}

let cachedConfig: BillingConfig | null = null;
let paddleInitialized = false;
let isPollingEntitlement = false;

async function pollForProEntitlement(): Promise<void> {
  if (isPollingEntitlement) return;
  isPollingEntitlement = true;
  try {
    const maxAttempts = 10;
    const delayMs = 1500;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await useAuthStore.getState().checkAuth();
      if (useAuthStore.getState().user?.tier === "pro") {
        window.Paddle?.Checkout?.close?.();
        return;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  } finally {
    isPollingEntitlement = false;
  }
}

export async function getBillingConfig(): Promise<BillingConfig> {
  if (cachedConfig) return cachedConfig;
  try {
    const res = await fetch("/api/billing/config");
    if (res.ok && isJsonResponse(res)) {
      cachedConfig = (await res.json()) as BillingConfig;
      return cachedConfig;
    }
  } catch (err) {
    console.warn("[Paddle] Failed to fetch billing config:", err);
  }
  return { clientToken: null, priceId: null, annualPriceId: null, environment: "sandbox" };
}

export async function loadPaddleScript(): Promise<boolean> {
  if (window.Paddle) return true;

  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => {
      console.error("[Paddle] Failed to load paddle.js");
      resolve(false);
    };
    document.head.appendChild(script);
  });
}

export async function openPaddleCheckout(interval: BillingInterval = "monthly"): Promise<void> {
  const user = useAuthStore.getState().user;
  if (!user) {
    throw new Error("User must be signed in to upgrade");
  }

  const config = await getBillingConfig();
  const selectedPriceId = interval === "annual" ? config.annualPriceId : config.priceId;
  if (!config.clientToken || !selectedPriceId) {
    throw new Error("Billing credentials are not configured yet on this instance.");
  }

  const scriptLoaded = await loadPaddleScript();
  if (!scriptLoaded || !window.Paddle) {
    throw new Error("Failed to initialize Paddle payment overlay.");
  }

  if (!paddleInitialized) {
    window.Paddle.Environment.set(config.environment);
    window.Paddle.Initialize({
      token: config.clientToken,
      eventCallback: (data: any) => {
        if (data.name === "checkout.completed") {
          // Poll session until the Paddle webhook updates the user's tier to Pro, then close overlay
          void pollForProEntitlement();
        }
      },
    });
    paddleInitialized = true;
  }

  window.Paddle.Checkout.open({
    settings: {
      displayMode: "overlay",
      theme: "dark",
    },
    items: [
      {
        priceId: selectedPriceId,
        quantity: 1,
      },
    ],
    customer: {
      email: user.email,
    },
    customData: {
      user_id: user.id,
    },
  });
}

export async function openCustomerBillingPortal(): Promise<void> {
  try {
    const res = await fetch("/api/billing/portal", { method: "POST" });
    if (res.ok && isJsonResponse(res)) {
      const data = (await res.json()) as { url?: string };
      if (data.url) {
        window.open(data.url, "_blank");
        return;
      }
    }
    const err = isJsonResponse(res) ? await res.json().catch(() => ({})) : {};
    alert((err as any).error || "Failed to open customer portal");
  } catch (err) {
    console.error("[Paddle] Error opening billing portal:", err);
    alert("Network error trying to open billing portal");
  }
}
