#!/usr/bin/env node
// Report-only Inventory design drift check (rules R1-R16, see docs/26-inventory-design-contract.md).
// Default: print a report and exit 0. `--strict`: exit 1 when an identity
// (rule|file|selector|value) is not in the baseline. `--write-baseline` rewrites the baseline.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDir, "..");
const defaultBaseline = path.join(scriptDir, "inventory-drift-baseline.json");

export const RULES = {
  R1: "raw-hex",
  R1b: "hex-on-token-definition (allowed, tracked)",
  R2: "var-fallback-hex",
  R3: "literal-radius",
  R4: "literal-font-size",
  R5: "small-target",
  R6: "focus-outline-variants",
  R7: "breakpoint-variants",
  R8: "important",
  R9: "serif-in-inventory",
  R10: "badge-systems",
  R11: "notice-systems",
  R12: "style-blocks",
  R13: "undefined-class",
  R14: "dead-component",
  R15: "spacing-variants",
  R16: "transition-ms",
};
const TRACKED_ONLY = new Set(["R1b"]);

const CSS_SCOPE =
  /^(admin|hive-type|inventory-[\w-]+|maker|pickup|locations|growth-analytics|feedback|cards-print)\.css$/;

// Undefined-class detection is limited to status-like vocabulary to avoid JS-hook false positives.
const UNDEFINED_CLASS_PATTERN = /(badge|pill|notice|chip|tag|status)(-|$)/;

function walk(dir, ext, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, ext, out);
    else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

export function collectScope(root) {
  const src = path.join(root, "src");
  const stylesDir = path.join(src, "styles");
  const css = existsSync(stylesDir)
    ? readdirSync(stylesDir).filter((n) => CSS_SCOPE.test(n))
    : [];
  const rel = (f) => path.relative(root, f).split(path.sep).join("/");
  const components = walk(path.join(src, "components/admin"), ".astro").filter(
    (f) => path.basename(f) !== "TeamBoard.astro",
  );
  const pages = walk(path.join(src, "pages/inventory"), ".astro");
  return {
    css: css.map((n) => `src/styles/${n}`).sort(),
    components: components.map(rel).sort(),
    pages: pages.map(rel).sort(),
  };
}

const blank = (m) => m.replace(/[^\n]/g, " ");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, blank);
const norm = (s) => s.replace(/\s+/g, " ").trim();

function styleRegions(file, text) {
  if (file.endsWith(".css"))
    return [{ body: stripComments(text), attrs: "", index: 0 }];
  const regions = [];
  const re = /<style([^>]*)>([\s\S]*?)<\/style>/g;
  let m;
  while ((m = re.exec(text))) {
    regions.push({
      body: stripComments(m[2]),
      attrs: norm(m[1]),
      index: regions.length,
    });
  }
  return regions;
}

// Flat parse: every declaration with its nearest style-rule selector, plus at-rule preludes.
function parseCss(body) {
  const decls = [];
  const atRules = [];
  const rules = new Map();
  const stack = [];
  let buf = "";
  let paren = 0;
  const flush = () => {
    const text = buf.trim();
    buf = "";
    const i = text.indexOf(":");
    if (!text || i < 1) return;
    const selector = [...stack].reverse().find((p) => !p.startsWith("@")) ?? "";
    const prop = text.slice(0, i).trim().toLowerCase();
    const value = norm(text.slice(i + 1));
    if (!/^[-\w]+$/.test(prop)) return;
    decls.push({ selector, prop, value });
    if (!rules.has(selector)) rules.set(selector, []);
    rules.get(selector).push({ prop, value });
  };
  for (const ch of body) {
    if (ch === "(") paren++;
    else if (ch === ")") paren = Math.max(0, paren - 1);
    if (paren === 0 && ch === "{") {
      const prelude = norm(buf);
      stack.push(prelude);
      if (prelude.startsWith("@")) atRules.push(prelude);
      buf = "";
    } else if (paren === 0 && ch === "}") {
      flush();
      stack.pop();
    } else if (paren === 0 && ch === ";") flush();
    else buf += ch;
  }
  flush();
  return { decls, atRules, rules };
}

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;
const toPx = (n, unit) => (unit === "px" ? n : n * 16);

function markupOf(text) {
  return text
    .replace(/^---[\s\S]*?\n---/, blank)
    .replace(/<style[\s\S]*?<\/style>/g, blank)
    .replace(/<script[\s\S]*?<\/script>/g, blank);
}

