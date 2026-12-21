import type { WashMethod } from "./sampling.ts";

export const WASH_LABELS: Record<WashMethod, string> = {
  direct_skin: "Direct on skin",
  washcloth_rag: "Washcloth / rag",
  loofah_sponge: "Loofah / sponge",
  hand_wash: "Hand wash",
  mixed: "Mixed",
};

export function formatSoapVariant(label: string, scent?: string | null) {
  return scent ? `${scent} · ${label}` : label;
}
