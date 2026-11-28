/**
 * Who is writing an entry, worked out by the CLI and never guessed (the identity contract, rule 3;
 * Security's S1 on the ask rule: the names taken as the person's are not names another writer gets by
 * default).
 *
 * - **Stated.** `--author <name>`: the caller types who it is. A claim, written as typed. The flag is for a
 *   person at a terminal and for a host that knows its writer; it is not for a model to fill.
 * - **An agent.** The caller's folder is an agent's: its `_agent/agreement.md` says so. The entry carries
 *   both facts, the person in `author` and the agent in `written_by` (`{ agent: "agent:<id>", name }`),
 *   as a hosted post does. The person is the name set in the caller's folder, not the destination's owner.
 * - **The person.** A person at a terminal, in no agent's folder: the name they set.
 * - **Nobody.** Anything else states no author and gets none. It is not signed with the person's name:
 *   an entry nobody signed counts as nobody's, so it ends no ask and takes no one's place.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { SIGN_HOW } from "../git.js";
import { agreementName, nameKey, nameTheySet, SPACE_PERSON, spaceOf } from "./who-can-be-asked.js";

/** Role labels cannot name an agent or count as an agent's person. */
const ROLE_NAMES = new Set(["human", "person", "agent", "everyone", "user", "assistant", "system", "owner", "member", "admin"]);
export function isPersonName(name: string, ...people: (string | undefined)[]): boolean {
  const key = nameKey(name);
  return key === SPACE_PERSON || people.some(person => person && nameKey(person) === key);
}
export function checkAgentName(name: string, ...people: (string | undefined)[]): void {
  if (ROLE_NAMES.has(nameKey(name)) || isPersonName(name, ...people)) {
    throw new Error("An agent needs its own name, not a role or the person's name. Nothing was written.");
  }
}

/** The agent that did the writing, as an entry's `written_by` holds it. */
export interface WrittenBy { agent: string; name: string }

export interface Writer {
  /** The entry's `author`: the person, or what the caller stated. Absent when nobody signs. */
  author?: string;
  writtenBy?: WrittenBy;
  how: "stated" | "agent" | "person" | "nobody";
  /** A line for the caller when the entry carries no name. */
  note?: string;
}

