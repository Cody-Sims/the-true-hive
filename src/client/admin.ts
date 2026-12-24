import type {
  AdminInventoryLevel,
  AdminLocation,
  AdminOrder,
  AdminProduct,
  AdminDeletionReceipt,
} from "../domain/admin.ts";
import type { StoreSettings } from "../domain/storefront.ts";
import type { StatusTone } from "../domain/order-states.ts";
import { initSkuSuggestions } from "./sku.ts";
import { initLabelPrinting } from "./barcode-print.ts";
import { setupWorkbench, workbenchFingerprint } from "./workbench.ts";
import {
  money,
  STATUS_ICON_PATHS,
  TONE_ICONS,
} from "../components/admin/presentation.ts";
import {
  inventoryFamilySummary,
  stockHistoryHref,
} from "../components/admin/inventory.ts";
import {
  productStatusView,
  STOCK_STATE_VIEWS,
  stockKeyFor,
} from "../domain/product-state.ts";
import {
  applyOrderUpdate,
  initOrderDetail,
  orderStateLabel,
} from "./order-detail.ts";

initSkuSuggestions();
initLabelPrinting();
initOrderDetail();

type Payload = Record<string, unknown>;
type Envelope = {
  product?: AdminProduct;
  location?: AdminLocation;
  locations?: AdminLocation[];
  order?: AdminOrder;
  resolution?: "release_to_sellable" | "write_off";
  settings?: StoreSettings;
  deleted?: AdminDeletionReceipt;
  adjustment?: {
    operationId: string;
    beforeOnHand: number;
    onHand: number;
    replayed: boolean;
  };
  level?: AdminInventoryLevel;
  summary?: {
    checked: number;
    settled: number;
    pending: number;
    quarantined: number;
    failed: number;
  };
  error?: { code?: string; message?: string; fields?: Record<string, string> };
};
type Phase = "idle" | "pending" | "uncertain" | "conflict" | "confirmed";

function input(form: HTMLFormElement, name: string) {
  return form.elements.namedItem(name) as HTMLInputElement | null;
}

function text(data: FormData, name: string) {
  return String(data.get(name) ?? "").trim();
}

function integer(value: string, label: string, min = 1) {
  const number = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(number) ||
    number < min ||
    number > 2147483647
  ) {
    throw new Error(`${label} must be a positive, bounded whole number.`);
  }
  return number;
}

function serializeMerchandising(data: FormData) {
  const badge = text(data, "merchandisingBadge");
  const hook = text(data, "merchandisingHook");
  const story = text(data, "merchandisingStory");
  const notes = text(data, "merchandisingNotes")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rawScores = [
    text(data, "merchandisingScoreCreaminess"),
    text(data, "merchandisingScoreWarmth"),
    text(data, "merchandisingScoreFirmness"),
  ];
  const anyScore = rawScores.some(Boolean);
  let scores: [number, number, number] | undefined;
  if (anyScore) {
    if (rawScores.some((value) => !value))
      throw new Error(
        "Enter all three sensory scores (0–100) or leave all three blank.",
      );
    scores = rawScores.map((value) => {
      const parsed = integer(value, "Sensory score", 0);
      if (parsed > 100)
        throw new Error("Sensory scores must be whole numbers from 0 to 100.");
      return parsed;
    }) as [number, number, number];
  }
  const result: Record<string, unknown> = {};
  if (badge) result.badge = badge;
  if (hook) result.hook = hook;
  if (story) result.story = story;
  if (notes.length) result.notes = notes;
  if (scores) result.scores = scores;
  return Object.keys(result).length ? result : null;
}

function serialize(form: HTMLFormElement, action: string): Payload {
  const data = new FormData(form);
  const editing = form.dataset.method === "PUT";
  const revision =
    form.dataset.adminForm === "pickup" ||
    form.dataset.adminForm === "order-release" ||
    form.dataset.adminForm === "adjustment" ||
    editing
      ? {
          expectedRevision: integer(text(data, "expectedRevision"), "Revision"),
        }
      : {};
  switch (form.dataset.adminForm) {
    case "product": {
      if (editing && (action === "archive" || action === "restore"))
        return { ...revision, action };
      if (action === "publish" && form.dataset.productStatus === "archived")
        throw new Error(
          "Restore the archived product to draft before publishing.",
        );
      const product = {
        key: text(data, "key"),
        slug: text(data, "slug"),
        title: text(data, "title"),
        summary: text(data, "summary"),
        details: text(data, "details")
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean),
        ...(data.has("ingredients")
          ? {
              ingredients: text(data, "ingredients")
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean),
            }
          : {}),
        category: text(data, "category"),
        imageKey: text(data, "imageKey"),
        kind: text(data, "kind"),
        ...(data.has("stripeTaxCode")
          ? { stripeTaxCode: text(data, "stripeTaxCode") || null }
          : {}),
        ...(data.has("taxBehavior")
          ? { taxBehavior: text(data, "taxBehavior") || null }
          : {}),
        ...(data.has("merchandisingBadge") ||
        data.has("merchandisingHook") ||
        data.has("merchandisingStory") ||
        data.has("merchandisingNotes") ||
        data.has("merchandisingScoreCreaminess") ||
        data.has("merchandisingScoreWarmth") ||
        data.has("merchandisingScoreFirmness")
          ? { merchandising: serializeMerchandising(data) }
          : {}),
      };
      const variants = [
        ...form.querySelectorAll<HTMLFieldSetElement>("[data-admin-variant]"),
      ].map((row) => {
        const value = (name: string) =>
          (
            row.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? ""
          ).trim();
        const price = value("priceMinor");
        const scentInput =
          row.querySelector<HTMLInputElement>('[name="scent"]');
        const scentValue = scentInput?.value.trim() ?? "";
        const scentBaseline = scentInput?.defaultValue.trim() ?? "";
        return {
          key: value("variantKey"),
          sku: row.querySelector<HTMLInputElement>('[name="sku"]')?.value ?? "",
          label: value("label"),
          ...(scentInput && (scentValue || scentBaseline)
            ? { scent: scentValue || null }
            : {}),
          priceMinor: price ? integer(price, "Variant price") : null,
          currency: "USD",
          active: row.querySelector<HTMLInputElement>('[name="variantActive"]')!
            .checked,
        };
      });
      if (
        action === "publish" &&
        (product.kind !== "active" ||
          !variants.some(
            (variant) => variant.active && variant.priceMinor !== null,
          ))
      ) {
        throw new Error(
          "Publication requires an active real product and an active positive-price USD variant.",
        );
      }
      if (variants.length > 50)
        throw new Error("Review no more than 50 variants at a time.");
      return { ...revision, ...(editing ? { action } : {}), product, variants };
    }
    case "location":
      return {
        ...revision,
        location: {
          key: text(data, "key"),
          name: text(data, "name"),
          publicLabel: text(data, "publicLabel") || null,
          active: data.has("active"),
          pickupEnabled: data.has("pickupEnabled"),
        },
      };
    case "store":
      return {
        ...revision,
        purchasesEnabled: data.has("purchasesEnabled"),
      };
    case "adjustment": {
      const amount = integer(text(data, "amount"), "Amount");
      const direction = text(data, "direction");
      if (direction !== "increase" && direction !== "reduce")
        throw new Error("Choose increase or reduce.");
      return {
        ...revision,
        variantKey: text(data, "variantKey"),
        locationKey: text(data, "locationKey"),
        delta: direction === "reduce" ? -amount : amount,
        reason: text(data, "reason"),
      };
    }
    case "pickup":
      if (!data.has("confirmedPickup"))
        throw new Error("Confirm physical pickup before recording it.");
      return revision;
    case "order-release": {
      const resolution = text(data, "resolution");
      if (resolution !== "release_to_sellable" && resolution !== "write_off")
        throw new Error(
          "Choose whether to release the unpicked items to sellable stock or write them off.",
        );
      if (
        resolution === "write_off" &&
        form.querySelector('[name="confirmWriteOff"]') &&
        !data.has("confirmWriteOff")
      )
        throw new Error("Confirm that the write-off can't be undone.");
      const reason = text(data, "reason");
      if (!reason || reason.length > 500)
        throw new Error(
          "Enter an operator reason between 1 and 500 characters.",
        );
      return { ...revision, resolution, reason };
    }
    default:
      throw new Error(
        "This form is not configured for an inventory operation.",
      );
  }
}

