import { initPickup } from "./pickup.ts";
import { NO_BUYER_SESSION_MESSAGE } from "./pickup-state.ts";
import {
  LOOKUP_NOT_FOUND,
  normalizeReference,
  retryHint,
} from "./order-lookup-input.ts";

type Source = "lookup" | "member";

const FLAG = "true-hive-order-lookup";
const REFERENCE = /^[0-9a-f-]{8,36}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function initLookup(root: HTMLElement) {
  if (root.dataset["lookupReady"]) return;
  root.dataset["lookupReady"] = "true";
  const isMember = root.dataset["orderLookupMember"] === "true";
  const q = <T extends HTMLElement>(selector: string) =>
    root.querySelector<T>(selector);
  const formPanel = q("[data-lookup-form-panel]")!;
  const memberPanel = q("[data-lookup-member-panel]");
  const memberHost = q("[data-lookup-member-host]");
  const resultPanel = q("[data-lookup-result-panel]")!;
  const resultHost = q("[data-lookup-result-host]")!;
  const resultTitle = q("#order-lookup-result-title")!;
  const resetButton = q<HTMLButtonElement>("[data-lookup-reset]")!;
  const form = q<HTMLFormElement>("[data-lookup-form]")!;
  const reference = q<HTMLInputElement>("#order-lookup-reference")!;
  const email = q<HTMLInputElement>("#order-lookup-email")!;
  const errorBox = q("[data-lookup-error]")!;
  const submit = q<HTMLButtonElement>("[data-lookup-submit]")!;
  const submitLabel = submit.querySelector("span") ?? submit;
  const liveStatus = q("[data-lookup-status]")!;
  const template = q<HTMLTemplateElement>("[data-lookup-app-template]")!;
  const fieldErrors = new Map<HTMLInputElement, HTMLElement>([
    [reference, q("#order-lookup-reference-error")!],
    [email, q("#order-lookup-email-error")!],
  ]);
  let observer: MutationObserver | null = null;
  let busy = false;

  const announce = (message: string) => {
    liveStatus.textContent = "";
    // A changed node is announced reliably even when the same text repeats.
    window.setTimeout(() => (liveStatus.textContent = message), 30);
  };
  function clearErrors() {
    for (const [input, node] of fieldErrors) {
      node.textContent = "";
      input.removeAttribute("aria-invalid");
    }
    errorBox.hidden = true;
    errorBox.textContent = "";
  }
  function showFormError(message: string) {
    errorBox.textContent = message;
    errorBox.hidden = false;
    errorBox.focus();
  }

  function unmount() {
    observer?.disconnect();
    observer = null;
    memberHost?.replaceChildren();
    resultHost.replaceChildren();
  }
  function mount(source: Source, host: HTMLElement) {
    unmount();
    host.append(template.content.cloneNode(true));
    const app = host.querySelector<HTMLElement>("[data-pickup-mode]")!;
    // Tells the pickup app which credential to use on every request when a visitor holds several.
    app.dataset["pickupSource"] = source;
    const status = app.querySelector<HTMLElement>("[data-pickup-status]")!;
    // The shared pickup app words a missing credential for checkout browsers; say it for this page.
    observer = new MutationObserver(() => {
      if (status.textContent?.startsWith(NO_BUYER_SESSION_MESSAGE)) {
        status.dataset["tone"] = "error";
        status.textContent =
          source === "member"
            ? "Your sign-in has ended. Sign in again on Hive Rewards, or look up an order by its number."
            : "This lookup has ended. Use “Look up a different order” to find your order again.";
      }
    });
    observer.observe(status, { childList: true, characterData: true });
    initPickup(app);
  }

  function showForm(focus: boolean) {
    unmount();
    resultPanel.hidden = true;
    formPanel.hidden = false;
    if (memberPanel && memberHost) {
      memberPanel.hidden = false;
      mount("member", memberHost);
    }
    if (focus) reference.focus();
  }
  function showResult() {
    unmount();
    formPanel.hidden = true;
    if (memberPanel) memberPanel.hidden = true;
    resultPanel.hidden = false;
    mount("lookup", resultHost);
    resultTitle.focus();
  }

  function validate() {
    clearErrors();
    const problems: [HTMLInputElement, string][] = [];
    const ref = normalizeReference(reference.value);
    const mail = email.value.trim();
    if (!ref)
      problems.push([reference, "Enter the order number from your receipt."]);
    else if (!REFERENCE.test(ref))
      problems.push([
        reference,
        "Use the 8 letters and numbers from your receipt, like A6F95E95.",
      ]);
    if (!mail) problems.push([email, "Enter the email used at checkout."]);
    else if (mail.length > 254 || !EMAIL.test(mail))
      problems.push([
        email,
        "Enter a full email address, like name@example.com.",
      ]);
    for (const [input, message] of problems) {
      fieldErrors.get(input)!.textContent = message;
      input.setAttribute("aria-invalid", "true");
    }
    if (problems.length) {
      problems[0]![0].focus();
      announce(
        problems.length === 1
          ? "One field needs attention."
          : "Two fields need attention.",
      );
      return null;
    }
    return { reference: ref, email: mail };
  }

  function setBusy(value: boolean) {
    busy = value;
    submit.disabled = value;
    submit.setAttribute("aria-busy", String(value));
    submitLabel.textContent = value ? "Looking up…" : "Find my order";
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const input = validate();
    if (!input) return;
    setBusy(true);
    announce("Looking up your order…");
    try {
      const response = await fetch("/api/pickup/lookup", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(15_000),
      });
      const body: unknown = await response.json().catch(() => null);
      if (
        response.ok &&
        body &&
        typeof body === "object" &&
        (body as { found?: unknown }).found === true
      ) {
        email.value = "";
        reference.value = "";
        try {
          sessionStorage.setItem(FLAG, "1");
        } catch {
          // Without storage a reload simply asks for the details again.
        }
        announce("Order found. Loading your pickup details.");
        showResult();
        return;
      }
      if (response.status === 429) {
        const message = `Too many attempts. Please wait ${retryHint(response.headers.get("Retry-After"))} and try again.`;
        showFormError(message);
        announce(message);
      } else if (response.status === 404) {
        showFormError(LOOKUP_NOT_FOUND);
        announce(LOOKUP_NOT_FOUND);
      } else if (response.status === 400) {
        const message = "Check the order number and email, then try again.";
        showFormError(message);
        announce(message);
      } else {
        const message =
          "We couldn't look that up just now. Refresh the page and try again, or contact the shop.";
        showFormError(message);
        announce(message);
      }
    } catch {
      const message =
        "We couldn't reach the shop. Check your connection and try again.";
      showFormError(message);
      announce(message);
    } finally {
      setBusy(false);
    }
  });
  for (const input of [reference, email])
    input.addEventListener("input", () => {
      fieldErrors.get(input)!.textContent = "";
      input.removeAttribute("aria-invalid");
    });

  resetButton.addEventListener("click", async () => {
    resetButton.disabled = true;
    let cleared = true;
    try {
      const response = await fetch("/api/pickup/lookup/clear", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(15_000),
      });
      cleared = response.ok;
    } catch {
      cleared = false;
    }
    try {
      sessionStorage.removeItem(FLAG);
    } catch {
      // Nothing was stored.
    }
    resetButton.disabled = false;
    clearErrors();
    showForm(true);
    announce(
      cleared
        ? "Lookup cleared. Enter another order number and email."
        : "Lookup cleared on this page. It could not be ended on the server, and it expires on its own within an hour.",
    );
  });

  let remembered = false;
  try {
    remembered = !isMember && sessionStorage.getItem(FLAG) === "1";
  } catch {
    remembered = false;
  }
  if (remembered) showResult();
  else showForm(false);
}

if (typeof document !== "undefined")
  for (const root of document.querySelectorAll<HTMLElement>(
    "[data-order-lookup]",
  ))
    initLookup(root);