/** What an agent's host puts in the shell it gives the agent. Any one of them: the caller is not a person at a terminal. */
const AGENT_SHELL = ["IDEASPACES_AUTH", "IDEASPACES_READER", "IDEASPACES_RUN_ID", "IDEASPACES_PARENT_ID", "IDEASPACES_PARENT_RUN_ID", "PI_SESSION_ID", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CI"];

/**
 * Whether the caller is a person at a terminal: a terminal is attached to what the CLI prints, and no
 * agent's host has marked the shell. It is the only evidence a local CLI has, and it fails toward
 * nobody: an agent whose host gives it a terminal and marks nothing reads as a person here.
 */
export function personAtTerminal(env: NodeJS.ProcessEnv = process.env, streams: { stdout: { isTTY?: boolean }; stderr: { isTTY?: boolean } } = process): boolean {
  if (AGENT_SHELL.some((key) => (env[key] ?? "").trim())) return false;
  return streams.stdout.isTTY === true || streams.stderr.isTTY === true;
}

/** The agent whose folder `cwd` is in: the nearest Agreement, walking up, whose kind line says agent. */
export function agentHere(cwd = process.cwd()): { name: string; address?: string } | undefined {
  for (let at = resolve(cwd); ; at = dirname(at)) {
    const agreement = join(at, "_agent", "agreement.md");
    if (existsSync(agreement)) {
      const found = agentIn(readFileSync(agreement, "utf8"));
      if (found) { checkAgentName(found.name, nameTheySet(cwd)); return found; }
    }
    if (dirname(at) === at) return undefined;
  }
}

/** An agent's name and address from its Agreement's text, when its kind line says it is an agent's. */
export function agentIn(agreement: string): { name: string; address?: string } | undefined {
  let fm: Record<string, unknown> | null;
  try { fm = parseFrontmatter(agreement) as Record<string, unknown> | null; } catch { return undefined; }
  if (typeof fm?.agreement !== "string" || !fm.agreement.startsWith("agent:repo:") || typeof fm.name !== "string") return undefined;
  const name = agreementName(fm.name);
  if (!name || /[\r\n]/.test(name) || name.length > 1000) return undefined;
  const id = typeof fm.root_node_id === "string" && /^n_[0-9a-f]{24}$/.test(fm.root_node_id) ? fm.root_node_id : undefined;
  return { name, ...(id ? { address: `agent:${id}` } : {}) };
}

export const NOBODY_NOTE = "No name is on this post: nothing here says who is writing, and no name is guessed. An agent is named by its own folder; a person's posts carry the name they sign their work with.";
export const UNSIGNED_PERSON_NOTE = `No name is on this post: your work isn't signed yet. ${SIGN_HOW} Or say who you are on this one post with --author <name>.`;

/**
 * An agent's entry, beside the person: `written_by` when its Agreement gives its id, with the person
 * named in the caller's folder. An agent with no id of its own keeps its name as the author, as
 * before: no id is made up for it. An agent with nobody to write beside is written alone.
 */
export function agentWriter(agent: { name: string; address?: string }, where: string, stated?: string, destination?: string): Writer {
  checkAgentName(agent.name, nameTheySet(where), destination ? nameTheySet(spaceOf(destination)) : undefined);
  if (!agent.address) return { author: agent.name, how: "agent" };
  const person = stated ?? nameTheySet(where);
  return { ...(person ? { author: person } : {}), writtenBy: { agent: agent.address, name: agent.name }, how: "agent" };
}

/** Who is writing an entry into `where`, a Thread or a folder that keeps time. */
export function whoIsWriting(stated: string | undefined, where: string, cwd = process.cwd(), terminal = personAtTerminal()): Writer {
  const agent = agentHere(cwd);
  if (stated && isPersonName(stated, nameTheySet(cwd), nameTheySet(spaceOf(where))) && (agent || !terminal)) {
    throw new Error("Only a person at a terminal can name the person writing. Nothing was written.");
  }
  if (agent) return agentWriter(agent, cwd, stated, where);
  if (stated) return { author: stated, how: "stated" };
  if (!terminal) return { how: "nobody", note: NOBODY_NOTE };
  const person = nameTheySet(spaceOf(where));
  return person ? { author: person, how: "person" } : { how: "nobody", note: UNSIGNED_PERSON_NOTE };
}

/**
 * Every name the caller is asked by, when it does not type them: an agent in its folder by its name and
 * its address; anyone else as the Space's person, `human`. Never the name the person set: until a
 * writer with no name stopped getting it, entries the person did not write carry it.
 */
export function whoIsReading(cwd = process.cwd()): string[] {
  const agent = agentHere(cwd);
  return agent ? [agent.name, ...(agent.address ? [agent.address] : [])] : [SPACE_PERSON];
}

/** The names an entry's writer goes by: the agent `written_by` names, when it names one, else the author. */
export function writerNames(frontmatter: Record<string, unknown>, person?: string): string[] {
  const by = writtenBy(frontmatter);
  if (by) return [...(!ROLE_NAMES.has(nameKey(by.name)) && !isPersonName(by.name, person, typeof frontmatter.author === "string" ? frontmatter.author : undefined) ? [by.name] : []), by.agent];
  if (frontmatter.written_by !== undefined) return [];
  return typeof frontmatter.author === "string" && frontmatter.author ? [frontmatter.author] : [];
}

/** An entry's `written_by`, when it has the protocol's shape: an agent's address and a one-line name. */
export function writtenBy(frontmatter: Record<string, unknown>): WrittenBy | undefined {
  const by = frontmatter.written_by;
  if (!by || typeof by !== "object" || Array.isArray(by)) return undefined;
  const { agent, name } = by as Record<string, unknown>;
  if (typeof agent !== "string" || !/^agent:\S+$/.test(agent.trim()) || typeof name !== "string" || !name.trim() || /[\r\n]/.test(name)) return undefined;
  return { agent: agent.trim(), name: name.trim() };
}
