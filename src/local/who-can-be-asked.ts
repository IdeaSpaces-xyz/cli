/**
 * Who a post asks is matched when it is written, or refused (the identity contract, rule 3: what a
 * person or a file says is a claim, and a tool looks it up once when it writes it, or refuses it).
 *
 * A typed name is matched, without case, against who can be asked in that place: the Space's person
 * (`human`, and the name they set), the Space's agents by their Agreements (a folder's own name finds
 * its agent too), and whoever has written in that Thread. What is written is the one spelling the list
 * holds, so a reader that compares names exactly finds every ask. A name that matches nobody is refused
 * with the list.
 *
 * A bare word is a name from that list, never a handle. A handle carries `@` and is written in lower
 * case; an address with a type (`agent:n_…`, `person:user_…`) is kept as typed. Neither is looked up
 * here: a local Thread has no service to ask.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";

/** The word a Space's own person is asked by, whatever name they set. */
export const SPACE_PERSON = "human";

export interface Askable {
  /** The one spelling written into a post. */
  name: string;
  kind: "person" | "agent" | "writer";
  /** Other spellings that find this one: an agent's folder name. */
  also?: string[];
  /** An agent's address, when its Agreement gives its id. */
  address?: string;
}

/** How two spellings of a name are compared: without case, and without the spaces around or doubled inside. */
export function nameKey(name: string): string {
  return name.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

/** An agent's name as its Agreement gives it, without the "Agreement — " that leads the title. */
export function agreementName(name: string): string {
  return name.replace(/^Agreement\s*[—-]\s*/, "").trim();
}

/** The agent a folder is, by its `_agent/agreement.md`: the kind line says agent, and it has a name. */
export function agentOf(folder: string): { name: string; address?: string } | undefined {
  const agreement = join(folder, "_agent", "agreement.md");
  if (!existsSync(agreement)) return undefined;
  let fm: Record<string, unknown> | null;
  try { fm = parseFrontmatter(readFileSync(agreement, "utf8")) as Record<string, unknown> | null; } catch { return undefined; }
  if (typeof fm?.agreement !== "string" || !fm.agreement.startsWith("agent:") || typeof fm.name !== "string") return undefined;
  const name = agreementName(fm.name);
  if (!name || /[\r\n]/.test(name)) return undefined;
  const id = typeof fm.root_node_id === "string" && /^n_[0-9a-f]{24}$/.test(fm.root_node_id) ? fm.root_node_id : undefined;
  return { name, ...(id ? { address: `agent:${id}` } : {}) };
}

/** The name the person set for signing their work in this place, read from what is set and never guessed. */
export function nameTheySet(dir: string): string | undefined {
  const result = spawnSync(gitBinary(), ["config", "--get", "user.name"], { cwd: dir, encoding: "utf8", env: sanitizedGitEnvironment() });
  const name = result.status === 0 ? result.stdout.trim() : "";
  return name && !/[\r\n]/.test(name) ? name : undefined;
}

/** The Space a folder of entries sits in: the folder that holds `_threads/`, else the nearest one with an Agreement. */
export function spaceOf(dir: string): string {
  if (basename(dirname(dir)) === "_threads") return dirname(dirname(dir));
  for (let at = dir; ; at = dirname(at)) {
    if (existsSync(join(at, "_agent", "agreement.md"))) return at;
    if (dirname(at) === at) return dir;
  }
}

/**
 * Who can be asked in a folder of entries, in the order a refusal lists them: the person, the Space's
 * agents by name, then whoever else has written there, oldest first. One row for each name, without case.
 */
export function whoCanBeAsked(dir: string, writers: readonly string[] = []): Askable[] {
  const space = spaceOf(dir);
  const list: Askable[] = [{ name: SPACE_PERSON, kind: "person" }];
  const set = nameTheySet(space);
  if (set) list.push({ name: set, kind: "person" });
  const agents: Askable[] = [];
  const own = agentOf(space);
  if (own) agents.push({ ...own, kind: "agent", also: [basename(space)] });
  const folder = join(space, "agents");
  if (existsSync(folder)) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const agent = agentOf(join(folder, entry.name));
      if (agent) agents.push({ ...agent, kind: "agent", also: [entry.name] });
    }
  }
  agents.sort((a, b) => nameKey(a.name) < nameKey(b.name) ? -1 : nameKey(a.name) > nameKey(b.name) ? 1 : 0);
  list.push(...agents, ...writers.filter((name) => name.trim() && !/[\r\n]/.test(name)).map((name): Askable => ({ name: name.trim(), kind: "writer" })));
  const seen = new Set<string>();
  return list.filter((row) => !seen.has(nameKey(row.name)) && seen.add(nameKey(row.name)));
}

const TYPED = /^[a-z][a-z0-9_-]*:\S+$/;
const HANDLE = /^@[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const LISTED = 40;

/**
 * The names a post asks, as they are written: each typed name in the list's one spelling, a handle in
 * lower case, a typed address as it is. Throws, before anything is written, on a name that matches nobody.
 */
export function matchAsked(typed: readonly string[], dir: string, writers: readonly string[] = []): string[] {
  const list = whoCanBeAsked(dir, writers);
  const byKey = new Map<string, string>();
  for (const row of list) byKey.set(nameKey(row.name), row.name);
  // An agent's folder name finds it, unless that spelling is already someone's name.
  for (const row of list) for (const other of row.also ?? []) if (!byKey.has(nameKey(other))) byKey.set(nameKey(other), row.name);
  const written: string[] = [];
  const nobody: string[] = [];
  for (const raw of typed) {
    const name = raw.trim();
    if (name.startsWith("@")) {
      if (!HANDLE.test(name)) throw new Error(`"${name}" is not a handle: a handle is @ and one word, such as @ann. Nothing was written.`);
      written.push(name.toLowerCase());
    } else if (TYPED.test(name)) written.push(name);
    else {
      const found = byKey.get(nameKey(name));
      if (found) written.push(found); else nobody.push(name);
    }
  }
  if (nobody.length) {
    const names = list.map((row) => row.name);
    const shown = names.length > LISTED ? `${names.slice(0, LISTED).join(", ")}, and ${names.length - LISTED} more` : names.join(", ");
    throw new Error(`Nobody here goes by ${nobody.map((name) => `"${name}"`).join(" or ")}, so nothing was written. You can ask: ${shown}. ` +
      "To ask someone from outside this Space, write their @handle.");
  }
  return [...new Set(written)];
}
