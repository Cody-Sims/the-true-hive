/**
 * Centralized Storefront Theme Registry & A/B Experiment Bucketing Helpers.
 *
 * To change the default site-wide palette, update `DEFAULT_SITE_THEME` below
 * (or set `SITE_THEME_VARIANT=<theme-id>` in the server environment).
 * To run a theme A/B test, pass a visitor seed + candidate theme IDs to
 * `assignThemeBucket()` in SSR middleware/layout — zero client flicker.
 */

export type SiteThemeId =
  | "golden-apothecary"
  | "evergreen-honey"
  | "gallery-alabaster"
  | "blueridge-slate"
  | "kiln-terracotta"
  | "midnight-fig";

export interface SiteThemePalette {
  readonly paper: string;
  readonly forest: string;
  readonly tomato: string;
  readonly ochre: string;
  readonly line: string;
  readonly muted: string;
  readonly surface: string;
  readonly white: string;
  readonly goldenBanner: string;
  readonly goldenBannerInk: string;
  readonly goldenGlow: string;
  readonly goldenShadow: string;
  readonly inverseSurface: string;
  readonly inverseInk: string;
  readonly highlightInk: string;
  readonly formError: string;
  readonly serviceAlert: string;
  readonly serviceAlertInk: string;
  readonly serviceAction: string;
  readonly serviceActionInk: string;
  readonly serviceBorderStrong: string;
  readonly stockBadgeSurface: string;
  readonly stockBadgeInk: string;
  readonly stockBadgeLine: string;
  readonly eyebrowInk: string;
  readonly hiveInputBorder: string;
  readonly fontDisplay: string;
}

export interface SiteThemeDefinition {
  readonly id: SiteThemeId;
  readonly name: string;
  readonly summary: string;
  readonly light: SiteThemePalette;
  readonly dark: SiteThemePalette;
}

/** Single constant controlling the active default storefront theme. */
export const DEFAULT_SITE_THEME: SiteThemeId = "golden-apothecary";

const DISPLAY_LIGHT = 'Georgia, "Iowan Old Style", "Palatino Linotype", serif';
const DISPLAY_DARK = 'Didot, "Bodoni MT", Georgia, serif';

