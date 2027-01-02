import { useAuthStore } from "../core/auth/authStore";
import { openAuthModal } from "./authModal";
import {
  openPaddleCheckout,
  openCustomerBillingPortal,
  type BillingInterval,
} from "../core/billing/paddleClient";
import { createModal, type ModalController } from "./modal";

let upgradeModalEl: HTMLElement | null = null;
let upgradeModal: ModalController | null = null;

export function initProUpgradeModal(): void {
  window.addEventListener("wrongfirst:open-upgrade-modal", () => {
    openProUpgradeModal();
  });

  window.addEventListener("wrongfirst:open-billing-portal", () => {
    openCustomerBillingPortal();
  });
}

export function openProUpgradeModal(): void {
  const user = useAuthStore.getState().user;
  if (!user) {
    openAuthModal();
    return;
  }

  if (!upgradeModalEl) {
    createProUpgradeModal();
  }

  upgradeModal?.open();
}

export function closeProUpgradeModal(): void {
  upgradeModal?.close();
}

function createProUpgradeModal(): void {
  upgradeModalEl = document.createElement("div");
  upgradeModalEl.id = "pro-upgrade-modal";
  upgradeModalEl.className =
    "hidden fixed inset-0 z-100 items-center justify-center bg-black/30 backdrop-blur-[2px] p-4";

  const checkIcon = `<svg class="w-3.5 h-3.5 text-brand shrink-0 mt-0.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;

  upgradeModalEl.innerHTML = `
    <div class="bg-bg-surface ring-1 ring-border-default/60 rounded-lg shadow-2xl w-full max-w-sm relative flex flex-col overflow-hidden text-fg-primary animate-in fade-in zoom-in-95 duration-150">
      <div class="relative px-6 pt-6 pb-5 border-b border-border-default/50 flex flex-col items-center gap-5">
        <button id="close-upgrade-modal-btn" class="icon-btn icon-btn--md icon-btn--modal absolute top-3 right-3" title="Close">
        </button>

        <div class="relative flex items-baseline gap-1">
          <span
            id="pro-price-compare"
            aria-hidden="true"
            class="absolute right-full mr-2 text-base font-mono text-fg-muted/70 line-through whitespace-nowrap opacity-0 pointer-events-none transition-opacity duration-150"
          >$12</span>
          <span id="pro-price-amount" class="text-3xl font-semibold tracking-tight font-mono text-fg-primary leading-none tabular-nums">$12</span>
          <span id="pro-price-period" class="text-xs text-fg-muted whitespace-nowrap">/ month</span>
        </div>

        <div class="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 w-full text-[11px] select-none">
          <button
            type="button"
            id="billing-label-monthly"
            class="justify-self-end whitespace-nowrap transition-colors cursor-pointer font-medium text-fg-primary"
          >
            Monthly
          </button>
          <button
            type="button"
            id="billing-switch"
            role="switch"
            aria-checked="false"
            aria-label="Bill annually"
            class="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full bg-border-default transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-brand"
          >
            <span
              id="billing-switch-thumb"
              class="pointer-events-none block h-3 w-3 rounded-full bg-fg-primary translate-x-0.5 transition-transform duration-150"
            ></span>
          </button>
          <button
            type="button"
            id="billing-label-annual"
            class="justify-self-start inline-flex items-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer font-medium text-fg-muted hover:text-fg-primary"
          >
            <span>Annual</span>
            <span
              id="billing-save-badge"
              class="px-1.5 py-0.5 rounded text-[10px] font-medium leading-none border whitespace-nowrap transition-colors text-fg-muted border-border-default/60"
            >Save 33%</span>
          </button>
        </div>
      </div>

      <ul class="px-6 py-5 space-y-3.5 text-xs">
        <li class="flex items-start gap-2.5">
          ${checkIcon}
          <div>
            <div class="font-medium text-fg-primary">Full content access</div>
            <div class="text-fg-muted mt-0.5 leading-relaxed">Unlock every course, exercise track, and walkthrough.</div>
          </div>
        </li>
        <li class="flex items-start gap-2.5">
          ${checkIcon}
          <div>
            <div class="font-medium text-fg-primary">Managed Rubber Duck AI</div>
            <div class="text-fg-muted mt-0.5 leading-relaxed">Built-in code tutoring without configuring your own API key.</div>
          </div>
        </li>
        <li class="flex items-start gap-2.5">
          ${checkIcon}
          <div>
            <div class="font-medium text-fg-primary">Progress sync &amp; tracking</div>
            <div class="text-fg-muted mt-0.5 leading-relaxed">Sync your code, notes, and completed exercises across devices.</div>
          </div>
        </li>
      </ul>

      <div class="px-6 pb-6 pt-1 flex flex-col gap-2.5">
        <button
          id="confirm-upgrade-btn"
          class="w-full h-9 px-4 bg-brand hover:opacity-90 active:scale-[0.99] text-white font-medium text-xs rounded-[0.3125rem] transition-all flex items-center justify-center cursor-pointer"
        >
          Upgrade to Pro
        </button>
        <div id="upgrade-error" class="hidden text-xs text-red-500 text-center font-medium"></div>
        <p id="pro-billing-caption" class="text-[11px] text-fg-muted text-center">Billed monthly. Cancel anytime.</p>
      </div>
    </div>
  `;

  document.body.appendChild(upgradeModalEl);

  upgradeModal = createModal({
    modal: upgradeModalEl,
    closeBtn: upgradeModalEl.querySelector<HTMLButtonElement>("#close-upgrade-modal-btn"),
    restoreFocus: true,
  });

  const upgradeBtn = upgradeModalEl.querySelector("#confirm-upgrade-btn") as HTMLButtonElement;
  const errorEl = upgradeModalEl.querySelector("#upgrade-error") as HTMLElement;
  const monthlyLabel = upgradeModalEl.querySelector("#billing-label-monthly") as HTMLButtonElement;
  const annualLabel = upgradeModalEl.querySelector("#billing-label-annual") as HTMLButtonElement;
  const billingSwitch = upgradeModalEl.querySelector("#billing-switch") as HTMLButtonElement;
  const switchThumb = upgradeModalEl.querySelector("#billing-switch-thumb") as HTMLElement;
  const saveBadge = upgradeModalEl.querySelector("#billing-save-badge") as HTMLElement;
  const priceCompareEl = upgradeModalEl.querySelector("#pro-price-compare") as HTMLElement;
  const priceAmountEl = upgradeModalEl.querySelector("#pro-price-amount") as HTMLElement;
  const pricePeriodEl = upgradeModalEl.querySelector("#pro-price-period") as HTMLElement;
  const billingCaptionEl = upgradeModalEl.querySelector("#pro-billing-caption") as HTMLElement;

  let selectedInterval: BillingInterval = "monthly";

  function setIntervalSelection(interval: BillingInterval): void {
    selectedInterval = interval;
    const isAnnual = interval === "annual";

    billingSwitch.setAttribute("aria-checked", String(isAnnual));
    billingSwitch.classList.toggle("bg-brand", isAnnual);
    billingSwitch.classList.toggle("bg-border-default", !isAnnual);
    switchThumb.classList.toggle("translate-x-3.5", isAnnual);
    switchThumb.classList.toggle("translate-x-0.5", !isAnnual);
    switchThumb.classList.toggle("bg-white", isAnnual);
    switchThumb.classList.toggle("bg-fg-primary", !isAnnual);

    monthlyLabel.classList.toggle("text-fg-primary", !isAnnual);
    monthlyLabel.classList.toggle("text-fg-muted", isAnnual);

    annualLabel.classList.toggle("text-fg-primary", isAnnual);
    annualLabel.classList.toggle("text-fg-muted", !isAnnual);

    saveBadge.classList.toggle("border-brand", isAnnual);
    saveBadge.classList.toggle("text-fg-primary", isAnnual);
    saveBadge.classList.toggle("border-border-default/60", !isAnnual);
    saveBadge.classList.toggle("text-fg-muted", !isAnnual);

    priceCompareEl.classList.toggle("opacity-100", isAnnual);
    priceCompareEl.classList.toggle("opacity-0", !isAnnual);
    priceCompareEl.setAttribute("aria-hidden", String(!isAnnual));
    priceAmountEl.textContent = isAnnual ? "$8" : "$12";
    pricePeriodEl.textContent = "/ month";
    billingCaptionEl.textContent = isAnnual
      ? "Billed $96 annually. Cancel anytime."
      : "Billed monthly. Cancel anytime.";
  }

  billingSwitch?.addEventListener("click", () =>
    setIntervalSelection(selectedInterval === "monthly" ? "annual" : "monthly"),
  );
  monthlyLabel?.addEventListener("click", () => setIntervalSelection("monthly"));
  annualLabel?.addEventListener("click", () => setIntervalSelection("annual"));

  upgradeBtn?.addEventListener("click", async () => {
    errorEl.classList.add("hidden");
    upgradeBtn.disabled = true;
    upgradeBtn.classList.add("opacity-50");

    try {
      await openPaddleCheckout(selectedInterval);
      closeProUpgradeModal();
    } catch (err: any) {
      errorEl.textContent = err.message || "Failed to launch checkout.";
      errorEl.classList.remove("hidden");
    } finally {
      upgradeBtn.disabled = false;
      upgradeBtn.classList.remove("opacity-50");
    }
  });
}
