import type { MakerWorkspace } from "../../server/inventory/maker.ts";

/**
 * The slice of the workspace each view's script needs. Everything else stays
 * on the server so private formulas, batches and sales are not copied into
 * every page's HTML.
 */
export function makerClientState(
  view: string,
  state: MakerWorkspace,
): Partial<MakerWorkspace> {
  if (view === "supplies") return { supplies: state.supplies };
  if (view === "recipe") return { supplies: state.supplies };
  if (view === "batches")
    return {
      supplies: state.supplies,
      variants: state.variants,
      recipes: state.recipes,
    };
  if (view === "sales") return { variants: state.variants };
  return {};
}
