import { useAuthStore, isProUser } from "../core/auth/authStore";
import { openAuthModal } from "../ui/authModal";
import {
  openPaddleCheckout,
  openCustomerBillingPortal,
  type BillingInterval,
} from "../core/billing/paddleClient";

const ctaLoadingEl = document.querySelector<HTMLElement>("#pricing-cta-loading");
const upgradeBtn = document.querySelector<HTMLButtonElement>("#confirm-upgrade-btn");
const manageBillingBtn = document.querySelector<HTMLButtonElement>("#manage-billing-btn");
const errorEl = document.querySelector<HTMLElement>("#upgrade-error");
const authStatusEl = document.querySelector<HTMLElement>("#pricing-auth-status");

const monthlyLabel = document.querySelector<HTMLButtonElement>("#billing-label-monthly");
const annualLabel = document.querySelector<HTMLButtonElement>("#billing-label-annual");
const billingSwitch = document.querySelector<HTMLButtonElement>("#billing-switch");
const switchThumb = document.querySelector<HTMLElement>("#billing-switch-thumb");
const saveBadge = document.querySelector<HTMLElement>("#billing-save-badge");
const priceCompareEl = document.querySelector<HTMLElement>("#pro-price-compare");
const priceAmountEl = document.querySelector<HTMLElement>("#pro-price-amount");
const pricePeriodEl = document.querySelector<HTMLElement>("#pro-price-period");
const billingCaptionEl = document.querySelector<HTMLElement>("#pro-billing-caption");

let selectedInterval: BillingInterval = "monthly";

function setIntervalSelection(interval: BillingInterval): void {
  selectedInterval = interval;
  const isAnnual = interval === "annual";

  billingSwitch?.setAttribute("aria-checked", String(isAnnual));
  billingSwitch?.classList.toggle("bg-brand", isAnnual);
  billingSwitch?.classList.toggle("bg-border-default", !isAnnual);
  switchThumb?.classList.toggle("translate-x-3.5", isAnnual);
  switchThumb?.classList.toggle("translate-x-0.5", !isAnnual);
  switchThumb?.classList.toggle("bg-white", isAnnual);
  switchThumb?.classList.toggle("bg-fg-primary", !isAnnual);

  monthlyLabel?.classList.toggle("text-fg-primary", !isAnnual);
  monthlyLabel?.classList.toggle("text-fg-muted", isAnnual);

  annualLabel?.classList.toggle("text-fg-primary", isAnnual);
  annualLabel?.classList.toggle("text-fg-muted", !isAnnual);

  saveBadge?.classList.toggle("border-brand", isAnnual);
  saveBadge?.classList.toggle("text-fg-primary", isAnnual);
  saveBadge?.classList.toggle("border-border-default/60", !isAnnual);
  saveBadge?.classList.toggle("text-fg-muted", !isAnnual);

  priceCompareEl?.classList.toggle("opacity-100", isAnnual);
  priceCompareEl?.classList.toggle("opacity-0", !isAnnual);
  priceCompareEl?.setAttribute("aria-hidden", String(!isAnnual));
  if (priceAmountEl) priceAmountEl.textContent = isAnnual ? "$8" : "$12";
  if (pricePeriodEl) pricePeriodEl.textContent = "/ month";
  if (billingCaptionEl) {
    billingCaptionEl.textContent = isAnnual
      ? "Billed $96 annually. Cancel anytime."
      : "Billed monthly. Cancel anytime.";
  }
}

function syncAuthUI(): void {
  const { user, isLoading } = useAuthStore.getState();
  const pro = isProUser();

  if (authStatusEl) {
    if (isLoading) {
      authStatusEl.textContent = "";
    } else if (user) {
      authStatusEl.textContent = `${user.email} (${pro ? "Pro" : "Free"})`;
    } else {
      authStatusEl.textContent = "Not signed in";
    }
  }

  if (ctaLoadingEl && upgradeBtn && manageBillingBtn) {
    ctaLoadingEl.classList.toggle("hidden", !isLoading);

    const showUpgrade = !isLoading && !pro;
    const showManage = !isLoading && pro;

    upgradeBtn.classList.toggle("hidden", !showUpgrade);
    upgradeBtn.classList.toggle("flex", showUpgrade);
    manageBillingBtn.classList.toggle("hidden", !showManage);
    manageBillingBtn.classList.toggle("flex", showManage);
  }
}

billingSwitch?.addEventListener("click", () =>
  setIntervalSelection(selectedInterval === "monthly" ? "annual" : "monthly"),
);
monthlyLabel?.addEventListener("click", () => setIntervalSelection("monthly"));
annualLabel?.addEventListener("click", () => setIntervalSelection("annual"));

upgradeBtn?.addEventListener("click", async () => {
  errorEl?.classList.add("hidden");

  if (!useAuthStore.getState().user) {
    openAuthModal();
    return;
  }

  upgradeBtn.disabled = true;
  upgradeBtn.classList.add("opacity-50");

  try {
    await openPaddleCheckout(selectedInterval);
  } catch (err: any) {
    if (errorEl) {
      errorEl.textContent = err.message || "Failed to launch checkout.";
      errorEl.classList.remove("hidden");
    }
  } finally {
    upgradeBtn.disabled = false;
    upgradeBtn.classList.remove("opacity-50");
  }
});

manageBillingBtn?.addEventListener("click", () => {
  void openCustomerBillingPortal();
});

useAuthStore.subscribe(syncAuthUI);
syncAuthUI();
void useAuthStore.getState().checkAuth();