async function request(
  path: string,
  method = "GET",
  body?: string,
  timeoutMs = 15000,
) {
  const url = new URL(path, window.location.origin);
  if (
    url.origin !== window.location.origin ||
    !url.pathname.startsWith("/api/admin/")
  ) {
    throw new Error("Only same-origin inventory requests are allowed.");
  }
  const csrf =
    document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content ||
    document.querySelector<HTMLElement>("[data-csrf-token]")?.dataset.csrfToken;
  if (method !== "GET" && !csrf)
    throw new Error("A signed session token is required. Sign in again.");
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url.href, {
      method,
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        ...(body
          ? { "Content-Type": "application/json", "X-CSRF-Token": csrf! }
          : {}),
      },
      ...(body ? { body } : {}),
    });
    const result = (await response.json()) as Envelope;
    return { response, body: result };
  } finally {
    window.clearTimeout(timeout);
  }
}

function showLevel(level: AdminInventoryLevel) {
  for (const node of document.querySelectorAll<HTMLElement>("[data-level]")) {
    if (
      node.dataset.variant !== level.variantKey ||
      node.dataset.location !== level.locationKey
    )
      continue;
    for (const key of [
      "onHand",
      "held",
      "committed",
      "unavailable",
      "sellable",
      "revision",
    ] as const) {
      const quantity = node.querySelector<HTMLElement>(
        `[data-quantity="${key}"]`,
      );
      if (quantity) quantity.textContent = String(level[key]);
    }
  }
  document.dispatchEvent(
    new CustomEvent("admin:stock-level", { detail: level }),
  );
}

function setupProductPreview(form: HTMLFormElement) {
  const preview = form.querySelector<HTMLElement>("[data-product-preview]");
  if (!preview) return;
  const image = preview.querySelector<HTMLImageElement>(
    ".product-illustration",
  )!;
  const labels = {
    soap: ["Soap", "The daily ritual"],
    honey: ["Honey", "For the table"],
    candles: ["Candles", "A slower moment"],
    gifts: ["Gifts", "For someone good"],
  };
  const value = (name: string) => input(form, name)?.value.trim() ?? "";
  const setText = (selector: string, text: string) => {
    preview.querySelector<HTMLElement>(selector)!.textContent = text;
  };
  const update = () => {
    setText("[data-preview-title-text]", value("title") || "Your product name");
    setText(
      ".shelf-description",
      value("summary") || "Your short summary will appear here.",
    );
    setText("[data-preview-url]", `/goods/${value("slug") || "your-product"}`);
    const category = value("category");
    const label = Object.hasOwn(labels, category)
      ? labels[category as keyof typeof labels]!
      : ["Choose a category", "The True Hive collection"];
    setText(".eyebrow", label[0]!);
    setText(".shelf-ticket", label[1]!);
    const concept = value("kind") === "concept";
    setText(".pill", concept ? "Concept product" : "Product information");
    const art = value("imageKey");
    const template = [
      ...preview.querySelectorAll<HTMLTemplateElement>("[data-preview-art]"),
    ].find((entry) => entry.dataset.previewArt === art);
    const illustration = template?.content.querySelector("img");
    const photo = !concept ? preview.dataset.previewPhotoSrc : undefined;
    const src = photo || illustration?.getAttribute("src");
    preview.toggleAttribute("data-preview-image-empty", !src);
    if (src && image.getAttribute("src") !== src) image.src = src;
    image.alt = photo ? (preview.dataset.previewPhotoAlt ?? "") : "";
    image.width = photo ? Number(preview.dataset.previewPhotoWidth) : 420;
    image.height = photo ? Number(preview.dataset.previewPhotoHeight) : 360;
    setText(
      ".art-caption",
      photo
        ? "Product photo"
        : src
          ? "Original illustration"
          : "Choose an illustration",
    );
    const artPanel = preview.querySelector<HTMLElement>(".shelf-art")!;
    artPanel.classList.remove("soap-art", "honey-art", "candle-art");
    if (template) artPanel.classList.add(`${art}-art`);
    const fillLines = (
      selector: string,
      name: string,
      tag: string,
      empty: string,
    ) => {
      const host = preview.querySelector(selector)!;
      const lines = value(name)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      host.replaceChildren(
        ...(lines.length ? lines : [empty]).map((line) => {
          const node = document.createElement(tag);
          node.textContent = line;
          return node;
        }),
      );
    };
    fillLines(
      "[data-preview-details]",
      "details",
      "p",
      "No details entered yet.",
    );
    fillLines(
      "[data-preview-ingredients]",
      "ingredients",
      "li",
      "Ingredients not provided.",
    );
    const variants = [
      ...form.querySelectorAll<HTMLElement>(
        "[data-admin-variants] > [data-admin-variant]",
      ),
    ];
    preview.querySelector("[data-preview-variants]")!.replaceChildren(
      ...variants.map((row) => {
        const item = document.createElement("li");
        const label = row
          .querySelector<HTMLInputElement>('[name="label"]')!
          .value.trim();
        const rawPrice = row
          .querySelector<HTMLInputElement>('[name="priceMinor"]')!
          .value.trim();
        const price =
          /^\d+$/.test(rawPrice) &&
          Number(rawPrice) > 0 &&
          Number(rawPrice) <= 2147483647
            ? new Intl.NumberFormat("en-US", {
                style: "currency",
                currency: "USD",
              }).format(Number(rawPrice) / 100)
            : rawPrice
              ? "Incomplete price — review"
              : "Price not set";
        const active = row.querySelector<HTMLInputElement>(
          '[name="variantActive"]',
        )!.checked;
        item.textContent = `${label || "Unnamed format"} · ${price}${active ? "" : " · inactive"}`;
        return item;
      }),
    );
  };
  const card = preview.querySelector<HTMLButtonElement>("[data-preview-card]")!;
  const full = preview.querySelector<HTMLButtonElement>("[data-preview-full]")!;
  const detail = preview.querySelector<HTMLElement>("[data-preview-detail]")!;
  const selectView = (expanded: boolean) => {
    detail.hidden = !expanded;
    card.setAttribute("aria-pressed", String(!expanded));
    full.setAttribute("aria-pressed", String(expanded));
  };
  card.addEventListener("click", () => selectView(false));
  full.addEventListener("click", () => selectView(true));
  const updateOwned = (event: Event) => {
    const target = event.target as
      (Element & { form?: HTMLFormElement }) | null;
    if (target && "form" in target && target.form !== form) return;
    update();
  };
  form.addEventListener("input", updateOwned);
  form.addEventListener("change", updateOwned);
  update();
  return update;
}