function classTokens(markup) {
  const found = new Set();
  const add = (s) => {
    for (const t of s.split(/\s+/))
      if (/^[A-Za-z_][\w-]*$/.test(t)) found.add(t);
  };
  for (const m of markup.matchAll(/\bclass\s*=\s*"([^"{}]*)"/g)) add(m[1]);
  for (const m of markup.matchAll(/\bclass\s*=\s*'([^'{}]*)'/g)) add(m[1]);
  for (const m of markup.matchAll(/class:list\s*=\s*\{([^}]*)\}/g)) {
    for (const q of m[1].matchAll(/["'`]([^"'`$]*)["'`]/g)) add(q[1]);
  }
  return found;
}

export function analyze(root) {
  const scope = collectScope(root);
  const ids = new Map();
  const add = (rule, file, selector, value) => {
    const key = [rule, file, norm(selector || "-"), norm(String(value))].join(
      "|",
    );
    ids.set(key, (ids.get(key) ?? 0) + 1);
  };
  const defined = new Set();
  const used = [];

  for (const file of [...scope.css, ...scope.components, ...scope.pages]) {
    const text = readFileSync(path.join(root, file), "utf8");
    const isCss = file.endsWith(".css");
    const regions = styleRegions(file, text);

    if (!isCss) {
      for (const r of regions) {
        add(
          "R12",
          file,
          `style#${r.index + 1}`,
          r.attrs.includes("is:global") ? "is:global" : "scoped",
        );
      }
      for (const c of classTokens(markupOf(text))) {
        used.push({ file, cls: c });
        if (/(^|-)(badge|pill)$/.test(c) || c === "inventory-state")
          add("R10", file, c, c);
      }
    }

    for (const region of regions) {
      const { decls, atRules, rules } = parseCss(region.body);
      for (const at of atRules) {
        if (!/^@media/i.test(at)) continue;
        for (const m of at.matchAll(/max-width\s*:\s*([^)\s]+)/gi))
          add("R7", file, "@media", m[1]);
      }
      for (const [selector, list] of rules) {
        for (const m of selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g))
          defined.add(m[1]);
        const border = list.some((d) => d.prop.startsWith("border-left"));
        const bg = list.some(
          (d) => d.prop === "background" || d.prop === "background-color",
        );
        if (
          border &&
          bg &&
          /\.[\w-]*(notice|status|feedback|toast|error|banner|alert)/i.test(
            selector,
          )
        ) {
          add("R11", file, selector, "border-left+background");
        }
      }
      for (const { selector, prop, value } of decls) {
        const stripped = value.replace(
          /var\(\s*--[\w-]+\s*,\s*([^()]*(?:\([^()]*\))?[^()]*)\)/g,
          (_, fb) => {
            for (const h of fb.match(HEX) ?? [])
              add("R2", file, selector, h.toLowerCase());
            return "var()";
          },
        );
        const hexes = stripped.match(HEX) ?? [];
        for (const h of new Set(hexes.map((x) => x.toLowerCase()))) {
          if (prop.startsWith("--")) add("R1b", file, selector, `${prop}:${h}`);
          else add("R1", file, selector, h);
        }
        if (/!important/i.test(value) && !file.endsWith("cards-print.css"))
          add("R8", file, selector, prop);
        if (prop === "border-radius" && !value.includes("var("))
          add("R3", file, selector, value);
        if (prop === "font-size" && !value.includes("var("))
          add("R4", file, selector, value);
        if (
          (prop === "min-height" || prop === "min-width") &&
          !value.includes("var(")
        ) {
          const m = value.match(/^(\d*\.?\d+)(px|rem|em)\b/);
          if (m) {
            const px = toPx(parseFloat(m[1]), m[2]);
            if (px >= 16 && px < 44) add("R5", file, selector, value);
          }
        }
        if (prop === "outline" && !/transparent/i.test(value))
          add("R6", file, selector, value);
        if (
          (prop === "font-family" || prop === "font") &&
          /georgia/i.test(value)
        )
          add("R9", file, selector, "georgia");
        if (/^(padding|margin|gap|row-gap|column-gap)(-|$)/.test(prop)) {
          const nums =
            value
              .replace(/var\([^)]*\)/g, "")
              .match(/-?\d*\.?\d+(?:rem|px|em)\b/g) ?? [];
          for (const n of new Set(nums))
            if (parseFloat(n) !== 0) add("R15", file, selector, n);
        }
        if (prop === "transition" || prop === "transition-duration") {
          for (const m of value.matchAll(/(\d*\.?\d+)(ms|s)\b/g)) {
            const ms =
              m[2] === "s" ? parseFloat(m[1]) * 1000 : parseFloat(m[1]);
            if (ms !== 140 && ms !== 0)
              add("R16", file, selector, `${Math.round(ms)}ms`);
          }
        }
      }
    }
  }

  const seen = new Set();
  for (const { file, cls } of used) {
    if (defined.has(cls) || seen.has(`${file}|${cls}`)) continue;
    seen.add(`${file}|${cls}`);
    if (!UNDEFINED_CLASS_PATTERN.test(cls)) continue;
    add("R13", file, cls, cls);
  }

  const srcFiles = [".astro", ".ts", ".mjs"].flatMap((e) =>
    walk(path.join(root, "src"), e),
  );
  const relOf = (f) => path.relative(root, f).split(path.sep).join("/");
  const sources = srcFiles.map((f) => readFileSync(f, "utf8"));
  for (const comp of scope.components) {
    const name = path.basename(comp);
    const importer = srcFiles.some(
      (f, i) => relOf(f) !== comp && sources[i].includes(`/${name}`),
    );
    if (!importer) add("R14", comp, name, "no-importer");
  }

  return ids;
}

