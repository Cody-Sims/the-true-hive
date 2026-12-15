interface CatalogProductOption {
  key: string;
  title: string;
  variants: { key: string; label: string }[];
}

interface FeedbackReceipt {
  feedbackId: string;
  bonusPointsAwarded: number;
  pointsBalance: number | null;
  referralCode: string | null;
  referralUrl: string | null;
}

const form = document.querySelector<HTMLFormElement>(
  "form[data-feedback-form]",
);
if (form) initFeedbackForm(form);

function initFeedbackForm(formEl: HTMLFormElement) {
  const errorBox = document.querySelector<HTMLElement>("[data-feedback-error]");
  const receiptBox = document.querySelector<HTMLElement>(
    "[data-feedback-receipt]",
  );
  const submitButton = formEl.querySelector<HTMLButtonElement>(
    "[data-feedback-submit]",
  );
  const notesInput = formEl.querySelector<HTMLTextAreaElement>(
    'textarea[name="notes"]',
  );
  const notesCounter = formEl.querySelector<HTMLElement>(
    "[data-notes-counter]",
  );
  const productSelect = formEl.querySelector<HTMLSelectElement>(
    'select[name="productKey"]',
  );
  const variantSelect = formEl.querySelector<HTMLSelectElement>(
    'select[name="variantKey"]',
  );
  const freeSampleCheckbox = formEl.querySelector<HTMLInputElement>(
    'input[type="checkbox"][name="receivedFreeSample"]',
  );
  const quoteConsentCopy = formEl.querySelector<HTMLElement>(
    "[data-quote-consent-copy]",
  );
  const copyButton = document.querySelector<HTMLButtonElement>(
    "[data-copy-referral]",
  );
  const copyStatus = document.querySelector<HTMLElement>("[data-copy-status]");

  let catalog: CatalogProductOption[] = [];
  try {
    catalog = JSON.parse(
      formEl.dataset.feedbackCatalog || "[]",
    ) as CatalogProductOption[];
  } catch {
    catalog = [];
  }

  const updateCounter = () => {
    if (!notesInput || !notesCounter) return;
    const len = [...notesInput.value].length;
    notesCounter.textContent = `${len} / 500 characters`;
  };
  notesInput?.addEventListener("input", updateCounter);
  updateCounter();

  if (productSelect && variantSelect && catalog.length > 0) {
    const syncVariants = () => {
      const selected = catalog.find((p) => p.key === productSelect.value);
      variantSelect.replaceChildren();
      const anyOption = document.createElement("option");
      anyOption.value = "";
      anyOption.textContent = "Any format";
      variantSelect.appendChild(anyOption);
      for (const variant of selected?.variants ?? []) {
        const option = document.createElement("option");
        option.value = variant.key;
        option.textContent = variant.label;
        variantSelect.appendChild(option);
      }
    };
    productSelect.addEventListener("change", syncVariants);
  }

  if (freeSampleCheckbox && quoteConsentCopy) {
    const syncConsentCopy = () => {
      quoteConsentCopy.textContent = freeSampleCheckbox.checked
        ? "You may quote my anonymous feedback on thetruehive.com (labeled as a gifted sample)."
        : "You may quote my anonymous feedback on thetruehive.com (labeled as a gifted sample when received free).";
    };
    freeSampleCheckbox.addEventListener("change", syncConsentCopy);
    syncConsentCopy();
  }

  let currentReferralUrl = "";
  copyButton?.addEventListener("click", async () => {
    if (!currentReferralUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(currentReferralUrl);
        if (copyStatus) copyStatus.textContent = "Referral link copied.";
        return;
      }
    } catch {
      // Fallback below when clipboard permission is unavailable.
    }
    if (copyStatus) {
      copyStatus.textContent = `Copy this link manually: ${currentReferralUrl}`;
    }
  });

  const showError = (message: string) => {
    if (!errorBox) return;
    errorBox.textContent = message;
    errorBox.hidden = false;
    errorBox.focus();
  };

  const clearError = () => {
    if (!errorBox) return;
    errorBox.textContent = "";
    errorBox.hidden = true;
  };

  const showReceipt = (receipt: FeedbackReceipt) => {
    if (!receiptBox) return;
    const bonusBadge = receiptBox.querySelector<HTMLElement>(
      "[data-receipt-bonus-badge]",
    );
    const balanceEl = receiptBox.querySelector<HTMLElement>(
      "[data-receipt-balance]",
    );
    const summaryEl = receiptBox.querySelector<HTMLElement>(
      "[data-receipt-summary]",
    );
    const referralBlock = receiptBox.querySelector<HTMLElement>(
      "[data-receipt-referral-block]",
    );
    const referralUrlEl = receiptBox.querySelector<HTMLElement>(
      "[data-receipt-referral-url]",
    );
    const heading = receiptBox.querySelector<HTMLElement>(
      "#feedback-receipt-heading",
    );

    if (bonusBadge) {
      if (receipt.bonusPointsAwarded > 0) {
        bonusBadge.textContent = `+${receipt.bonusPointsAwarded} Hive Points added!`;
        bonusBadge.hidden = false;
      } else {
        bonusBadge.hidden = true;
      }
    }
    if (balanceEl) {
      if (typeof receipt.pointsBalance === "number") {
        balanceEl.textContent = `Current balance: ${receipt.pointsBalance} Hive Points`;
        balanceEl.hidden = false;
      } else {
        balanceEl.hidden = true;
      }
    }
    if (summaryEl) {
      summaryEl.textContent =
        receipt.bonusPointsAwarded > 0
          ? `Your honest soap longevity notes are recorded and +${receipt.bonusPointsAwarded} Hive Points have been added to your account.`
          : "Your honest soap longevity notes have been recorded in our small-batch studio ledger.";
    }
    if (referralBlock && referralUrlEl) {
      if (receipt.referralUrl) {
        currentReferralUrl = receipt.referralUrl;
        referralUrlEl.textContent = receipt.referralUrl;
        referralBlock.hidden = false;
      } else {
        currentReferralUrl = "";
        referralBlock.hidden = true;
      }
    }

    formEl.hidden = true;
    receiptBox.hidden = false;
    heading?.focus();
  };

  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    clearError();

    if (!formEl.reportValidity()) return;

    const data = new FormData(formEl);
    const hiddenFreeSample = formEl.querySelector<HTMLInputElement>(
      'input[type="hidden"][name="receivedFreeSample"]',
    );
    const receivedFreeSample = hiddenFreeSample
      ? hiddenFreeSample.value === "true"
      : Boolean(freeSampleCheckbox?.checked);

    const payload = {
      sampleCode: String(data.get("sampleCode") ?? "").trim() || null,
      productKey: String(data.get("productKey") ?? "").trim(),
      variantKey: String(data.get("variantKey") ?? "").trim() || null,
      washMethod: String(data.get("washMethod") ?? ""),
      storageMethod: String(data.get("storageMethod") ?? ""),
      daysLasted: Number.parseInt(String(data.get("daysLasted") ?? ""), 10),
      washesLasted: Number.parseInt(String(data.get("washesLasted") ?? ""), 10),
      comfortScore: Number.parseInt(String(data.get("comfortScore") ?? ""), 10),
      latherScore: Number.parseInt(String(data.get("latherScore") ?? ""), 10),
      scentScore: Number.parseInt(String(data.get("scentScore") ?? ""), 10),
      overallScore: Number.parseInt(String(data.get("overallScore") ?? ""), 10),
      wouldBuy: String(data.get("wouldBuy") ?? ""),
      notes: String(data.get("notes") ?? "").trim() || null,
      receivedFreeSample,
      publicQuoteConsent: Boolean(
        formEl.querySelector<HTMLInputElement>(
          'input[name="publicQuoteConsent"]',
        )?.checked,
      ),
      email: String(data.get("email") ?? "").trim() || null,
    };

    formEl.setAttribute("aria-busy", "true");
    if (submitButton) submitButton.disabled = true;

    try {
      const response = await fetch("/api/feedback", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => ({}))) as Partial<
        FeedbackReceipt & { error?: { code?: string; message?: string } }
      >;
      if (!response.ok) {
        showError(
          result.error?.message ||
            "We could not submit your feedback right now. Please review your answers and try again.",
        );
        return;
      }
      showReceipt({
        feedbackId: String(result.feedbackId ?? ""),
        bonusPointsAwarded: Number(result.bonusPointsAwarded ?? 0),
        pointsBalance:
          typeof result.pointsBalance === "number"
            ? result.pointsBalance
            : null,
        referralCode:
          typeof result.referralCode === "string" ? result.referralCode : null,
        referralUrl:
          typeof result.referralUrl === "string" ? result.referralUrl : null,
      });
    } catch {
      showError(
        "Could not reach The True Hive server. Check your connection and try again.",
      );
    } finally {
      formEl.removeAttribute("aria-busy");
      if (submitButton) submitButton.disabled = false;
    }
  });
}