function setup(form: HTMLFormElement) {
  let phase: Phase = "idle";
  let intent: {
    payload: Payload;
    body: string;
    endpoint?: string;
    method?: string;
    deletion?: { type: "product" | "variant"; key: string; productKey: string };
  } | null = null;
  let reviewedRevision: number | null = null;
  let confirmedProductRevision: number | null = null;
  let currentOrder: AdminOrder | null = null;
  const fields = form.querySelector<HTMLFieldSetElement>(
    "[data-intent-fields]",
  )!;
  const status = form.querySelector<HTMLElement>("[data-admin-status]")!;
  const errors = form.querySelector<HTMLUListElement>("[data-admin-errors]")!;
  const retry = form.querySelector<HTMLButtonElement>("[data-admin-retry]")!;
  const refresh = form.querySelector<HTMLButtonElement>(
    "[data-admin-refresh]",
  )!;
  const review = form.querySelector<HTMLButtonElement>("[data-admin-review]")!;
  const receipt = form.querySelector<HTMLElement>("[data-admin-receipt]")!;
  const receiptText = form.querySelector<HTMLElement>(
    "[data-admin-receipt-text]",
  )!;
  const current = form.querySelector<HTMLElement>("[data-admin-current]")!;
  const currentText = form.querySelector<HTMLElement>(
    "[data-admin-current-text]",
  )!;
  if (form.dataset.adminForm === "product" && form.dataset.method === "POST") {
    const name = input(form, "title")!;
    const identifiers = ["key", "slug"].map((key) => ({
      field: input(form, key)!,
      suggested: !input(form, key)!.value,
    }));
    for (const identifier of identifiers) {
      identifier.field.addEventListener("input", () => {
        identifier.suggested = false;
      });
    }
    name.addEventListener("input", () => {
      if (phase !== "idle") return;
      const suggestion = name.value
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80)
        .replace(/-+$/g, "");
      for (const identifier of identifiers) {
        if (identifier.suggested) identifier.field.value = suggestion;
      }
    });
  }
  const updateProductPreview = setupProductPreview(form);
  setupWorkbench(form);

  function updateSubmitters() {
    for (const button of form.querySelectorAll<HTMLButtonElement>(
      'button[type="submit"], [data-admin-delete-product], [data-admin-delete-variant]',
    )) {
      if (button.form !== form) continue;
      button.disabled =
        phase !== "idle" ||
        form.dataset.workbenchBlocked === "true" ||
        form.dataset.photoBlocked === "true";
    }
  }

  form.addEventListener("admin:photo-phase", updateSubmitters);

  function state(next: Phase, message: string) {
    phase = next;
    form.dataset.phase = next;
    form.setAttribute("aria-busy", String(next === "pending"));
    fields.disabled = next !== "idle";
    updateSubmitters();
    retry.hidden = next !== "uncertain";
    refresh.hidden = next !== "conflict" && next !== "confirmed";
    refresh.disabled = !form.dataset.refresh;
    review.hidden = next !== "conflict" || reviewedRevision === null;
    status.textContent = message;
    form.dispatchEvent(new CustomEvent("admin:phase", { bubbles: true }));
    if (next !== "pending") status.focus();
  }

  function clearCompactCount() {
    if (!form.hasAttribute("data-stock-compact")) return;
    for (const name of ["amount", "reason"]) {
      const field = input(form, name);
      if (field) field.value = "";
    }
  }

  function fieldErrors(fields?: Record<string, string>) {
    errors.replaceChildren();
    for (const node of form.querySelectorAll<
      Element & { form?: HTMLFormElement }
    >("[aria-invalid]")) {
      if ("form" in node && node.form !== form) continue;
      node.removeAttribute("aria-invalid");
    }
    for (const [key, message] of Object.entries(fields ?? {}).slice(0, 30)) {
      const item = document.createElement("li");
      item.textContent = `${key.slice(0, 100)}: ${String(message).slice(0, 500)}`;
      errors.append(item);
      input(form, key)?.setAttribute("aria-invalid", "true");
    }
    errors.hidden = !errors.childElementCount;
  }

  function applyRecord(body: Envelope) {
    const product = body.product;
    if (product) {
      for (const variant of product.variants)
        for (const level of variant.levels) showLevel(level);
    }
    if (body.level) showLevel(body.level);
    let revision: number | undefined;
    switch (form.dataset.adminForm) {
      case "product":
        revision = product?.revision;
        break;
      case "location":
        revision = (
          body.location ??
          body.locations?.find(
            (location) => location.key === input(form, "key")?.value,
          )
        )?.revision;
        break;
      case "adjustment":
        revision =
          body.level?.revision ??
          product?.variants
            .find((variant) => variant.key === input(form, "variantKey")?.value)
            ?.levels.find(
              (level) =>
                level.locationKey === input(form, "locationKey")?.value,
            )?.revision;
        break;
      case "pickup":
      case "order-release":
        currentOrder = body.order ?? null;
        revision = body.order?.revision;
        if (body.order) applyOrderUpdate(body.order);
        break;
      case "store":
        if (typeof body.settings?.purchasesEnabled !== "boolean")
          throw new Error("The current store setting could not be verified.");
        revision = body.settings.revision;
        break;
    }
    if (!Number.isInteger(revision) || revision! < 1)
      throw new Error("A current revision could not be verified.");
    if (form.dataset.adminForm === "store" && body.settings) {
      const saved = form.elements.namedItem("purchasesEnabled");
      if (saved instanceof HTMLInputElement)
        saved.defaultChecked = body.settings.purchasesEnabled;
      for (const node of form.querySelectorAll("[data-store-status]"))
        node.textContent = body.settings.purchasesEnabled
          ? "New checkouts allowed"
          : "New checkouts paused";
      for (const node of form.querySelectorAll("[data-store-revision]"))
        node.textContent = String(revision);
    }
    const location =
      body.location ??
      body.locations?.find(
        (location) => location.key === input(form, "key")?.value,
      );
    const record =
      form.dataset.adminForm === "store"
        ? body.settings
        : product
          ? {
              key: product.key,
              revision: product.revision,
              title: product.title,
              slug: product.slug,
              summary: product.summary,
              details: product.details,
              ingredients: product.ingredients ?? [],
              category: product.category,
              imageKey: product.imageKey,
              kind: product.kind,
              status: product.status,
              variants: product.variants.map((variant) => ({
                key: variant.key,
                sku: variant.sku,
                label: variant.label,
                active: variant.active,
                priceMinor: variant.priceMinor,
                currency: variant.currency,
                levels: variant.levels,
              })),
            }
          : (location ??
            (body.order
              ? {
                  id: body.order.id,
                  state: body.order.state,
                  revision: body.order.revision,
                  locationKey: body.order.locationKey,
                  lines: body.order.lines,
                  totalMinor: body.order.totalMinor,
                  refundedMinor: body.order.refundedMinor ?? 0,
                  disputeState: body.order.disputeState ?? null,
                  pickedUpAt: body.order.pickedUpAt,
                }
              : body.level));
    currentText.textContent = JSON.stringify(record, null, 2);
    current.hidden = false;
    return revision!;
  }

  async function authoritative() {
    if (!form.dataset.refresh)
      throw new Error(
        "Open the newly created record to review its current state.",
      );
    const { response, body } = await request(form.dataset.refresh);
    if (!response.ok) throw new Error("Current server record is unavailable.");
    return applyRecord(body);
  }

  async function resolveConflict() {
    reviewedRevision = null;
    refresh.disabled = true;
    review.hidden = true;
    try {
      reviewedRevision = await authoritative();
      state(
        "conflict",
        `Conflict: current server revision ${reviewedRevision} is shown. Your form values are preserved. Review the refreshed record before allowing a new operation.`,
      );
    } catch {
      state(
        "conflict",
        "Conflict: current records could not be verified. Your values are preserved; refresh and review before submitting a new intent.",
      );
    }
  }

  function reviewInterveningProductRevision(revision: number) {
    if (
      form.dataset.adminForm !== "product" ||
      confirmedProductRevision === null ||
      revision <= confirmedProductRevision
    )
      return false;
    intent = null;
    reviewedRevision = revision;
    state(
      "conflict",
      `Your product save at revision ${confirmedProductRevision} is confirmed, but the refreshed server record is now revision ${revision}. Your earlier form values are preserved. Review the newer record explicitly or reopen it before allowing another operation.`,
    );
    return true;
  }

  function setVerifiedRevision(revision: number) {
    const expected = input(form, "expectedRevision");
    if (expected) expected.value = String(revision);
    if (
      confirmedProductRevision === revision &&
      form.dataset.adminForm === "product"
    )
      form.dispatchEvent(
        new CustomEvent("admin:product-current", {
          detail: {
            revision,
            expectedRevision: intent?.payload.expectedRevision,
          },
        }),
      );
  }

  form.addEventListener("admin:photo-current", (event) => {
    if (
      form.dataset.adminForm !== "product" ||
      form.dataset.method !== "PUT" ||
      form.dataset.photoBlocked !== "true" ||
      phase !== "idle"
    )
      return;
    const { expectedRevision, revision, photo } = (
      event as CustomEvent<{
        expectedRevision: number;
        revision: number;
        photo: AdminProduct["photo"];
      }>
    ).detail;
    const expected = input(form, "expectedRevision");
    if (
      !expected ||
      Number(expected.value) !== expectedRevision ||
      revision !== expectedRevision + 1
    )
      return;
    expected.value = String(revision);
    const displayed = form.querySelector("[data-workbench-record-revision]");
    if (displayed) displayed.textContent = String(revision);
    const preview = form.querySelector<HTMLElement>("[data-product-preview]");
    if (preview) {
      if (photo) {
        preview.dataset.previewPhotoSrc = `${form.dataset.endpoint}/photo?revision=${revision}`;
        preview.dataset.previewPhotoAlt = photo.alt;
        preview.dataset.previewPhotoWidth = String(photo.width);
        preview.dataset.previewPhotoHeight = String(photo.height);
      } else {
        delete preview.dataset.previewPhotoSrc;
        delete preview.dataset.previewPhotoAlt;
        delete preview.dataset.previewPhotoWidth;
        delete preview.dataset.previewPhotoHeight;
      }
      updateProductPreview?.();
    }
    form.dispatchEvent(
      new CustomEvent("admin:photo-revision", {
        detail: { expectedRevision, revision },
      }),
    );
  });

  function showReceipt(body: Envelope) {
    receipt.hidden = false;
    const operationId = String(intent!.payload.operationId);
    if (body.deleted) {
      receiptText.textContent = `Operation ${operationId} confirmed: ${body.deleted.type} ${body.deleted.key} deleted, product revision ${body.deleted.revision}. Open the authoritative record before another operation.`;
    } else if (form.dataset.adminForm === "store" && body.settings) {
      receiptText.textContent = `Operation ${operationId} confirmed: ${body.settings.purchasesEnabled ? "New checkouts allowed" : "New checkouts paused"}, revision ${body.settings.revision}. Payment and tax configuration remain separate.`;
    } else if (body.adjustment) {
      const result = body.adjustment;
      receiptText.textContent = `Operation ${result.operationId}: recorded on hand ${result.beforeOnHand} → ${result.onHand}${result.replayed ? " (same operation replayed)" : ""}. Current quantities are shown separately and may differ from this original receipt.`;
    } else if (body.product) {
      receiptText.textContent = `Operation ${operationId} confirmed: product ${body.product.key}, ${body.product.status}, revision ${body.product.revision}.`;
    } else if (body.location) {
      receiptText.textContent = `Operation ${operationId} confirmed: location ${body.location.key}, revision ${body.location.revision}.`;
    } else if (body.order) {
      const disposition = body.resolution ? ` (${body.resolution})` : "";
      receiptText.textContent = `Operation ${operationId} confirmed: order ${body.order.id}, ${body.order.state}${disposition}, revision ${body.order.revision}.`;
    }
    const resource =
      body.deleted?.type === "product"
        ? "products"
        : body.settings
          ? "store"
          : body.product
            ? `products/${encodeURIComponent(body.product.key)}`
            : body.location
              ? `locations/${encodeURIComponent(body.location.key)}`
              : null;
    if (resource) {
      const link = document.createElement("a");
      link.href = `/inventory/${resource}`;
      link.textContent = "Open the authoritative record";
      receipt.querySelector("a")?.remove();
      receipt.append(link);
    }
  }

  async function send() {
    if (!intent || phase === "pending") return;
    const retrying = phase === "uncertain";
    state(
      "pending",
      form.dataset.adminForm === "store"
        ? "Waiting for a verified store-setting receipt. No change has been assumed."
        : "Waiting for a verified server response. No quantity change has been assumed.",
    );
    if (
      form.dataset.workbenchStorage &&
      form.dataset.workbenchSafetyStored !== "true"
    ) {
      if (!retrying) intent = null;
      state(
        retrying ? "uncertain" : "idle",
        retrying
          ? "The same operation was not retried because its local safety marker could not be persisted. Restore browser storage and retry this unchanged operation; do not start a new one."
          : "No request was sent: browser storage could not preserve an unresolved-outcome safety marker. Free local storage and try again. Your edits remain in this tab.",
      );
      return;
    }
    let response: Response;
    let body: Envelope;
    try {
      ({ response, body } = await request(
        intent.endpoint ?? form.dataset.endpoint!,
        intent.method ?? form.dataset.method ?? "POST",
        intent.body,
      ));
    } catch {
      state(
        "uncertain",
        "Outcome unverified. The server may have recorded this operation. Retry the same operation without changing its values; do not submit a new intent.",
      );
      return;
    }
    if (response.status === 409) {
      fieldErrors(body.error?.fields);
      if (
        form.dataset.adminForm === "product" &&
        body.error?.code === "DUPLICATE_RECORD"
      ) {
        intent = null;
        state(
          "idle",
          "A product key, URL name or SKU is already in use. Change the duplicate identifier and try again. Your other draft details are preserved.",
        );
        return;
      }
      state(
        "conflict",
        "Conflict: refreshing the authoritative record before another intent.",
      );
      await resolveConflict();
      return;
    }
    if (!response.ok) {
      fieldErrors(body.error?.fields);
      if (response.status >= 500) {
        state(
          "uncertain",
          "Outcome unverified during a server outage. Retry this unchanged operation; no new correction is allowed yet.",
        );
      } else {
        intent = null;
        state(
          "idle",
          (
            body.error?.message ??
            "The server rejected this request. Your values are preserved."
          ).slice(0, 500),
        );
      }
      return;
    }
    let revision: number;
    try {
      if (
        form.dataset.adminForm === "adjustment" &&
        (!body.adjustment || !body.level)
      )
        throw new Error("Incomplete adjustment receipt.");
      if (
        form.dataset.adminForm === "pickup" &&
        body.order?.state !== "picked_up"
      )
        throw new Error("Pickup is not confirmed.");
      if (
        form.dataset.adminForm === "order-release" &&
        body.order?.state !== "cancelled"
      )
        throw new Error("Stock disposition is not confirmed.");
      if (intent.deletion) {
        const deleted = body.deleted;
        if (
          !deleted ||
          deleted.type !== intent.deletion.type ||
          deleted.key !== intent.deletion.key ||
          deleted.productKey !== intent.deletion.productKey ||
          !Number.isSafeInteger(deleted.revision) ||
          deleted.revision <= Number(intent.payload.expectedRevision)
        )
          throw new Error("A matching deletion receipt could not be verified.");
        if (
          deleted.type === "variant" &&
          (body.product?.key !== deleted.productKey ||
            body.product.revision !== deleted.revision)
        )
          throw new Error(
            "The current product was missing from the variant deletion receipt.",
          );
      }
      if (form.dataset.adminForm === "product") {
        const record = body.product;
        const requestedKey =
          (intent!.payload.product as { key?: string } | undefined)?.key ??
          input(form, "key")?.value;
        if (
          intent.deletion?.type !== "product" &&
          (!record ||
            record.key !== requestedKey ||
            !["draft", "published", "archived"].includes(record.status) ||
            !Array.isArray(record.variants) ||
            !Number.isSafeInteger(record.revision) ||
            record.revision <= Number(intent.payload.expectedRevision ?? 0))
        )
          throw new Error("The product receipt did not match this record.");
        if (record) {
          form.dataset.productStatus = record.status;
          const status = form.querySelector("[data-workbench-record-status]");
          if (status) status.textContent = record.status;
          const revision = form.querySelector(
            "[data-workbench-record-revision]",
          );
          if (revision) revision.textContent = String(record.revision);
        }
      }
      revision =
        intent.deletion?.type === "product"
          ? body.deleted!.revision
          : applyRecord(body);
      showReceipt(body);
    } catch {
      state(
        "uncertain",
        form.dataset.adminForm === "store"
          ? "The response did not verify the store setting. Retry the same unchanged intent; no setting change is assumed."
          : "The response did not verify the operation. Retry the same unchanged intent; no quantity success is assumed.",
      );
      return;
    }
    if (
      form.dataset.adminForm === "product" &&
      (body.product || body.deleted)
    ) {
      confirmedProductRevision = revision;
      form.dispatchEvent(
        new CustomEvent("admin:product-receipt", {
          detail: {
            ...(body.product ?? body.deleted),
            action: intent.payload.action,
            deleted: !!body.deleted,
          },
          bubbles: true,
        }),
      );
    }
    fieldErrors();
    state(
      "confirmed",
      "Server receipt confirmed. Refreshing the current record separately.",
    );
    if (intent.deletion) {
      intent = null;
      form.dataset.recordReloadRequired = "true";
      state(
        "confirmed",
        "Deletion receipt verified. Open the authoritative product list or record to continue; the current form is no longer editable.",
      );
      refresh.hidden = true;
      return;
    }
    if (
      form.dataset.adminForm === "product" &&
      (intent.payload.action === "archive" ||
        intent.payload.action === "restore")
    ) {
      intent = null;
      form.dataset.recordReloadRequired = "true";
      state(
        "confirmed",
        "Record state receipt verified. Open the authoritative product record to review its current controls before another operation. Other unsaved form edits were not part of this state-only action.",
      );
      refresh.hidden = true;
      return;
    }
    try {
      if (form.dataset.refresh) revision = await authoritative();
      if (reviewInterveningProductRevision(revision)) return;
      setVerifiedRevision(revision);
      intent = null;
      clearCompactCount();
      const terminal =
        (form.dataset.method === "POST" &&
          form.dataset.adminForm !== "adjustment") ||
        form.dataset.recordReloadRequired === "true";
      state(
        terminal ? "confirmed" : "idle",
        form.dataset.adminForm === "store"
          ? "Server receipt confirmed; current store setting/revision verified. A further change is a new operation."
          : "Server receipt confirmed; current quantities/revision verified. A further change is a new operation.",
      );
    } catch {
      state(
        "confirmed",
        "The operation is confirmed, but refreshed current records are unavailable. Refresh before another intent; do not repeat a confirmed stock change.",
      );
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (event.target !== form) return;
    if (form.dataset.photoBlocked === "true") {
      status.textContent =
        "Resolve the current photo operation in Photo & details before saving.";
      status.focus();
      return;
    }
    if (phase !== "idle" || form.dataset.workbenchBlocked === "true") return;
    const action =
      (event.submitter as HTMLButtonElement | null)?.value || "save";
    if (action !== "archive" && action !== "restore" && !form.reportValidity())
      return;
    try {
      const existingOperationId =
        form.dataset.adminForm === "order-release"
          ? input(form, "operationId")?.value.trim()
          : "";
      const operationId =
        existingOperationId &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          existingOperationId,
        )
          ? existingOperationId
          : crypto.randomUUID();
      const payload = {
        ...serialize(form, action),
        operationId,
      };
      intent = { payload, body: JSON.stringify(payload) };
      fieldErrors();
      void send();
    } catch (error) {
      state(
        "idle",
        error instanceof Error ? error.message : "Review this form.",
      );
    }
  });
  retry.addEventListener("click", () => {
    if (phase === "uncertain") void send();
  });
  form.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>(
      "[data-admin-delete-product], [data-admin-delete-variant]",
    );
    if (
      !button ||
      button.form !== form ||
      phase !== "idle" ||
      form.dataset.workbenchBlocked === "true" ||
      form.dataset.photoBlocked === "true"
    )
      return;
    if (workbenchFingerprint(form) !== form.dataset.workbenchBaseline) {
      status.textContent =
        "Unsaved edits must be saved or explicitly discarded with Reset to server values before permanent deletion.";
      status.focus();
      return;
    }
    const productKey = input(form, "key")!.value;
    const row = button.closest("[data-admin-variant]");
    const type = row ? "variant" : "product";
    const key = row
      ? row.querySelector<HTMLInputElement>('[name="variantKey"]')!.value
      : productKey;
    if (
      !window.confirm(
        `Permanently delete this ${type} (${key})? This cannot be undone. The server will refuse deletion when inventory, history, orders, photos or publication rules require the record.`,
      )
    )
      return;
    try {
      const payload = {
        operationId: crypto.randomUUID(),
        expectedRevision: integer(
          input(form, "expectedRevision")!.value,
          "Revision",
        ),
      };
      intent = {
        payload,
        body: JSON.stringify(payload),
        method: "DELETE",
        endpoint: `${form.dataset.endpoint}${row ? `/variants/${encodeURIComponent(key)}` : ""}`,
        deletion: { type, key, productKey },
      };
      fieldErrors();
      void send();
    } catch (error) {
      status.textContent =
        error instanceof Error ? error.message : "Review the record revision.";
    }
  });
  refresh.addEventListener("click", async () => {
    if (phase === "conflict") {
      await resolveConflict();
      return;
    }
    if (phase !== "confirmed") return;
    refresh.disabled = true;
    try {
      const revision = await authoritative();
      if (reviewInterveningProductRevision(revision)) return;
      setVerifiedRevision(revision);
      intent = null;
      clearCompactCount();
      const terminal =
        (form.dataset.method === "POST" &&
          form.dataset.adminForm !== "adjustment") ||
        form.dataset.recordReloadRequired === "true";
      state(
        terminal ? "confirmed" : "idle",
        "Current server records verified. The earlier operation remains confirmed.",
      );
    } catch {
      state(
        "confirmed",
        "Current records remain unavailable. The earlier operation is confirmed; do not resubmit it.",
      );
    }
  });
  review.addEventListener("click", () => {
    if (phase !== "conflict" || reviewedRevision === null) return;
    if (
      form.dataset.adminForm === "pickup" &&
      currentOrder?.state !== "paid" &&
      !(
        currentOrder?.state === "partially_refunded" &&
        currentOrder.pickedUpAt === null
      )
    ) {
      state(
        "confirmed",
        "The current order is not paid and eligible for pickup. No new pickup action is permitted.",
      );
      return;
    }
    if (
      form.dataset.adminForm === "order-release" &&
      (currentOrder?.state !== "refunded" || currentOrder.pickedUpAt !== null)
    ) {
      state(
        "confirmed",
        "The current order is not an unpicked refunded order eligible for stock disposition. No new release action is permitted.",
      );
      return;
    }
    const expected = input(form, "expectedRevision");
    if (expected) expected.value = String(reviewedRevision);
    const opField = input(form, "operationId");
    if (opField) opField.value = crypto.randomUUID();
    intent = null;
    reviewedRevision = null;
    state(
      "idle",
      "Current record reviewed. Check your preserved values before confirming a new operation.",
    );
  });
  form
    .querySelector("[data-admin-add-variant]")
    ?.addEventListener("click", () => {
      if (phase !== "idle") return;
      const template = form.querySelector<HTMLTemplateElement>(
        "[data-admin-variant-template]",
      );
      const list = form.querySelector("[data-admin-variants]");
      if (template && list && list.childElementCount < 50) {
        list.append(template.content.cloneNode(true));
        form.dispatchEvent(new Event("input", { bubbles: true }));
        // The identifier fields sit in a closed "Advanced identifiers" panel, so
        // focus goes to the first visible field: the variant name.
        [...list.querySelectorAll(":scope > [data-admin-variant]")]
          .at(-1)
          ?.querySelector<HTMLInputElement>('[name="label"]')
          ?.focus();
      }
    });
}

