import type { AdminOrder } from "../domain/admin.ts";
import { orderStateView } from "../domain/order-states.ts";
import { STATUS_ICON_PATHS } from "../components/admin/presentation.ts";

const RECONCILABLE = new Set(["creating", "open", "reconciliation_required"]);

export function orderStateLabel(state: string): string {
  return orderStateView(state).label;
}

/** Re-renders the state badge from the same label/tone/icon map the server uses. */
function updateBadge(order: AdminOrder, badge: HTMLElement) {
  const view = orderStateView(order.state);
  badge.dataset["orderState"] = order.state;
  badge.dataset["tone"] = view.tone;
  badge.title = view.summary;
  const text = badge.querySelector(".inventory-badge-text");
  if (text) text.textContent = view.label;
  badge
    .querySelector(".inventory-badge-icon path")
    ?.setAttribute("d", STATUS_ICON_PATHS[view.icon]);
}

/**
 * Brings the page in line with an order the server just confirmed: badge,
 * revision, and no stale action cards or state notices. The full detail is
 * re-rendered by the server, so the operator is offered "Show updated order".
 */
export function applyOrderUpdate(
  order: AdminOrder,
  root: ParentNode = document,
) {
  const detail = root.querySelector<HTMLElement>("[data-order-detail]");
  const changed = detail ? detail.dataset["state"] !== order.state : true;
  const badge = root.querySelector<HTMLElement>("[data-order-state]");
  if (badge) updateBadge(order, badge);
  const revision = root.querySelector("[data-order-revision]");
  if (revision) revision.textContent = String(order.revision);
  if (!detail || !changed) return;
  detail.dataset["state"] = order.state;
  for (const stale of detail.querySelectorAll<HTMLElement>(
    "[data-order-stale]",
  ))
    stale.hidden = true;
  for (const body of detail.querySelectorAll<HTMLElement>(
    "[data-order-action-body]",
  ))
    body.hidden = true;
  detail.removeAttribute("data-sticky-bar");
  for (const panel of detail.querySelectorAll<HTMLElement>(
    "[data-admin-reconcile-panel]",
  )) {
    for (const button of panel.querySelectorAll<HTMLElement>(
      "[data-admin-reconcile-order]",
    ))
      button.hidden = !RECONCILABLE.has(order.state);
    const reload = panel.querySelector<HTMLElement>(
      "[data-admin-reconcile-reload]",
    );
    if (reload) reload.hidden = true;
  }
  const updated = detail.querySelector<HTMLElement>("[data-order-updated]");
  const text = detail.querySelector<HTMLElement>("[data-order-updated-text]");
  if (updated && text) {
    text.textContent = `Order updated to ${orderStateView(order.state).label}. Reload to see the latest timeline and actions.`;
    updated.hidden = false;
  }
}

function setupRelease(form: HTMLFormElement) {
  const submit = form.querySelector<HTMLButtonElement>("[data-release-submit]");
  const label = form.querySelector<HTMLElement>("[data-release-label]");
  const confirmBox = form.querySelector<HTMLElement>("[data-writeoff-confirm]");
  const confirm = form.querySelector<HTMLInputElement>(
    'input[name="confirmWriteOff"]',
  );
  if (!submit || !label || !confirmBox || !confirm) return;
  const sync = () => {
    const picked = form.querySelector<HTMLInputElement>(
      'input[name="resolution"]:checked',
    )?.value;
    const writeOff = picked === "write_off";
    label.textContent =
      picked === "release_to_sellable"
        ? "Release to sellable stock"
        : writeOff
          ? "Write off stock"
          : "Record stock disposition";
    submit.dataset["variant"] = writeOff ? "danger" : "primary";
    confirmBox.hidden = !writeOff;
    confirm.required = writeOff;
    if (!writeOff) confirm.checked = false;
    const busy =
      Boolean(form.dataset["phase"]) && form.dataset["phase"] !== "idle";
    submit.disabled = busy || (writeOff && !confirm.checked);
  };
  form.addEventListener("change", sync);
  form.addEventListener("admin:phase", sync);
  sync();
}

export function initOrderDetail(root: ParentNode = document) {
  for (const form of root.querySelectorAll<HTMLFormElement>(
    '[data-admin-form="order-release"]',
  ))
    setupRelease(form);
  for (const button of root.querySelectorAll<HTMLButtonElement>(
    "[data-order-reload]",
  ))
    button.addEventListener("click", () => window.location.reload());
}
