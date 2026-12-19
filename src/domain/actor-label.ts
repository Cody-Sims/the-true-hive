// Friendly labels for stored actor ids. Admin actors are `fb-<sha256 of uid>`; the hash
// must never be shown as a name, so it collapses to a role label.
const NAMED_OPERATOR = /^(?:operator|user|admin):([a-z0-9][a-z0-9._-]{0,63})$/i;
const HASHED_ADMIN = /^(?:fb-|admin[:-])?[0-9a-f]{32,64}$/i;
const SYSTEM_ACTOR = /^(?:system|webhook|stripe|worker|scheduler|reconcil)/i;
const MAX_LABEL_LENGTH = 32;

function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

export function actorLabel(actorId: string | null | undefined): string {
  const id = (actorId ?? "").trim();
  if (!id) return "Unknown";
  if (HASHED_ADMIN.test(id)) return "Administrator";
  if (SYSTEM_ACTOR.test(id)) return "System";
  const named = NAMED_OPERATOR.exec(id);
  if (named) {
    const name = named[1]!;
    if (HASHED_ADMIN.test(name)) return "Administrator";
    if (name.toLowerCase() === "admin") return "Administrator";
    return (
      name
        .split(/[._-]+/)
        .filter(Boolean)
        .map(titleCase)
        .join(" ")
        .slice(0, MAX_LABEL_LENGTH) || "Operator"
    );
  }
  if (id.length > MAX_LABEL_LENGTH || /[0-9a-f]{16,}/i.test(id))
    return "Administrator";
  return id;
}
