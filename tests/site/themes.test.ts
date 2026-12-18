import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SITE_THEME,
  SITE_THEMES,
  SITE_THEME_IDS,
  assignThemeBucket,
  renderSiteThemeCss,
  resolveSiteThemeId,
} from "../../src/domain/themes.ts";

test("resolveSiteThemeId validates against closed allowlist and falls back safely", () => {
  assert.equal(resolveSiteThemeId(undefined), DEFAULT_SITE_THEME);
  assert.equal(resolveSiteThemeId(""), DEFAULT_SITE_THEME);
  assert.equal(resolveSiteThemeId("EVERGREEN-HONEY"), "evergreen-honey");
  assert.equal(
    resolveSiteThemeId("evergreen-honey; } body { background:red"),
    DEFAULT_SITE_THEME,
  );
  assert.equal(resolveSiteThemeId("__proto__"), DEFAULT_SITE_THEME);
});

test("assignThemeBucket deterministically splits visitors across variants for A/B testing", () => {
  const variants = ["golden-apothecary", "evergreen-honey"] as const;
  const first = assignThemeBucket("visitor-abc-123", variants);
  assert.equal(assignThemeBucket("visitor-abc-123", variants), first);

  const counts = new Map<string, number>();
  for (let i = 0; i < 400; i++) {
    const pick = assignThemeBucket(`visitor-${i}`, variants);
    counts.set(pick, (counts.get(pick) ?? 0) + 1);
  }
  assert.ok((counts.get("golden-apothecary") ?? 0) > 150);
  assert.ok((counts.get("evergreen-honey") ?? 0) > 150);

  // Weighted split honors 90/10 allocation cleanly
  let heavyCount = 0;
  for (let i = 0; i < 400; i++) {
    if (assignThemeBucket(`weighted-${i}`, variants, [90, 10]) === variants[0])
      heavyCount++;
  }
  assert.ok(heavyCount > 320);
});

test("renderSiteThemeCss emits empty override for baseline and scoped light/dark/system CSS for variants", () => {
  assert.equal(renderSiteThemeCss("golden-apothecary"), "");
  for (const id of SITE_THEME_IDS) {
    if (id === "golden-apothecary") continue;
    const css = renderSiteThemeCss(id);
    assert.match(css, new RegExp(`data-theme-variant="${id}"`));
    assert.match(css, /\[data-color-mode="dark"\]/);
    assert.match(css, /prefers-color-scheme:dark/);
    assert.match(css, new RegExp(SITE_THEMES[id].light.paper));
    assert.match(css, new RegExp(SITE_THEMES[id].dark.paper));
  }
});
