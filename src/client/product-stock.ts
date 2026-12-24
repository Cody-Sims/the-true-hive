const stock = document.querySelector<HTMLDetailsElement>("#product-stock");

if (stock) {
  const openStock = () => {
    if (location.hash === "#product-stock") stock.open = true;
  };
  openStock();
  window.addEventListener("hashchange", openStock);
  document
    .querySelector('a[href="#product-stock"]')
    ?.addEventListener("click", () => {
      stock.open = true;
      document
        .querySelector<HTMLDetailsElement>(".product-secondary-actions")
        ?.removeAttribute("open");
      requestAnimationFrame(() =>
        stock
          .querySelector<HTMLElement>("summary")
          ?.focus({ preventScroll: true }),
      );
    });
}