export const SITE_THEMES: Readonly<Record<SiteThemeId, SiteThemeDefinition>> = {
  "golden-apothecary": {
    id: "golden-apothecary",
    name: "Golden Apothecary (Baseline)",
    summary: "Warm ivory cream, burnt amber accents, and deep espresso ink.",
    light: {
      paper: "#fffbf4",
      forest: "#1f1711",
      tomato: "#af5705",
      ochre: "#fae3b2",
      line: "#d9d0c2",
      muted: "#5b4c3f",
      surface: "#f8eed9",
      white: "#ffffff",
      goldenBanner: "#231811",
      goldenBannerInk: "#fff6e5",
      goldenGlow: "#fae3b280",
      goldenShadow: "0 14px 36px rgb(140 82 16 / 10%)",
      inverseSurface: "#231811",
      inverseInk: "#fff6e5",
      highlightInk: "#fae3b2",
      formError: "#a63226",
      serviceAlert: "#b7391d",
      serviceAlertInk: "#ffffff",
      serviceAction: "#24573b",
      serviceActionInk: "#ffffff",
      serviceBorderStrong: "rgba(31, 23, 17, 0.34)",
      stockBadgeSurface: "#dbeddf",
      stockBadgeInk: "#165e3d",
      stockBadgeLine: "rgba(24, 102, 66, 0.32)",
      eyebrowInk: "#994a04",
      hiveInputBorder: "#8a7968",
      fontDisplay: DISPLAY_LIGHT,
    },
    dark: {
      paper: "#111210",
      forest: "#f5efe4",
      tomato: "#e8ae42",
      ochre: "#785017",
      line: "#45473f",
      muted: "#bcb4a6",
      surface: "#242721",
      white: "#1b1d19",
      goldenBanner: "#e8ae42",
      goldenBannerInk: "#14120c",
      goldenGlow: "#e8ae4226",
      goldenShadow: "0 20px 48px rgb(0 0 0 / 40%)",
      inverseSurface: "#1b1d19",
      inverseInk: "#f5efe4",
      highlightInk: "#e8ae42",
      formError: "#f0a08c",
      serviceAlert: "#ef7754",
      serviceAlertInk: "#14120c",
      serviceAction: "#f5efe4",
      serviceActionInk: "#111210",
      serviceBorderStrong: "rgba(232, 174, 66, 0.65)",
      stockBadgeSurface: "#213d2a",
      stockBadgeInk: "#9bf0c1",
      stockBadgeLine: "rgba(105, 224, 158, 0.35)",
      eyebrowInk: "#e8ae42",
      hiveInputBorder: "#9b9281",
      fontDisplay: DISPLAY_DARK,
    },
  },

  "evergreen-honey": {
    id: "evergreen-honey",
    name: "Appalachian Evergreen & Raw Honey",
    summary:
      "Crisp porcelain linen, cool eucalyptus mist, deep pine green CTAs, and luminous wildflower honey accents.",
    light: {
      paper: "#fbfbf8",
      forest: "#142b23",
      tomato: "#17382d",
      ochre: "#fbf0d1",
      line: "#d4ddd5",
      muted: "#4b6058",
      surface: "#eef2eb",
      white: "#ffffff",
      goldenBanner: "#132821",
      goldenBannerInk: "#f2f7f3",
      goldenGlow: "#f5dca070",
      goldenShadow: "0 14px 36px rgb(20 43 35 / 8%)",
      inverseSurface: "#132821",
      inverseInk: "#f2f7f3",
      highlightInk: "#fbf0d1",
      formError: "#a63226",
      serviceAlert: "#b34124",
      serviceAlertInk: "#ffffff",
      serviceAction: "#17382d",
      serviceActionInk: "#ffffff",
      serviceBorderStrong: "rgba(20, 43, 35, 0.34)",
      stockBadgeSurface: "#dff0e6",
      stockBadgeInk: "#145338",
      stockBadgeLine: "rgba(20, 83, 56, 0.32)",
      eyebrowInk: "#9e5c06",
      hiveInputBorder: "#6f847b",
      fontDisplay: DISPLAY_LIGHT,
    },
    dark: {
      paper: "#0c1411",
      forest: "#f1f5f0",
      tomato: "#eab44a",
      ochre: "#3a3118",
      line: "#273c34",
      muted: "#a7b8b0",
      surface: "#14221d",
      white: "#111c18",
      goldenBanner: "#152922",
      goldenBannerInk: "#f1f5f0",
      goldenGlow: "#eab44a22",
      goldenShadow: "0 20px 48px rgb(0 0 0 / 45%)",
      inverseSurface: "#111c18",
      inverseInk: "#f1f5f0",
      highlightInk: "#eab44a",
      formError: "#f2a492",
      serviceAlert: "#ef7a56",
      serviceAlertInk: "#111915",
      serviceAction: "#f1f5f0",
      serviceActionInk: "#0c1411",
      serviceBorderStrong: "rgba(234, 180, 74, 0.58)",
      stockBadgeSurface: "#183629",
      stockBadgeInk: "#92ecc0",
      stockBadgeLine: "rgba(146, 236, 192, 0.32)",
      eyebrowInk: "#eab44a",
      hiveInputBorder: "#6e8b80",
      fontDisplay: DISPLAY_DARK,
    },
  },

  "gallery-alabaster": {
    id: "gallery-alabaster",
    name: "Gallery Alabaster & Burnished Gold",
    summary:
      "Pure gallery white, warm limestone neutral, obsidian primary actions, and burnished honey gold focal pops.",
    light: {
      paper: "#fcfcfa",
      forest: "#171614",
      tomato: "#181715",
      ochre: "#f9ebd0",
      line: "#dfdcd5",
      muted: "#5b5751",
      surface: "#f2f0eb",
      white: "#ffffff",
      goldenBanner: "#161513",
      goldenBannerInk: "#f7f5f0",
      goldenGlow: "#f3ddb466",
      goldenShadow: "0 14px 36px rgb(23 22 20 / 7%)",
      inverseSurface: "#161513",
      inverseInk: "#f7f5f0",
      highlightInk: "#f9ebd0",
      formError: "#a63226",
      serviceAlert: "#b43c22",
      serviceAlertInk: "#ffffff",
      serviceAction: "#1f533c",
      serviceActionInk: "#ffffff",
      serviceBorderStrong: "rgba(23, 22, 20, 0.34)",
      stockBadgeSurface: "#e1f0e8",
      stockBadgeInk: "#185139",
      stockBadgeLine: "rgba(24, 81, 57, 0.3)",
      eyebrowInk: "#9b5a07",
      hiveInputBorder: "#858078",
      fontDisplay: DISPLAY_LIGHT,
    },
    dark: {
      paper: "#0e0e0d",
      forest: "#f6f5f0",
      tomato: "#ecb750",
      ochre: "#382e19",
      line: "#2e2e2a",
      muted: "#aba8a0",
      surface: "#191917",
      white: "#141412",
      goldenBanner: "#191917",
      goldenBannerInk: "#f6f5f0",
      goldenGlow: "#ecb7501f",
      goldenShadow: "0 20px 48px rgb(0 0 0 / 48%)",
      inverseSurface: "#141412",
      inverseInk: "#f6f5f0",
      highlightInk: "#ecb750",
      formError: "#f2a492",
      serviceAlert: "#ef7a56",
      serviceAlertInk: "#121210",
      serviceAction: "#f6f5f0",
      serviceActionInk: "#0e0e0d",
      serviceBorderStrong: "rgba(236, 183, 80, 0.56)",
      stockBadgeSurface: "#193226",
      stockBadgeInk: "#90e5b8",
      stockBadgeLine: "rgba(144, 229, 184, 0.32)",
      eyebrowInk: "#ecb750",
      hiveInputBorder: "#848179",
      fontDisplay: DISPLAY_DARK,
    },
  },

  "blueridge-slate": {
    id: "blueridge-slate",
    name: "Blue Ridge Slate & Beeswax Gold",
    summary:
      "Spa-clean alabaster paired with cool Smoky Mountain slate-navy and complementary warm beeswax gold.",
    light: {
      paper: "#f9fafb",
      forest: "#172738",
      tomato: "#1b344d",
      ochre: "#fdf1d2",
      line: "#d3dde6",
      muted: "#4f6173",
      surface: "#ebf0f5",
      white: "#ffffff",
      goldenBanner: "#142434",
      goldenBannerInk: "#eef4fa",
      goldenGlow: "#f6dda168",
      goldenShadow: "0 14px 36px rgb(23 39 56 / 8%)",
      inverseSurface: "#142434",
      inverseInk: "#eef4fa",
      highlightInk: "#fdf1d2",
      formError: "#a63226",
      serviceAlert: "#b53f22",
      serviceAlertInk: "#ffffff",
      serviceAction: "#1c5b4d",
      serviceActionInk: "#ffffff",
      serviceBorderStrong: "rgba(23, 39, 56, 0.34)",
      stockBadgeSurface: "#ddf2ec",
      stockBadgeInk: "#145446",
      stockBadgeLine: "rgba(20, 84, 70, 0.3)",
      eyebrowInk: "#9f5d07",
      hiveInputBorder: "#6f8396",
      fontDisplay: DISPLAY_LIGHT,
    },
    dark: {
      paper: "#0b1118",
      forest: "#f1f5fa",
      tomato: "#f0b94b",
      ochre: "#3b3019",
      line: "#253648",
      muted: "#a3b3c4",
      surface: "#141f2b",
      white: "#101923",
      goldenBanner: "#132232",
      goldenBannerInk: "#f1f5fa",
      goldenGlow: "#f0b94b24",
      goldenShadow: "0 20px 48px rgb(0 0 0 / 48%)",
      inverseSurface: "#101923",
      inverseInk: "#f1f5fa",
      highlightInk: "#f0b94b",
      formError: "#f3a594",
      serviceAlert: "#f07c58",
      serviceAlertInk: "#0f1720",
      serviceAction: "#f1f5fa",
      serviceActionInk: "#0b1118",
      serviceBorderStrong: "rgba(240, 185, 75, 0.58)",
      stockBadgeSurface: "#163631",
      stockBadgeInk: "#83e6cc",
      stockBadgeLine: "rgba(131, 230, 204, 0.32)",
      eyebrowInk: "#f0b94b",
      hiveInputBorder: "#6e869e",
      fontDisplay: DISPLAY_DARK,
    },
  },

  "kiln-terracotta": {
    id: "kiln-terracotta",
    name: "Kiln Terracotta & Herb Sage",
    summary:
      "Clean unbleached linen, calm olive-charcoal ink, vibrant kiln terracotta CTAs, and cool herb-sage accents.",
    light: {
      paper: "#fcf9f5",
      forest: "#20251e",
      tomato: "#b34624",
      ochre: "#fae4d8",
      line: "#dcd8cd",
      muted: "#5a6055",
      surface: "#f1eee7",
      white: "#ffffff",
      goldenBanner: "#222820",
      goldenBannerInk: "#f7f4ec",
      goldenGlow: "#f6d5c066",
      goldenShadow: "0 14px 36px rgb(32 37 30 / 8%)",
      inverseSurface: "#222820",
      inverseInk: "#f7f4ec",
      highlightInk: "#fae4d8",
      formError: "#a63226",
      serviceAlert: "#b34624",
      serviceAlertInk: "#ffffff",
      serviceAction: "#2e5b44",
      serviceActionInk: "#ffffff",
      serviceBorderStrong: "rgba(32, 37, 30, 0.34)",
      stockBadgeSurface: "#e1efe7",
      stockBadgeInk: "#214e38",
      stockBadgeLine: "rgba(33, 78, 56, 0.3)",
      eyebrowInk: "#a03b1c",
      hiveInputBorder: "#7f8578",
      fontDisplay: DISPLAY_LIGHT,
    },
    dark: {
      paper: "#111310",
      forest: "#f5f2eb",
      tomato: "#eb8059",
      ochre: "#45271d",
      line: "#33382f",
      muted: "#afb4a9",
      surface: "#1c201a",
      white: "#161915",
      goldenBanner: "#1c211b",
      goldenBannerInk: "#f5f2eb",
      goldenGlow: "#eb805924",
      goldenShadow: "0 20px 48px rgb(0 0 0 / 45%)",
      inverseSurface: "#161915",
      inverseInk: "#f5f2eb",
      highlightInk: "#eb8059",
      formError: "#f3a594",
      serviceAlert: "#eb8059",
      serviceAlertInk: "#17120f",
      serviceAction: "#f5f2eb",
      serviceActionInk: "#111310",
      serviceBorderStrong: "rgba(235, 128, 89, 0.58)",
      stockBadgeSurface: "#1d3528",
      stockBadgeInk: "#8ed4ac",
      stockBadgeLine: "rgba(142, 212, 172, 0.32)",
      eyebrowInk: "#eb8059",
      hiveInputBorder: "#838b7d",
      fontDisplay: DISPLAY_DARK,
    },
  },

  "midnight-fig": {
    id: "midnight-fig",
    name: "Midnight Fig & Comb Gold",
    summary:
      "Porcelain silk with deep midnight fig-charcoal ink so raw comb gold glows like a boutique perfumer.",
    light: {
      paper: "#fdfbfa",
      forest: "#241826",
      tomato: "#2e1d31",
      ochre: "#fbf0d3",
      line: "#dfd6e0",
      muted: "#615264",
      surface: "#f2edf2",
      white: "#ffffff",
      goldenBanner: "#211524",
      goldenBannerInk: "#f9f3fa",
      goldenGlow: "#f5dba46b",
      goldenShadow: "0 14px 36px rgb(36 24 38 / 8%)",
      inverseSurface: "#211524",
      inverseInk: "#f9f3fa",
      highlightInk: "#fbf0d3",
      formError: "#a63226",
      serviceAlert: "#b43c24",
      serviceAlertInk: "#ffffff",
      serviceAction: "#1e6049",
      serviceActionInk: "#ffffff",
      serviceBorderStrong: "rgba(36, 24, 38, 0.34)",
      stockBadgeSurface: "#def1e9",
      stockBadgeInk: "#15513c",
      stockBadgeLine: "rgba(21, 81, 60, 0.3)",
      eyebrowInk: "#9d5b07",
      hiveInputBorder: "#897a8c",
      fontDisplay: DISPLAY_LIGHT,
    },
    dark: {
      paper: "#110d13",
      forest: "#f7f3f7",
      tomato: "#f0ba49",
      ochre: "#3c2f16",
      line: "#372b3e",
      muted: "#b8abc0",
      surface: "#1d1621",
      white: "#17111a",
      goldenBanner: "#1f1624",
      goldenBannerInk: "#f7f3f7",
      goldenGlow: "#f0ba4924",
      goldenShadow: "0 20px 48px rgb(0 0 0 / 48%)",
      inverseSurface: "#17111a",
      inverseInk: "#f7f3f7",
      highlightInk: "#f0ba49",
      formError: "#f3a594",
      serviceAlert: "#ef7b57",
      serviceAlertInk: "#171019",
      serviceAction: "#f7f3f7",
      serviceActionInk: "#110d13",
      serviceBorderStrong: "rgba(240, 186, 73, 0.58)",
      stockBadgeSurface: "#18362c",
      stockBadgeInk: "#8de6c0",
      stockBadgeLine: "rgba(141, 230, 192, 0.32)",
      eyebrowInk: "#f0ba49",
      hiveInputBorder: "#8b7b94",
      fontDisplay: DISPLAY_DARK,
    },
  },
};

