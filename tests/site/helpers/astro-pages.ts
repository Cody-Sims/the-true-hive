import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";

export const root = new URL("../../../", import.meta.url);
export const origin = "https://inventory.example.invalid";

/** Compiles .astro/.ts sources on the fly, swapping chosen server modules for inline fakes. */
export function createAstroLoader(fakes: Record<string, string>) {
  const cache = new Map<string, Promise<string>>();
  const css: string[] = [];
  const inline = (code: string) =>
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

  async function moduleUrl(file: URL): Promise<string> {
    const cached = cache.get(file.href);
    if (cached) return cached;
    const pending = (async () => {
      const fake = Object.entries(fakes).find(([suffix]) =>
        file.pathname.endsWith(suffix),
      );
      if (fake) return inline(fake[1]);
      const source = await readFile(file, "utf8");
      let code: string;
      if (file.pathname.endsWith(".astro")) {
        const compiled = transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        });
        css.push(...compiled.css);
        code = compiled.code;
      } else {
        code = stripTypeScriptTypes(source, { mode: "transform" });
      }
      const [imports] = parse(code);
      for (const item of [...imports].reverse()) {
        if (!item.specifier) continue;
        const resolved = item.specifier.endsWith(".css")
          ? "data:text/javascript,export default {}"
          : item.specifier.startsWith(".")
            ? await moduleUrl(new URL(item.specifier, file))
            : import.meta.resolve(item.specifier);
        code = code.slice(0, item.start) + resolved + code.slice(item.end);
      }
      return inline(code);
    })();
    cache.set(file.href, pending);
    return pending;
  }

  return {
    css,
    async load(path: string) {
      return (await import(await moduleUrl(new URL(path, root)))).default;
    },
    async render(
      component: unknown,
      urlPath: string,
      props: Record<string, unknown> = {},
      authorized = true,
    ) {
      const container = await AstroContainer.create();
      return container.renderToResponse(component as never, {
        props,
        request: new Request(new URL(urlPath, origin)),
        locals: authorized
          ? {
              nonce: "n",
              admin: { uid: "uid", actorId: "maker-actor" },
              csrfToken: "csrf",
            }
          : { nonce: "n" },
      });
    },
  };
}

export async function readStyles(names: string[]) {
  return (
    await Promise.all(
      names.map((name) =>
        readFile(new URL(`src/styles/${name}.css`, root), "utf8"),
      ),
    )
  ).join("\n");
}