export function summarize(ids) {
  const out = {};
  for (const rule of Object.keys(RULES))
    out[rule] = { identities: 0, occurrences: 0 };
  for (const [key, count] of ids) {
    const rule = key.split("|", 1)[0];
    out[rule].identities += 1;
    out[rule].occurrences += count;
  }
  return out;
}

export function compare(ids, baseline) {
  const base = baseline.identities ?? {};
  const added = [];
  const removed = [];
  for (const key of ids.keys()) {
    if (!(key in base) && !TRACKED_ONLY.has(key.split("|", 1)[0]))
      added.push(key);
  }
  for (const key of Object.keys(base)) if (!ids.has(key)) removed.push(key);
  return { added: added.sort(), removed: removed.sort() };
}

export function toBaseline(ids) {
  const identities = {};
  for (const key of [...ids.keys()].sort()) identities[key] = ids.get(key);
  return { version: 1, rules: RULES, summary: summarize(ids), identities };
}

function parseArgs(argv) {
  const args = {
    strict: false,
    write: false,
    root: defaultRoot,
    baseline: defaultBaseline,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") args.strict = true;
    else if (a === "--write-baseline") args.write = true;
    else if (a === "--json") args.json = true;
    else if (a === "--root") args.root = path.resolve(argv[++i]);
    else if (a === "--baseline") args.baseline = path.resolve(argv[++i]);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const ids = analyze(args.root);
  if (args.write) {
    writeFileSync(
      args.baseline,
      `${JSON.stringify(toBaseline(ids), null, 1)}\n`,
    );
    console.log(
      `Baseline written: ${path.relative(process.cwd(), args.baseline)}`,
    );
    return;
  }
  const baseline = existsSync(args.baseline)
    ? JSON.parse(readFileSync(args.baseline, "utf8"))
    : { identities: {} };
  const { added, removed } = compare(ids, baseline);
  const summary = summarize(ids);
  if (args.json) {
    console.log(JSON.stringify({ summary, new: added, removed }, null, 2));
  } else {
    console.log("Inventory design drift (report-only unless --strict)");
    console.log(
      "rule  name                                       identities  occurrences  new",
    );
    for (const [rule, name] of Object.entries(RULES)) {
      const n = added.filter((k) => k.startsWith(`${rule}|`)).length;
      const s = summary[rule];
      console.log(
        `${rule.padEnd(5)} ${name.padEnd(42)} ${String(s.identities).padStart(10)} ${String(s.occurrences).padStart(12)}  ${n}`,
      );
    }
    console.log(`\nNEW: ${added.length}  REMOVED: ${removed.length}`);
    for (const k of added) console.log(`  NEW ${k}`);
    if (removed.length)
      console.log(
        `  (${removed.length} baseline identities no longer present; do not rebaseline after a failing run)`,
      );
  }
  if (args.strict && added.length) process.exitCode = 1;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
