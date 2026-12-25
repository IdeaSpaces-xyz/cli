/** Shared parsing of local writer claims; none of these claims grants authority. */
import { parseFrontmatter } from "@ideaspaces/protocol";
/** Who did the writing, beside the person in `author`: an agent, or, with `space: true`, the Space itself, when no agent was picked. */
export interface WrittenBy { agent: string; name: string; space?: true }
export const SPACE_PERSON = "human";
export function nameKey(name: string): string { return name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase(); }
export function agreementName(name: string): string { return name.replace(/^Agreement\s*[—-]\s*/, "").trim(); }
/** Role labels cannot name an agent or count as an agent's person. */
export const ROLE_NAMES = new Set(["human", "person", "agent", "everyone", "user", "assistant", "system", "owner", "member", "admin"]);
export function isPersonName(name: string, ...people: (string | undefined)[]): boolean {
  const key = nameKey(name);
  return key === SPACE_PERSON || people.some(person => person && nameKey(person) === key);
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

/** `written_by` as an entry's file carries it: `space` only when it is the Space that wrote. */
export function writtenByField(by: WrittenBy): { written_by: WrittenBy } {
  return { written_by: { agent: by.agent, name: by.name, ...(by.space ? { space: true as const } : {}) } };
}

/** An entry's `written_by`, when it has the protocol's shape: an agent's address and a one-line name; `space` when it says no agent was picked. */
export function writtenBy(frontmatter: Record<string, unknown>): WrittenBy | undefined {
  const by = frontmatter.written_by;
  if (!by || typeof by !== "object" || Array.isArray(by)) return undefined;
  const { agent, name, space } = by as Record<string, unknown>;
  if (typeof agent !== "string" || !/^agent:\S+$/.test(agent.trim()) || typeof name !== "string" || !name.trim() || /[\r\n]/.test(name)) return undefined;
  return { agent: agent.trim(), name: name.trim(), ...(space === true ? { space: true as const } : {}) };
}