for (const form of document.querySelectorAll<HTMLFormElement>(
  "[data-admin-form]",
))
  setup(form);

type StockRecord = {
  productKey: string;
  title: string;
  category: string;
  status: string;
  variant: {
    key: string;
    sku: string;
    label: string;
    active: boolean;
    priceMinor: number | null;
  };
  level: AdminInventoryLevel | null;
  locationKey: string;
  locationName: string;
};

// Same markup as StatusBadge.astro: tone icon + text span.
function fillBadge(badge: HTMLElement, label: string, tone: StatusTone) {
  badge.dataset.tone = tone;
  const svg = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(svg, "svg");
  icon.setAttribute("class", "inventory-badge-icon");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("aria-hidden", "true");
  icon.setAttribute("focusable", "false");
  const path = document.createElementNS(svg, "path");
  path.setAttribute("d", STATUS_ICON_PATHS[TONE_ICONS[tone]]);
  icon.append(path);
  const text = document.createElement("span");
  text.className = "inventory-badge-text";
  text.textContent = label;
  badge.replaceChildren(icon, text);
}

function renderRecordMeta(host: HTMLElement, record: StockRecord) {
  const status = productStatusView(record.status);
  const badge = (text: string, tone: StatusTone, hook: string) => {
    const node = document.createElement("span");
    node.className = "inventory-badge";
    node.setAttribute(hook, "");
    fillBadge(node, text, tone);
    return node;
  };
  const price = document.createElement("span");
  price.className = "iw-price";
  price.setAttribute("data-stock-price", "");
  price.append(
    "Price ",
    Object.assign(document.createElement("strong"), {
      textContent: money(record.variant.priceMinor),
    }),
  );
  host.replaceChildren(
    badge(status.label, status.tone, "data-product-status"),
    ...(record.variant.active
      ? []
      : [badge("Inactive variant", "warn", "data-variant-inactive")]),
    price,
  );
}