export const SITE_THEME_IDS = Object.keys(SITE_THEMES) as SiteThemeId[];

export function isSiteThemeId(value: unknown): value is SiteThemeId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(SITE_THEMES, value)
  );
}

/** Resolve a theme variant safely against the closed allowlist. */
export function resolveSiteThemeId(input?: string | null): SiteThemeId {
  const normalized = input?.trim().toLowerCase() ?? "";
  return isSiteThemeId(normalized) ? normalized : DEFAULT_SITE_THEME;
}

/**
 * Deterministic 32-bit FNV-1a bucketing for zero-flicker SSR theme A/B tests.
 * Same visitorSeed + variants always returns the exact same theme bucket.
 */
export function assignThemeBucket(
  visitorSeed: string,
  variants: readonly SiteThemeId[],
  weights?: readonly number[],
): SiteThemeId {
  const valid = variants.filter(isSiteThemeId);
  if (valid.length === 0) return DEFAULT_SITE_THEME;
  if (valid.length === 1) return valid[0]!;

  let hash = 0x811c9dc5;
  for (let i = 0; i < visitorSeed.length; i++) {
    hash ^= visitorSeed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const bucket = (hash >>> 0) / 0x100000000;

  if (weights && weights.length === valid.length) {
    const positive = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 0));
    const sum = positive.reduce((a, b) => a + b, 0);
    if (sum > 0) {
      let cumulative = 0;
      for (let i = 0; i < valid.length; i++) {
        cumulative += positive[i]! / sum;
        if (bucket < cumulative) return valid[i]!;
      }
      return valid[valid.length - 1]!;
    }
  }

  return valid[Math.min(valid.length - 1, Math.floor(bucket * valid.length))]!;
}

