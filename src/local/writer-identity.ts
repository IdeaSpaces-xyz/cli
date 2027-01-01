/** Shared parsing of local writer claims; none of these claims grants authority. */
import { parseFrontmatter } from "@ideaspaces/protocol";
export interface WrittenBy { agent: string; name: string }
export const SPACE_PERSON = "human";
export function nameKey(name: string): string { return name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase(); }
export function agreementName(name: string): string { return name.replace(/^Agreement\s*[—-]\s*/, "").trim(); }
/** Role labels cannot name an agent or count as an agent's person. */
export const ROLE_NAMES = new Set(["human", "person", "agent", "everyone", "user", "assistant", "system", "owner", "member", "admin"]);
export function isPersonName(name: string, ...people: (string | undefined)[]): boolean {
  const key = nameKey(name);
  return key === SPACE_PERSON || people.some(person => person && nameKey(person) === key);
}
/** Words that name the app or whoever reads, beside the role names: no agent goes by one. */
const NOT_AN_AGENT = new Set(["app", "you", "me", "ideaspaces", "service", "engine"]);
/** A claimed name that poses as someone else: a role or the app, with or without "the", "your" or "my" before it, or the person's own name, full-width letters included. */
export function posesAsSomeone(name: string, ...people: (string | undefined)[]): boolean {
  const key = nameKey(name.normalize("NFKC")), bare = key.replace(/^(?:the|your|my) /, "");
  return [key, bare].some((one) => ROLE_NAMES.has(one) || NOT_AN_AGENT.has(one) || isPersonName(one, ...people));
}
export function checkAgentName(name: string, ...people: (string | undefined)[]): void {
  if (ROLE_NAMES.has(nameKey(name)) || isPersonName(name, ...people)) {
    throw new Error("An agent needs its own name, not a role or the person's name. Nothing was written.");
  }
}

/** An agent's name and address from its Agreement's text, when its kind line says it is an agent's. */
export function agentIn(agreement: string, allowUntyped = false): { name: string; address?: string } | undefined {
  let fm: Record<string, unknown> | null;
  try { fm = parseFrontmatter(agreement) as Record<string, unknown> | null; } catch { return undefined; }
  if (!fm || typeof fm.name !== "string" || (fm.agreement === undefined ? !allowUntyped : typeof fm.agreement !== "string" || !fm.agreement.startsWith("agent:"))) return undefined;
  const name = agreementName(fm.name);
  if (!name || /[\r\n]/.test(name) || name.length > 1000) return undefined;
  const id = typeof fm.agreement === "string" && typeof fm.root_node_id === "string" && /^n_[0-9a-f]{24}$/.test(fm.root_node_id) ? fm.root_node_id : undefined;
  return { name, ...(id ? { address: `agent:${id}` } : {}) };
}

/** An entry's `written_by`, when it has the protocol's shape: an agent's address and a one-line name. */
export function writtenBy(frontmatter: Record<string, unknown>): WrittenBy | undefined {
  const by = frontmatter.written_by;
  if (!by || typeof by !== "object" || Array.isArray(by)) return undefined;
  const { agent, name } = by as Record<string, unknown>;
  if (typeof agent !== "string" || !/^agent:\S+$/.test(agent.trim()) || typeof name !== "string" || !name.trim() || /[\r\n]/.test(name)) return undefined;
  return { agent: agent.trim(), name: name.trim() };
}