function setupInventoryWorkspace(workspace: HTMLElement) {
  const inspectorNode = workspace.querySelector<HTMLElement>(
    "[data-stock-inspector]",
  );
  const dialogNode = workspace.querySelector<HTMLDialogElement>(
    "[data-stock-dialog]",
  );
  if (!inspectorNode || !dialogNode) return;
  const inspector = inspectorNode;
  const dialog = dialogNode;
  const home = inspector.parentElement!;
  const formHost = inspector.querySelector<HTMLElement>(
    "[data-stock-form-host]",
  )!;
  const originalControls = formHost.firstElementChild?.cloneNode(true) as
    HTMLElement | undefined;
  const status = workspace.querySelector<HTMLElement>(
    "[data-stock-workspace-status]",
  )!;
  const rows = [...workspace.querySelectorAll<HTMLElement>("[data-stock-row]")];
  const familyLinks = [
    ...workspace.querySelectorAll<HTMLAnchorElement>("[data-stock-family]"),
  ];
  const familyPicker = workspace.querySelector<HTMLSelectElement>(
    "[data-stock-family-picker]",
  );
  let returnFocus: HTMLElement | null = null;
  const selectedRow = () =>
    rows.find((row) => row.classList.contains("is-selected"))!;
  const recordFor = (row: HTMLElement) =>
    JSON.parse(row.dataset.stockRecord!) as StockRecord;
  const currentForm = () => formHost.querySelector<HTMLFormElement>("form");
  const locked = () =>
    !["idle", undefined].includes(currentForm()?.dataset.phase);
  const dirty = () => {
    const form = currentForm();
    return (
      !!form &&
      !formHost.hidden &&
      !!(input(form, "amount")?.value || input(form, "reason")?.value)
    );
  };
  let leaving = false;
  const announce = (message: string) => {
    status.textContent = message;
    status.focus();
    if (dialog.open) {
      const feedback = currentForm()?.querySelector<HTMLElement>(
        "[data-admin-status]",
      );
      if (feedback) {
        feedback.textContent = message;
        feedback.focus();
      }
    }
  };
  const canLeave = () => {
    if (locked()) {
      announce(
        "Resolve the current stock operation before changing products or filters. Retry or review the existing operation.",
      );
      return false;
    }
    return (
      !dirty() ||
      window.confirm(
        "Discard the unsubmitted quantity and reason? No new stock update has been sent.",
      )
    );
  };
  const setStockBadge = (
    badge: HTMLElement,
    level: AdminInventoryLevel | null,
  ) => {
    const key = stockKeyFor(level);
    const view = STOCK_STATE_VIEWS[key];
    badge.dataset.stockState = key;
    fillBadge(badge, view.label, view.tone);
  };
  function updatePreview() {
    const form = currentForm();
    const preview = form?.querySelector<HTMLElement>("[data-stock-preview]");
    const record = recordFor(selectedRow());
    if (!form || !preview || !record.level) return;
    const raw = input(form, "amount")?.value ?? "";
    const reason = input(form, "reason")!;
    reason.setCustomValidity(
      (reason.value.trim().match(/\p{L}/gu) ?? []).length >= 3
        ? ""
        : "Explain why stock changed, for example received delivery or damaged units.",
    );
    const amount = Number(raw);
    const valid =
      /^\d+$/.test(raw) &&
      Number.isSafeInteger(amount) &&
      amount >= 1 &&
      amount <= 2147483647;
    const delta =
      input(form, "direction")?.value === "reduce" ? -amount : amount;
    const next = record.level.onHand + delta;
    const available = record.level.sellable + delta;
    const safe = valid && next <= 2147483647 && available >= 0;
    preview.textContent = !raw
      ? "Enter units to preview the new balance. No stock has changed."
      : !safe
        ? "Enter positive whole units. Reductions cannot use held, committed, or unavailable units."
        : `Preview only: on hand ${record.level.onHand} → ${next}; available ${record.level.sellable} → ${available}. No stock has changed.`;
    const submit = form.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!;
    submit.disabled = locked() || !safe;
  }
  function showFamily(row: HTMLElement, record: StockRecord) {
    for (const link of familyLinks)
      if (link.dataset.stockFamily === record.productKey)
        link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    if (familyPicker) familyPicker.value = record.productKey;
    for (const group of workspace.querySelectorAll<HTMLElement>(
      "[data-product-group]",
    )) {
      group.hidden = group.dataset.productGroup !== record.productKey;
    }
    for (const shelf of workspace.querySelectorAll<HTMLElement>(
      ".inventory-shelf",
    ))
      shelf.hidden = !shelf.contains(row);
    workspace.querySelector<HTMLElement>(
      "[data-stock-family-title]",
    )!.textContent = record.title;
    workspace.querySelector<HTMLElement>(
      "[data-stock-family-category]",
    )!.textContent = record.category;
  }
  function openInspector(receive = false) {
    dialog.toggleAttribute("data-stock-receiving", receive);
    const editor = inspector.querySelector<HTMLDetailsElement>(
      "[data-stock-editor]",
    );
    if (receive && editor && !formHost.hidden) {
      editor.open = true;
      input(currentForm()!, "direction")!.value = "increase";
      updatePreview();
    }
    dialog.append(inspector);
    if (!dialog.open) dialog.showModal();
    const target =
      receive && editor?.open
        ? input(currentForm()!, "amount")
        : inspector.querySelector<HTMLElement>("[data-stock-title]");
    target?.focus();
  }
  function select(row: HTMLElement, inspect = true, receive = false) {
    function inspectSelection() {
      if (inspect) openInspector(receive);
    }
    if (row === selectedRow()) {
      inspectSelection();
      return true;
    }
    if (!canLeave()) return false;
    const record = recordFor(row);
    for (const candidate of rows) {
      const active = candidate === row;
      candidate.classList.toggle("is-selected", active);
      for (const control of candidate.querySelectorAll("[data-stock-select]")) {
        if (control instanceof HTMLButtonElement)
          control.setAttribute("aria-pressed", String(active));
        else if (active) control.setAttribute("aria-current", "true");
        else control.removeAttribute("aria-current");
      }
    }
    status.textContent = "";
    const set = (selector: string, value: string) => {
      inspector.querySelector<HTMLElement>(selector)!.textContent = value;
    };
    set("[data-stock-title]", record.title);
    set("[data-stock-category]", record.category);
    const art = [
      ...workspace.querySelectorAll<HTMLTemplateElement>(
        "[data-stock-art-template]",
      ),
    ].find(
      (template) => template.dataset.stockArtTemplate === record.productKey,
    );
    if (art)
      inspector
        .querySelector("[data-stock-art]")!
        .replaceChildren(art.content.cloneNode(true));
    set(
      "[data-stock-variant]",
      `${record.variant.label} / ${record.variant.sku}`,
    );
    set("[data-stock-location-name]", record.locationName);
    renderRecordMeta(
      inspector.querySelector<HTMLElement>("[data-stock-record-meta]")!,
      record,
    );
    setStockBadge(
      inspector.querySelector<HTMLElement>("[data-inspector-stock-state]")!,
      record.level,
    );
    inspector.querySelector<HTMLAnchorElement>("[data-stock-edit]")!.href =
      `/inventory/products/${encodeURIComponent(record.productKey)}`;
    inspector.querySelector<HTMLAnchorElement>("[data-stock-history]")!.href =
      stockHistoryHref(record.variant.key, record.locationKey);
    inspector.querySelector<HTMLAnchorElement>("[data-stock-photo]")!.href =
      `/inventory/products/${encodeURIComponent(record.productKey)}#workbench-story`;
    inspector.querySelector<HTMLAnchorElement>("[data-stock-labels]")!.href =
      `/inventory/products/${encodeURIComponent(record.productKey)}/labels`;
    inspector.querySelector<HTMLElement>("[data-stock-untracked]")!.hidden =
      !!record.level;
    inspector.querySelector<HTMLElement>("[data-stock-balances]")!.hidden =
      !record.level;
    formHost.hidden = !record.level;
    if (record.level && originalControls) {
      const controls = originalControls.cloneNode(true) as HTMLElement;
      const form = controls.querySelector<HTMLFormElement>("form")!;
      form.dataset.refresh = `/api/admin/products/${encodeURIComponent(record.productKey)}`;
      for (const [name, value] of Object.entries({
        variantKey: record.variant.key,
        locationKey: record.locationKey,
        expectedRevision: record.level.revision,
      }))
        input(form, name)!.value = String(value);
      formHost.replaceChildren(controls);
      setup(form);
      inspector.querySelector<HTMLDetailsElement>("[data-stock-editor]")!.open =
        false;
      const quantities = inspector.querySelector<HTMLElement>("[data-level]")!;
      quantities.dataset.variant = record.variant.key;
      quantities.dataset.location = record.locationKey;
      for (const key of [
        "onHand",
        "held",
        "committed",
        "unavailable",
        "sellable",
        "revision",
      ] as const) {
        quantities.querySelector<HTMLElement>(
          `[data-quantity="${key}"]`,
        )!.textContent = String(record.level[key]);
      }
    }
    updatePreview();
    showFamily(row, record);
    inspectSelection();
    return true;
  }
  function chooseFamily(key: string) {
    const row = rows.find(
      (candidate) => recordFor(candidate).productKey === key,
    );
    return row ? select(row, false) : false;
  }
  function closeInspector() {
    if (!canLeave()) return;
    if (dirty()) {
      currentForm()?.reset();
      updatePreview();
    }
    dialog.close();
  }
  workspace.classList.add("is-enhanced");
  familyPicker?.addEventListener("change", () => {
    if (!chooseFamily(familyPicker.value))
      familyPicker.value = recordFor(selectedRow()).productKey;
  });
  workspace.addEventListener("click", (event) => {
    const target = event.target as Element;
    const family = target.closest<HTMLAnchorElement>("[data-stock-family]");
    if (
      family &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      chooseFamily(family.dataset.stockFamily!);
      return;
    }
    const control = target.closest<HTMLElement>("[data-stock-select]");
    const row = target.closest<HTMLElement>("[data-stock-row]");
    if (
      row &&
      (control || !target.closest("a, button, input, select, textarea")) &&
      !(event as MouseEvent).metaKey &&
      !(event as MouseEvent).ctrlKey &&
      !(event as MouseEvent).shiftKey
    ) {
      event.preventDefault();
      const receive = !!control?.hasAttribute("data-stock-receive");
      if (select(row, true, receive))
        returnFocus =
          control ?? row.querySelector<HTMLElement>("[data-stock-select]");
    }
    const preset = target.closest<HTMLElement>("[data-stock-preset]");
    if (preset && !locked()) {
      input(currentForm()!, "direction")!.value = "increase";
      input(currentForm()!, "amount")!.value = preset.dataset.stockPreset!;
      updatePreview();
    }
    if (target.closest("[data-stock-close]")) closeInspector();
  });
  workspace.addEventListener("input", updatePreview);
  workspace.addEventListener("change", updatePreview);
  workspace.addEventListener("admin:phase", updatePreview);
  const filterForm = workspace.querySelector<HTMLFormElement>(
    "[data-filter-bar] form",
  );
  filterForm?.addEventListener("submit", (event) => {
    if (!canLeave()) event.preventDefault();
    else leaving = true;
  });
  filterForm?.addEventListener("change", (event) => {
    if ((event.target as Element).matches("select")) filterForm.requestSubmit();
  });
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLAnchorElement>(
      "a[href]",
    );
    if (
      event.defaultPrevented ||
      !link ||
      link.target === "_blank" ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      link.getAttribute("href")?.startsWith("#")
    )
      return;
    if (!canLeave()) event.preventDefault();
    else leaving = true;
  });
  window.addEventListener("beforeunload", (event) => {
    if (!leaving && (locked() || dirty())) event.preventDefault();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeInspector();
  });
  workspace.addEventListener(
    "toggle",
    (event) => {
      const editor = event.target;
      if (
        editor instanceof HTMLDetailsElement &&
        editor.hasAttribute("data-stock-editor") &&
        !editor.open &&
        locked()
      ) {
        editor.open = true;
        announce(
          "Resolve the current stock operation before closing its receiving controls.",
        );
      }
    },
    true,
  );
  dialog.addEventListener("close", () => {
    home.append(inspector);
    (
      returnFocus ??
      selectedRow().querySelector<HTMLElement>("[data-stock-select]")
    )?.focus({ preventScroll: true });
    returnFocus = null;
  });
  document.addEventListener("admin:stock-level", (event) => {
    const level = (event as CustomEvent<AdminInventoryLevel>).detail;
    for (const row of rows) {
      const record = recordFor(row);
      if (
        record.variant.key !== level.variantKey ||
        record.locationKey !== level.locationKey
      )
        continue;
      record.level = level;
      row.dataset.stockRecord = JSON.stringify(record);
      row.querySelector<HTMLElement>("[data-stock-on-hand]")!.textContent =
        String(level.onHand);
      row.querySelector<HTMLElement>("[data-stock-available]")!.textContent =
        String(level.sellable);
      setStockBadge(
        row.querySelector<HTMLElement>("[data-stock-state]")!,
        level,
      );
      const label = familyLinks
        .find((link) => link.dataset.stockFamily === record.productKey)
        ?.querySelector("[data-stock-family-balance]");
      if (label)
        label.textContent = inventoryFamilySummary(
          rows
            .map(recordFor)
            .filter((entry) => entry.productKey === record.productKey)
            .map((entry) => entry.level),
        );
      if (row === selectedRow())
        setStockBadge(
          inspector.querySelector<HTMLElement>("[data-inspector-stock-state]")!,
          level,
        );
      workspace.querySelector<HTMLElement>(
        "[data-stock-snapshot-note]",
      )!.hidden = false;
    }
    updatePreview();
  });
  updatePreview();
  if (window.location.hash === "#stock-inspector") openInspector();
}

