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
 *
 * The Space itself is asked by its name, or as "no agent", and written as its address: many Spaces are called Home. Its name is
 * its own Agreement's or Map's, or that of a Space it is kept in. What a post says of its writer never gives an address, but a
 * writer of that name with another address makes the name two, and a name two go by is refused with both (Security, 2026-12-25).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { agentIn, isPersonName, nameKey, ROLE_NAMES, SPACE_PERSON, writtenBy, type WrittenBy } from "./writer-identity.js";
export { agreementName, nameKey, SPACE_PERSON } from "./writer-identity.js";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";
import { singleLine } from "./claims.js";
import { isSpaceName, spaceAt, spacesAround, type SpaceIdentity } from "./space-identity.js";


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

/** How the app and older posts name a conversation with no agent: the Space itself. */
export const NO_AGENT = "no agent";

/** The writers posts name by address, an agent or a Space, once each: claims, so they only ever make a name doubtful. */
export function writersClaimed(posts: readonly { frontmatter: Record<string, unknown> }[]): WrittenBy[] {
  const found = new Map<string, WrittenBy>();
  for (const post of posts) {
    const by = writtenBy(post.frontmatter);
    if (by) found.set(`${by.agent}\n${nameKey(by.name)}\n${by.space === true}`, by);
  }
  return [...found.values()];
}

const TYPED = /^[a-z][a-z0-9_-]*:\S+$/;
const HANDLE = /^@[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const LISTED = 40;

/**
 * The names a post asks, as they are written: each typed name in the list's one spelling, a handle in
 * lower case, a typed address as it is, a Space as its address. Throws, before anything is written, on a name that matches
 * nobody, or a Space's name that something else here goes by too. `claims`: the writers its posts name by address.
 */
export function matchAsked(typed: readonly string[], dir: string, writers: readonly string[] = [], claims: readonly WrittenBy[] = []): string[] {
  const { list, refused, excluded } = discoverAskable(dir, writers.filter((name) => nameKey(name) !== NO_AGENT));
  const spaces = spacesAround(spaceOf(dir));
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
      // The person's names come first; then a Space's, which is written as its address.
      const space = personKeys.has(key) ? undefined
        : key === NO_AGENT ? spaceAt(spaceOf(dir))?.address
        : spaceAsked(name, spaces, claims, list.filter((row) => row.kind === "agent" && [row.name, ...(row.also ?? [])].some((one) => nameKey(one) === key)));
      if (space) { written.push(space); continue; }
      const found = refused.has(key) && !personKeys.has(key) ? undefined : byKey.get(key);
      if (found) written.push(found); else nobody.push(name);
    }
  }
  if (nobody.length) {
    const spaceKeys = new Set(spaces.map((space) => nameKey(space.name)));
    const names = [...list.filter((row) => row.kind !== "writer"), ...spaces.map((space) => personKeys.has(nameKey(space.name)) ? { name: `${space.name} Space` } : space), ...list.filter((row) => row.kind === "writer" && !spaceKeys.has(nameKey(row.name)))].map((row) => row.name);
    const shown = names.length > LISTED ? `${names.slice(0, LISTED).join(", ")}, and ${names.length - LISTED} more` : names.join(", ");
    throw new Error(`Nobody here goes by ${nobody.map((name) => `"${name}"`).join(" or ")}, so nothing was written. You can ask: ${shown}. ` +
      "To ask someone from outside this Space, write their @handle." +
      (excluded ? " Agents named with a role or the person's name are left out; give them a name of their own." : ""));
  }
  return [...new Set(written)];
}

/**
 * The address of the Space a typed name asks, or undefined when it names none. One Space, found on this computer, and nothing else
 * by that name: an agent here, a second Space, or a writer in this Thread with another address makes it two, and it is refused
 * with each. A Space only a post names is refused too: this computer can't say which one it is.
 */
function spaceAsked(name: string, spaces: readonly SpaceIdentity[], claims: readonly WrittenBy[], agents: readonly Askable[]): string | undefined {
  const own = spaces.filter((space) => isSpaceName(space, name));
  const claimed = claims.filter((by) => nameKey(by.name) === nameKey(name));
  if (!own.length && !claimed.some((by) => by.space)) return undefined;
  const found = new Map<string, string>(own.map((space) => [space.address, `the Space ${space.name} (${space.address})`]));
  for (const agent of agents) found.set(agent.address ?? `name:${agent.name}`, `the agent ${agent.name} (${agent.address ?? "no address"})`);
  for (const by of claimed) if (!found.has(by.agent)) found.set(by.agent, `${by.space ? "a Space" : "an agent"} that wrote here as ${singleLine(by.name)} (${singleLine(by.agent)})`);
  const all = [...found.values()];
  if (all.length > 1) throw new Error(`"${name}" is ${all.length} here: ${all.join(" and ")}. Write the address of the one you mean. Nothing was written.`);
  if (!own.length) throw new Error(`"${name}" is only ${all[0]}, and no Space on this computer around this Thread has that name. If you mean it, write its address. Nothing was written.`);
  return own[0]!.address;
}
