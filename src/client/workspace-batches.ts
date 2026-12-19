// Batches page behaviour that sits next to maker.ts without changing its requests.
const DISABLED_REASON =
  "Confirm unlocks after you preview deductions and every supply is covered.";
const ENABLED_REASON =
  "Preview looks good. Confirming records the batch and deducts the supplies shown.";

function syncConfirmReason() {
  const button = document.querySelector<HTMLButtonElement>(
    "[data-confirm-batch]",
  );
  const reason = document.querySelector<HTMLElement>(
    "[data-batch-confirm-reason]",
  );
  if (!button || !reason) return;
  const sync = () => {
    if (button.closest("fieldset:disabled")) return;
    reason.textContent = button.disabled ? DISABLED_REASON : ENABLED_REASON;
  };
  new MutationObserver(sync).observe(button, {
    attributes: true,
    attributeFilter: ["disabled"],
  });
  sync();
}

function releaseTotal(form: HTMLFormElement) {
  let total = 0;
  for (const name of ["release", "discard"])
    for (const input of form.querySelectorAll<HTMLInputElement>(
      `input[name="${name}"]`,
    ))
      total += Math.max(0, Number(input.value) || 0);
  return total;
}

function initReleaseForms() {
  for (const form of document.querySelectorAll<HTMLFormElement>(
    'form[data-maker-form="release"]',
  )) {
    const submit = form.querySelector<HTMLButtonElement>(
      "[data-release-submit]",
    );
    const hint = form.querySelector<HTMLElement>("[data-release-reason]");
    const reason = form.querySelector<HTMLInputElement>('input[name="reason"]');
    if (!submit) continue;
    const sync = () => {
      const missing: string[] = [];
      if (releaseTotal(form) <= 0) missing.push("units to release or discard");
      if (!reason?.value.trim()) missing.push("a reason");
      submit.disabled = missing.length > 0;
      if (hint)
        hint.textContent = missing.length
          ? `Enter ${missing.join(" and ")} to continue.`
          : "Ready to release.";
    };
    form.addEventListener("input", sync);
    form.addEventListener("change", sync);
    for (const button of form.querySelectorAll<HTMLButtonElement>(
      "[data-release-all]",
    ))
      button.addEventListener("click", () => {
        const fieldset = button.closest("fieldset");
        const release = fieldset?.querySelector<HTMLInputElement>(
          'input[name="release"]',
        );
        const discard = fieldset?.querySelector<HTMLInputElement>(
          'input[name="discard"]',
        );
        if (release) release.value = button.dataset["releaseAll"] ?? "";
        if (discard) discard.value = "0";
        sync();
        release?.focus();
      });
    sync();
  }
}

// A link to #batch-<id> lands on a collapsed queue entry: open it.
function openHashTarget() {
  let id = "";
  try {
    id = decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return;
  }
  if (!id) return;
  const target = document.getElementById(id);
  if (target instanceof HTMLDetailsElement) {
    target.open = true;
    target.scrollIntoView();
  }
}

// maker.ts is bundled on every making view, so only run on the batches page.
if (document.querySelector("[data-batches-layout]")) {
  syncConfirmReason();
  initReleaseForms();
  openHashTarget();
  window.addEventListener("hashchange", openHashTarget);
}
