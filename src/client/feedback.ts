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
    notesCounter.textContent = `${len} / 500`;
  };
  notesInput?.addEventListener("input", updateCounter);
  updateCounter();

  // Live completion progress bar (9 required answers)
  const progressRoot = formEl.querySelector<HTMLElement>(
    "[data-feedback-progress]",
  );
  const progressLabel = formEl.querySelector<HTMLElement>(
    "[data-progress-label]",
  );
  const progressPill = formEl.querySelector<HTMLElement>(
    "[data-progress-pill]",
  );
  const progressFill = formEl.querySelector<HTMLElement>(
    "[data-progress-fill]",
  );

  const requiredRadioGroups = [
    "washMethod",
    "storageMethod",
    "comfortScore",
    "latherScore",
    "scentScore",
    "overallScore",
    "wouldBuy",
  ] as const;

  const updateProgress = () => {
    if (!progressRoot || !progressFill || !progressLabel || !progressPill) {
      return;
    }
    let completed = 0;
    const total = requiredRadioGroups.length + 2;
    for (const group of requiredRadioGroups) {
      if (formEl.querySelector(`input[name="${group}"]:checked`)) completed++;
    }
    const daysInput = formEl.querySelector<HTMLInputElement>(
      'input[name="daysLasted"]',
    );
    const washesInput = formEl.querySelector<HTMLInputElement>(
      'input[name="washesLasted"]',
    );
    if (daysInput?.value && daysInput.checkValidity()) completed++;
    if (washesInput?.value && washesInput.checkValidity()) completed++;

    const pct = Math.max(6, Math.round((completed / total) * 100));
    progressFill.style.width = `${pct}%`;
    const isComplete = completed >= total;
    progressRoot.dataset.complete = String(isComplete);
    progressLabel.textContent = isComplete
      ? "All set — ready to submit!"
      : `${completed} of ${total} quick answers`;
    progressPill.textContent = isComplete
      ? "Ready"
      : `${Math.round((completed / total) * 100)}%`;
  };

  // Segmented 1–10 progressive fill + live score badge
  const ratingGroups = formEl.querySelectorAll<HTMLElement>(
    "[data-rating-group]",
  );
  const syncRatingGroup = (groupEl: HTMLElement) => {
    const fieldName = groupEl.dataset.ratingGroup;
    if (!fieldName) return;
    const checked = groupEl.querySelector<HTMLInputElement>("input:checked");
    const selected = checked ? Number.parseInt(checked.value, 10) : 0;
    const badge = formEl.querySelector<HTMLElement>(
      `[data-rating-badge="${fieldName}"]`,
    );
    if (badge) {
      if (selected > 0) {
        badge.textContent = `${selected} / 10`;
        badge.dataset.active = "true";
      } else {
        badge.textContent = "— / 10";
        delete badge.dataset.active;
      }
    }
    for (const cell of groupEl.querySelectorAll<HTMLElement>(
      "[data-rating-cell]",
    )) {
      const value = Number.parseInt(cell.dataset.ratingCell ?? "0", 10);
      cell.dataset.inRange =
        selected > 0 && value < selected ? "true" : "false";
    }
  };

  for (const groupEl of ratingGroups) {
    groupEl.addEventListener("change", () => {
      syncRatingGroup(groupEl);
      updateProgress();
    });
    syncRatingGroup(groupEl);
  }

  // Longevity steppers (− / +) and quick-pick presets
  const syncPresetStates = (inputId: string) => {
    const input = formEl.querySelector<HTMLInputElement>(`#${inputId}`);
    if (!input) return;
    for (const chip of formEl.querySelectorAll<HTMLButtonElement>(
      `[data-preset-target="${inputId}"]`,
    )) {
      chip.setAttribute(
        "aria-pressed",
        String(input.value === chip.dataset.presetValue),
      );
    }
  };

  for (const stepBtn of formEl.querySelectorAll<HTMLButtonElement>(
    "[data-step-target]",
  )) {
    stepBtn.addEventListener("click", () => {
      const targetId = stepBtn.dataset.stepTarget;
      const delta = Number.parseInt(stepBtn.dataset.stepDelta ?? "0", 10);
      if (!targetId || !delta) return;
      const input = formEl.querySelector<HTMLInputElement>(`#${targetId}`);
      if (!input) return;
      const min = Number.parseInt(input.min || "1", 10);
      const max = Number.parseInt(input.max || "1000", 10);
      const current = Number.parseInt(input.value, 10);
      const base = Number.isFinite(current)
        ? current
        : Number.parseInt(input.placeholder || String(min), 10);
      const next = Math.min(max, Math.max(min, base + delta));
      input.value = String(next);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  for (const presetBtn of formEl.querySelectorAll<HTMLButtonElement>(
    "[data-preset-target]",
  )) {
    presetBtn.addEventListener("click", () => {
      const targetId = presetBtn.dataset.presetTarget;
      const value = presetBtn.dataset.presetValue;
      if (!targetId || !value) return;
      const input = formEl.querySelector<HTMLInputElement>(`#${targetId}`);
      if (!input) return;
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  for (const id of ["fb-days", "fb-washes"]) {
    const input = formEl.querySelector<HTMLInputElement>(`#${id}`);
    input?.addEventListener("input", () => {
      syncPresetStates(id);
      updateProgress();
    });
    syncPresetStates(id);
  }

  formEl.addEventListener("change", updateProgress);
  updateProgress();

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

  // Answers (never the email address) survive reloads for this tab only.
  const draftKey = "true-hive-feedback-draft";
  const draftFields = [
    "productKey",
    "variantKey",
    "washMethod",
    "storageMethod",
    "daysLasted",
    "washesLasted",
    "comfortScore",
    "latherScore",
    "scentScore",
    "overallScore",
    "wouldBuy",
    "notes",
    "publicQuoteConsent",
  ];
  const storage = (() => {
    try {
      return window.sessionStorage;
    } catch {
      return null;
    }
  })();

  const saveDraft = () => {
    if (!storage) return;
    const draft: Record<string, string> = {};
    for (const name of draftFields) {
      for (const el of formEl.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >(`[name="${name}"]`)) {
        if (el instanceof HTMLInputElement) {
          if (el.type === "hidden") continue;
          if ((el.type === "radio" || el.type === "checkbox") && el.checked) {
            draft[name] = el.value;
          } else if (el.type !== "radio" && el.type !== "checkbox") {
            draft[name] = el.value;
          }
        } else {
          draft[name] = el.value;
        }
      }
    }
    try {
      storage.setItem(draftKey, JSON.stringify(draft));
    } catch {
      // Storage may be full or blocked; the form still works.
    }
  };

  const restoreDraft = () => {
    if (!storage) return;
    let draft: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(storage.getItem(draftKey) || "{}");
      if (parsed && typeof parsed === "object") {
        draft = parsed as Record<string, unknown>;
      }
    } catch {
      return;
    }
    for (const name of draftFields) {
      const value = draft[name];
      if (typeof value !== "string") continue;
      for (const el of formEl.querySelectorAll<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >(`[name="${name}"]`)) {
        if (el instanceof HTMLInputElement) {
          if (el.type === "hidden") continue;
          if (el.type === "radio" || el.type === "checkbox") {
            if (el.value !== value) continue;
            el.checked = true;
          } else {
            el.value = value;
          }
        } else {
          el.value = value;
        }
        el.dispatchEvent(
          new Event(el instanceof HTMLTextAreaElement ? "input" : "change", {
            bubbles: true,
          }),
        );
      }
    }
  };

  restoreDraft();
  formEl.addEventListener("input", saveDraft);
  formEl.addEventListener("change", saveDraft);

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

    try {
      storage?.removeItem(draftKey);
    } catch {
      // Nothing else to clear.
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