function serializePaletteVars(palette: SiteThemePalette): string {
  return [
    `--paper:${palette.paper}`,
    `--forest:${palette.forest}`,
    `--tomato:${palette.tomato}`,
    `--ochre:${palette.ochre}`,
    `--line:${palette.line}`,
    `--muted:${palette.muted}`,
    `--surface:${palette.surface}`,
    `--white:${palette.white}`,
    `--golden-banner:${palette.goldenBanner}`,
    `--golden-banner-ink:${palette.goldenBannerInk}`,
    `--golden-glow:${palette.goldenGlow}`,
    `--golden-shadow:${palette.goldenShadow}`,
    `--inverse-surface:${palette.inverseSurface}`,
    `--inverse-ink:${palette.inverseInk}`,
    `--highlight-ink:${palette.highlightInk}`,
    `--form-error:${palette.formError}`,
    `--service-alert:${palette.serviceAlert}`,
    `--service-alert-ink:${palette.serviceAlertInk}`,
    `--service-action:${palette.serviceAction}`,
    `--service-action-ink:${palette.serviceActionInk}`,
    `--service-border-strong:${palette.serviceBorderStrong}`,
    `--stock-badge-surface:${palette.stockBadgeSurface}`,
    `--stock-badge-ink:${palette.stockBadgeInk}`,
    `--stock-badge-line:${palette.stockBadgeLine}`,
    `--eyebrow-ink:${palette.eyebrowInk}`,
    `--hive-input-border:${palette.hiveInputBorder}`,
    `--font-display:${palette.fontDisplay}`,
  ].join(";");
}

/**
 * Generates minimal scoped CSS custom property overrides for an active theme
 * variant. Returns empty string for the built-in golden-apothecary baseline.
 */
export function renderSiteThemeCss(themeId: SiteThemeId): string {
  if (themeId === "golden-apothecary") return "";
  const theme = SITE_THEMES[themeId];
  const sel = `:root[data-site-design="golden-apothecary"][data-theme-variant="${theme.id}"]`;
  const lightVars = serializePaletteVars(theme.light);
  const darkVars = serializePaletteVars(theme.dark);
  return `${sel}{color-scheme:light;${lightVars}}${sel}[data-color-mode="dark"]{color-scheme:dark;${darkVars}}@media (prefers-color-scheme:dark){${sel}[data-color-mode="system"]{color-scheme:dark;${darkVars}}}`;
}