for (const workspace of document.querySelectorAll<HTMLElement>(
  "[data-inventory-workspace]",
))
  setupInventoryWorkspace(workspace);

function dismissFieldHelp(event: Event) {
  for (const help of document.querySelectorAll<HTMLDetailsElement>(
    ".admin-field-help[open]",
  )) {
    if (event.target instanceof Node && !help.contains(event.target))
      help.open = false;
  }
}
document.addEventListener("pointerdown", dismissFieldHelp);
document.addEventListener("focusin", dismissFieldHelp);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const help = document.querySelector<HTMLDetailsElement>(
    ".admin-field-help[open]",
  );
  if (!help) return;
  event.preventDefault();
  for (const open of document.querySelectorAll<HTMLDetailsElement>(
    ".admin-field-help[open]",
  ))
    open.open = false;
  help.querySelector<HTMLElement>("summary")?.focus();
});

const logout = document.querySelector<HTMLButtonElement>("[data-admin-logout]");
logout?.addEventListener("click", async () => {
  if (logout.disabled) return;
  logout.disabled = true;
  const status = document.querySelector<HTMLElement>(
    "[data-admin-logout-status]",
  )!;
  status.textContent = "Signing out on the server…";
  try {
    const { response } = await request("/api/admin/logout", "POST", "{}");
    if (!response.ok) throw new Error("Sign-out was not confirmed.");
    window.location.assign("/inventory/login");
  } catch {
    logout.disabled = false;
    status.textContent =
      "Sign-out is unverified. Retry server sign-out; hiding this page does not revoke a session.";
    status.focus();
  }
});

