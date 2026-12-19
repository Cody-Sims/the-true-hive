/*
 * Progressive enhancement for identifiers. Server markup:
 *   <span data-copy-id="<full id>" data-copy-label="order ID">#A1B2C3D4</span>
 * adds a Copy button and a polite status announcement. Without JavaScript or
 * clipboard support nothing is added; the full id stays in the page.
 */
const RESET_MS = 2000;

async function writeClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  if (!copied) throw new Error("copy failed");
}

export function enhanceCopyIds(root: ParentNode = document) {
  for (const host of root.querySelectorAll<HTMLElement>("[data-copy-id]")) {
    const value = host.dataset["copyId"];
    if (!value || host.dataset["copyReady"]) continue;
    host.dataset["copyReady"] = "true";
    const label = host.dataset["copyLabel"] || "ID";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "inventory-copy-button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", `Copy ${label}`);
    const status = document.createElement("span");
    status.className = "inventory-copy-status";
    status.setAttribute("role", "status");
    let timer: number | undefined;
    button.addEventListener("click", async () => {
      window.clearTimeout(timer);
      try {
        await writeClipboard(value);
        button.textContent = "Copied";
        status.textContent = `Copied ${label}`;
      } catch {
        button.textContent = "Copy failed";
        status.textContent = `Could not copy ${label}. Select it manually.`;
      }
      timer = window.setTimeout(() => {
        button.textContent = "Copy";
        status.textContent = "";
      }, RESET_MS);
    });
    host.append(" ", button, status);
  }
}

if (typeof document !== "undefined") enhanceCopyIds();
