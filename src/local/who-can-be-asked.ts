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
import { agentIn, isPersonName, nameKey, ROLE_NAMES, SPACE_PERSON } from "./writer-identity.js";
export { agreementName, nameKey, SPACE_PERSON } from "./writer-identity.js";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";


export interface Askable {
  /** The one spelling written into a post. */
  name: string;
  kind: "person" | "agent" | "writer";
  /** Other spellings that find this one: an agent's folder name. */
  also?: string[];
  /** An agent's address, when its Agreement gives its id. */
  address?: string;
}

/** Discovery checks names without catching exceptions: only a rejected name is omitted. */
function inspectAgent(folder: string, spacePerson?: string): { agent?: { name: string; address?: string }; rejectedName?: string } {
  const agreement = join(folder, "_agent", "agreement.md");
  if (!existsSync(agreement)) return {};
  const agent = agentIn(readFileSync(agreement, "utf8"));
  if (!agent) return {};
  // The same name predicates as checkAgentName; file and settings failures are not caught.
  const localPerson = nameTheySet(folder);
  if (ROLE_NAMES.has(nameKey(agent.name)) || isPersonName(agent.name, localPerson, spacePerson)) {
    return { rejectedName: agent.name };
  }
  return { agent };
}

/** The askable agent a folder is; an enclosing Space may have a different person. */
export function agentOf(folder: string, spacePerson?: string): { name: string; address?: string } | undefined {
  return inspectAgent(folder, spacePerson).agent;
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
  return discoverAskable(dir, writers).list;
}

/**
 * Every Agreement in the Space of `dir` that names an agent `name`, compared as `nameKey` compares: the Space's own and each
 * folder of `agents/`. More than one means the name is claimed twice, and nobody may take an address from it.
 */
export function agentsNamed(dir: string, name: string): Array<{ name: string; address?: string; folder: string }> {
  const space = spaceOf(dir);
  const set = nameTheySet(space);
  const folders = [space];
  const agents = join(space, "agents");
  if (existsSync(agents)) {
    for (const entry of readdirSync(agents, { withFileTypes: true })) if (entry.isDirectory() && !entry.name.startsWith(".")) folders.push(join(agents, entry.name));
  }
  const key = nameKey(name);
  return folders.flatMap((folder) => {
    const { agent } = inspectAgent(folder, set);
    return agent && nameKey(agent.name) === key ? [{ ...agent, folder }] : [];
  });
}

function discoverAskable(dir: string, writers: readonly string[]): { list: Askable[]; refused: Set<string>; excluded: boolean } {
  const space = spaceOf(dir);
  const set = nameTheySet(space);
  const list: Askable[] = [{ name: SPACE_PERSON, kind: "person", ...(set ? { also: [set] } : {}) }];
  const agents: Askable[] = [];
  const refused = new Set<string>();
  function addAgent(folder: string, alias: string): void {
    const { agent, rejectedName } = inspectAgent(folder, set);
    if (rejectedName !== undefined) {
      refused.add(nameKey(rejectedName));
      refused.add(nameKey(alias));
    } else if (agent) agents.push({ ...agent, kind: "agent", also: [alias] });
  }
  addAgent(space, basename(space));
  const folder = join(space, "agents");
  if (existsSync(folder)) {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      addAgent(join(folder, entry.name), entry.name);
    }
  }
  // Real agent names outrank rejected folder aliases; keep the exclusion fact for the explanation.
  const excluded = refused.size > 0;
  for (const agent of agents) refused.delete(nameKey(agent.name));
  agents.sort((a, b) => nameKey(a.name) < nameKey(b.name) ? -1 : nameKey(a.name) > nameKey(b.name) ? 1 : 0);
  list.push(...agents, ...writers.filter((name) => name.trim() && !/[\r\n]/.test(name) && (!set || nameKey(name) !== nameKey(set))).map((name): Askable => ({ name: name.trim(), kind: "writer" })));
  const seen = new Set<string>();
  return {
    list: list.filter(row => row.kind === "person" || !refused.has(nameKey(row.name)))
      .filter(row => !seen.has(nameKey(row.name)) && seen.add(nameKey(row.name)))
      .map(row => row.kind === "person" || !row.also ? row : { ...row, also: row.also.filter(alias => !refused.has(nameKey(alias))) }),
    refused, excluded,
  };
}

const TYPED = /^[a-z][a-z0-9_-]*:\S+$/;
const HANDLE = /^@[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const LISTED = 40;

/**
 * The names a post asks, as they are written: each typed name in the list's one spelling, a handle in
 * lower case, a typed address as it is. Throws, before anything is written, on a name that matches nobody.
 */
export function matchAsked(typed: readonly string[], dir: string, writers: readonly string[] = []): string[] {
  const { list, refused, excluded } = discoverAskable(dir, writers);
  const person = list.find(row => row.kind === "person")!;
  const personKeys = new Set([person.name, ...(person.also ?? [])].map(nameKey));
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
      const key = nameKey(name);
      const found = refused.has(key) && !personKeys.has(key) ? undefined : byKey.get(key);
      if (found) written.push(found); else nobody.push(name);
    }
  }
  if (nobody.length) {
    const names = list.map((row) => row.name);
    const shown = names.length > LISTED ? `${names.slice(0, LISTED).join(", ")}, and ${names.length - LISTED} more` : names.join(", ");
    throw new Error(`Nobody here goes by ${nobody.map((name) => `"${name}"`).join(" or ")}, so nothing was written. You can ask: ${shown}. ` +
      "To ask someone from outside this Space, write their @handle." +
      (excluded ? " Agents named with a role or the person's name are left out; give them a name of their own." : ""));
  }
  return [...new Set(written)];
}
