import { suggestSupplyKey, type RecipeSheet } from "../domain/recipe-import.ts";

export function initRecipeMapping(
  form: HTMLElement,
  supplies: readonly { key: string; name: string; archived?: boolean }[],
) {
  const lookup = new Map(supplies.map((supply) => [supply.key, supply]));
  const eligibleSupplies = supplies.filter((supply) => !supply.archived);
  const rows = new Map(
    Array.from(
      form.querySelectorAll<HTMLElement>("[data-recipe-supply]"),
      (row) => [
        row.dataset.recipeSupply!,
        {
          row,
          amount: row.querySelector<HTMLInputElement>('[name="quantity"]')!,
          unit: row.querySelector<HTMLSelectElement>('[name="unit"]')!,
        },
      ],
    ),
  );
  const filter = form.querySelector<HTMLElement>("[data-recipe-filter]")!;
  const search = form.querySelector<HTMLInputElement>("[data-recipe-search]")!;
  const onlyUsed = form.querySelector<HTMLInputElement>("[data-recipe-used]")!;
  const count = form.querySelector<HTMLElement>("[data-recipe-count]")!;
  const file = form.querySelector<HTMLInputElement>("[data-recipe-file]")!;
  const status = form.querySelector<HTMLElement>(
    "[data-recipe-import-status]",
  )!;
  const review = form.querySelector<HTMLElement>(
    "[data-recipe-import-review]",
  )!;
  const importedRows = form.querySelector<HTMLElement>(
    "[data-recipe-import-rows]",
  )!;
  const replace = form.querySelector<HTMLInputElement>(
    "[data-recipe-replace]",
  )!;
  const apply = form.querySelector<HTMLButtonElement>("[data-recipe-apply]")!;
  let generation = 0;
  let sheet: RecipeSheet | null = null;
  let selections: HTMLSelectElement[] = [];

  function filterRows() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    let used = 0;
    for (const [key, { row, amount }] of rows) {
      const assigned = Number(amount.value) > 0;
      if (assigned) used++;
      row.hidden =
        (onlyUsed.checked && !assigned) ||
        !(lookup.get(key)?.name.toLowerCase() ?? "").includes(query);
      if (!row.hidden) visible++;
    }
    count.textContent = !rows.size
      ? "No supplies available to map. Add them in Supplies first."
      : visible
        ? `${used} mapped · ${visible} shown`
        : onlyUsed.checked && !used
          ? "No supplies mapped yet. Show all supplies or import a PDF."
          : "No matching supplies.";
  }
  onlyUsed.checked = [...rows.values()].some(
    ({ amount }) => Number(amount.value) > 0,
  );
  filter.hidden = false;
  search.addEventListener("input", filterRows);
  onlyUsed.addEventListener("change", filterRows);
  form.addEventListener("change", (event) => {
    if (
      event.target instanceof HTMLInputElement &&
      event.target.name === "quantity"
    )
      filterRows();
  });
  form.addEventListener(
    "invalid",
    (event) => {
      if (!(event.target instanceof HTMLElement)) return;
      for (
        let node = event.target.parentElement;
        node && node !== form;
        node = node.parentElement
      ) {
        if (node instanceof HTMLDetailsElement) node.open = true;
        if (node.matches("[data-recipe-supply][hidden]")) {
          onlyUsed.checked = false;
          search.value = "";
          filterRows();
        }
      }
    },
    true,
  );
  filterRows();

  file.addEventListener("change", async () => {
    const id = ++generation;
    const pdf = file.files?.[0];
    file.value = "";
    review.hidden = true;
    replace.checked = false;
    sheet = null;
    selections = [];
    importedRows.replaceChildren();
    if (!pdf) return;
    status.textContent = "Reading recipe PDF on this device…";
    try {
      const { readRecipePdf } = await import("./recipe-pdf.ts");
      const result = await readRecipePdf(pdf);
      if (generation !== id) return;
      sheet = result;
      const heading = document.createElement("h3");
      heading.textContent = result.title;
      importedRows.append(heading);
      selections = result.lines.map((line) => {
        const label = document.createElement("label");
        label.className = "f";
        const text = document.createElement("span");
        text.textContent = `${line.name} · ${line.grams} g`;
        const select = document.createElement("select");
        if (form.dataset.recipeOwner)
          select.setAttribute("form", form.dataset.recipeOwner);
        select.append(new Option("Choose a supply", ""));
        for (const supply of eligibleSupplies)
          select.append(new Option(supply.name, supply.key));
        select.value = suggestSupplyKey(line.name, eligibleSupplies);
        label.append(text, select);
        importedRows.append(label);
        return select;
      });
      review.hidden = false;
      status.textContent =
        "Review all names, weights and supply matches before applying.";
    } catch (error) {
      if (generation !== id) return;
      status.textContent =
        error instanceof Error &&
        /^(Choose|Could not verify|Reading the PDF|The recipe page)/.test(
          error.message,
        )
          ? error.message
          : "This PDF could not be read. Use a text-based recipe sheet or enter weights manually.";
    }
  });

  apply.addEventListener("click", () => {
    if (!sheet) return;
    const keys = selections.map(({ value }) => value);
    if (keys.some((key) => !rows.has(key))) {
      status.textContent = "Choose a supply for every recipe line.";
      selections[keys.findIndex((key) => !rows.has(key))]?.focus();
      return;
    }
    if (new Set(keys).size !== keys.length) {
      status.textContent = "Each recipe line needs a different supply.";
      status.focus();
      return;
    }
    if (
      !replace.checked &&
      keys.some((key) => Number(rows.get(key)!.amount.value) > 0)
    ) {
      status.textContent =
        "Some selected supplies already have amounts. Confirm replacement or change the matches.";
      replace.focus();
      return;
    }
    keys.forEach((key, index) => {
      const { amount, unit } = rows.get(key)!;
      amount.value = String(sheet!.lines[index]!.grams);
      unit.value = "g";
    });
    search.value = "";
    onlyUsed.checked = true;
    filterRows();
    form.dispatchEvent(new Event("input", { bubbles: true }));
    status.textContent =
      "Applied to the recipe fields. Other amounts are unchanged. Review the quantities and loaf yield, then save the private recipe.";
    review.hidden = true;
    sheet = null;
    selections = [];
    importedRows.replaceChildren();
    status.focus();
  });
}