for (const panel of document.querySelectorAll<HTMLElement>(
  "[data-admin-reconcile-panel]",
)) {
  const button = panel.querySelector<HTMLButtonElement>(
    "[data-admin-reconcile], [data-admin-reconcile-order]",
  );
  const status = panel.querySelector<HTMLElement>(
    "[data-admin-reconcile-status]",
  );
  if (!button || !status) continue;
  const reload = panel.querySelector<HTMLElement>(
    "[data-admin-reconcile-reload]",
  );
  reload?.addEventListener("click", () => window.location.reload());
  button.addEventListener("click", async () => {
    if (button.disabled) return;
    const endpoint = button.dataset.endpoint || "/api/admin/orders/reconcile";
    const orderId = button.dataset.adminReconcileOrder;
    button.disabled = true;
    panel.setAttribute("aria-busy", "true");
    status.textContent = orderId
      ? "Refreshing order status from Stripe…"
      : "Reconciling pending checkouts with Stripe…";
    try {
      const payload = orderId ? { orderId } : {};
      const { response, body } = await request(
        endpoint,
        "POST",
        JSON.stringify(payload),
        30000,
      );
      if (!response.ok || !body.summary) {
        status.textContent =
          body.error?.message ||
          "Reconciliation could not be completed. Retry or review order records.";
        return;
      }
      const { checked, settled, pending, quarantined, failed } = body.summary;
      if (body.order) {
        applyOrderUpdate(body.order);
        status.textContent = `Refreshed order (${orderStateLabel(body.order.state)}): ${checked} checked, ${settled} settled, ${pending} pending, ${quarantined} quarantined, ${failed} failed.`;
      } else if (checked === 0) {
        status.textContent =
          "Checked 0 pending checkouts. No pending holds need attention.";
      } else {
        status.textContent = `Checked ${checked}: ${settled} settled, ${pending} pending, ${quarantined} quarantined, ${failed} failed. Reload the list to see updated order states.`;
        if (reload) reload.hidden = false;
      }
    } catch {
      status.textContent =
        "Reconciliation is unverified. Retry or review current order records.";
    } finally {
      button.disabled = false;
      panel.removeAttribute("aria-busy");
      status.focus();
    }
  });
}
