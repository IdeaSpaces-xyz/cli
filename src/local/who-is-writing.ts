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
 * - **The Space.** The app says no agent was picked, and names the Space the conversation is in: written as an agent's is, with
 *   `space: true`. Only the app says it (`IDEASPACES_AGENT`): a folder's own Agreement never makes the caller a Space.
 * - **The person.** A person at a terminal, in no agent's folder: the name they set.
 * - **Nobody.** Anything else states no author and gets none. It is not signed with the person's name:
 *   an entry nobody signed counts as nobody's, so it ends no ask and takes no one's place.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { HOST_AUTH_ENV } from "../auth/credentials.js";
import { SIGN_HOW } from "../git.js";
import { nameTheySet, spaceOf } from "./who-can-be-asked.js";
import { agentIn, writtenBy, checkAgentName, isPersonName, nameKey, ROLE_NAMES, SPACE_PERSON, type WrittenBy } from "./writer-identity.js";
export { agentIn, writtenBy, checkAgentName, isPersonName, type WrittenBy } from "./writer-identity.js";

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

/**
 * The agent the app says is writing (`IDEASPACES_AGENT`, from its own record of which folder is which agent):
 * `{"name", "agent"?}`, with `"space": true` when no agent was picked and the Space itself is writing (its `agent` is then the
 * Space's root id), or `none` for no writer at all. A label, never the person; undefined when the app said nothing.
 */
function agentTheAppNamed(env: NodeJS.ProcessEnv = process.env): { name: string; address?: string; space?: true } | null | undefined {
  const raw = (env.IDEASPACES_AGENT ?? "").trim();
  if (!raw) return undefined;
  if (raw === "none") return null;
  let named: { name?: unknown; agent?: unknown; space?: unknown } | undefined;
  try { named = JSON.parse(raw); } catch { /* refused below */ }
  if (!named || typeof named.name !== "string" || !named.name.trim() || /[\r\n]/.test(named.name) || (named.agent !== undefined && (typeof named.agent !== "string" || !/^agent:n_[0-9a-f]{24}$/.test(named.agent)))
    || (named.space !== undefined && (named.space !== true || named.agent === undefined))) {
    throw new Error("IDEASPACES_AGENT is not the app's {\"name\", \"agent\"} line. Nothing was written.");
  }
  return { name: named.name.trim(), ...(typeof named.agent === "string" ? { address: named.agent } : {}), ...(named.space === true ? { space: true as const } : {}) };
}

/**
 * `written_by` for a post sent to a hosted Thread: the agent the app named, and nothing else. Only under the app's
 * sign-in (host mode), only from `IDEASPACES_AGENT`, never from an argument or a folder's Agreement. A line that is
 * missing, says `none`, or carries no well-formed id or name adds nothing: the service refuses a malformed claim, and
 * no id or name is made up. It is a claim, as `author` is: it grants nothing. A Space goes without `space`, which the service
 * refuses for now: it still names the Space, never the person alone.
 */
export function hostedWrittenBy(env: NodeJS.ProcessEnv = process.env): { written_by: WrittenBy } | Record<string, never> {
  if (env[HOST_AUTH_ENV] !== "host") return {};
  let named: { name: string; address?: string } | null | undefined;
  try { named = agentTheAppNamed(env); } catch { return {}; }
  if (!named?.address || ROLE_NAMES.has(nameKey(named.name))) return {};
  // The protocol's bound on a name: one line of at most 120 code points, no control or format character.
  if ([...named.name].length > 120 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(named.name)) return {};
  return { written_by: { agent: named.address, name: named.name } };
}

/**
 * The agent whose folder `cwd` is in: the one the app names, else the nearest Agreement, walking up, whose kind
 * line says agent. An Agreement that disagrees with the app is shown in `shown`, never taken.
 */
export function agentHere(cwd = process.cwd()): { name: string; address?: string; space?: true; shown?: string } | undefined {
  let file: { name: string; address?: string } | undefined;
  for (let at = resolve(cwd); !file; at = dirname(at)) {
    const agreement = join(at, "_agent", "agreement.md");
    if (existsSync(agreement)) file = agentIn(readFileSync(agreement, "utf8"));
    if (dirname(at) === at) break;
  }
  const named = agentTheAppNamed();
  const found = named === undefined ? file : named ?? undefined;
  if (found) checkAgentName(found.name, nameTheySet(cwd));
  if (named === undefined || !file || (file.name === named?.name && file.address === named?.address)) return found;
  const shown = `This folder's Agreement says ${file.address ?? file.name}; the app knows this writer as ${named ? named.address ?? named.name : "no agent"}, and wrote that.`;
  return found ? { ...found, shown } : undefined;
}

export const NOBODY_NOTE = "No name is on this post: nothing here says who is writing, and no name is guessed. An agent is named by its own folder: post from there, naming the Thread by its absolute folder. A person's posts carry the name they sign their work with.";
/** The app says no agent was picked, and can't name the Space: refused, so a post is never left to read as the person's (Security, 2026-12-25). */
export const NO_WRITER = "This conversation has no agent, and its folder isn't a Space with an id of its own, so a post from it would name nobody. Nothing was written. An agent can post it, or `ideaspaces sync push` in this folder gives it an id when it puts it on IdeaSpaces.";
export const UNSIGNED_PERSON_NOTE = `No name is on this post: your work isn't signed yet. ${SIGN_HOW} Or say who you are on this one post with --author <name>.`;

/**
 * Who the app says signs now (`IDEASPACES_SIGNS_AS`, the name of the person signed in to it), for the person beside an agent
 * the app itself named (`IDEASPACES_AGENT` with an id). Only then: it is the app's word for the person an agent acts for, so
 * the same agent signs the same in every folder it stands in, and a mark it writes is on the same sign-in as the ask it ends
 * (Security, 2026-12-24, W23). Never a person's own post: that stays the witness's (`--person-fd`). One clean line of at most
 * 120 code points that isn't a role word, else nothing, and the folder's name is used as before.
 */
export function appSigner(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = (env.IDEASPACES_SIGNS_AS ?? "").trim();
  if (!raw || [...raw].length > 120 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(raw) || ROLE_NAMES.has(nameKey(raw))) return undefined;
  let named: { name: string; address?: string } | null | undefined;
  try { named = agentTheAppNamed(env); } catch { return undefined; }
  return named?.address ? raw : undefined;
}

/**
 * An agent's entry, beside the person: `written_by` when its Agreement gives its id, with the person
 * the app says signs now (`appSigner`), else the one named in the caller's folder. An agent with no id of its own keeps its
 * name as the author, as before: no id is made up for it. An agent with nobody to write beside is written alone.
 */
export function agentWriter(agent: { name: string; address?: string; space?: true }, where: string, stated?: string, destination?: string): Writer {
  const signer = agent.address ? appSigner() : undefined;
  checkAgentName(agent.name, signer, nameTheySet(where), destination ? nameTheySet(spaceOf(destination)) : undefined);
  if (!agent.address) return { author: agent.name, how: "agent" };
  const person = stated ?? signer ?? nameTheySet(where);
  return { ...(person ? { author: person } : {}), writtenBy: { agent: agent.address, name: agent.name, ...(agent.space ? { space: true as const } : {}) }, how: "agent" };
}

/** Who is writing an entry into `where`, a Thread or a folder that keeps time. */
export function whoIsWriting(stated: string | undefined, where: string, cwd = process.cwd(), terminal = personAtTerminal()): Writer {
  if (agentTheAppNamed() === null) throw new Error(NO_WRITER);
  const agent = agentHere(cwd);
  if (stated && isPersonName(stated, nameTheySet(cwd), nameTheySet(spaceOf(where)), appSigner()) && (agent || !terminal)) {
    throw new Error("Only a person at a terminal can name the person writing. Nothing was written.");
  }
  if (agent) return { ...agentWriter(agent, cwd, stated, where), ...(agent.shown ? { note: agent.shown } : {}) };
  if (stated) return { author: stated, how: "stated" };
  if (!terminal) return { how: "nobody", note: NOBODY_NOTE };
  const person = nameTheySet(spaceOf(where));
  return person ? { author: person, how: "person" } : { how: "nobody", note: UNSIGNED_PERSON_NOTE };
}

/**
 * Who opens a Thread with `threads new`: the Space, when the app says no agent was picked. Anyone else's opening names nobody, as
 * before. Throws where the app can name no writer at all.
 */
export function whoIsOpening(cwd = process.cwd()): { author?: string; writtenBy?: WrittenBy } {
  const named = agentTheAppNamed();
  if (named === null) throw new Error(NO_WRITER);
  if (!named?.space) return {};
  const { author, writtenBy: by } = agentWriter(named, cwd);
  return { ...(author ? { author } : {}), ...(by ? { writtenBy: by } : {}) };
}

/**
 * Every name the caller is asked by, when it does not type them: an agent in its folder by its name and
 * its address; anyone else as the Space's person, `human`. Never the name the person set: until a
 * writer with no name stopped getting it, entries the person did not write carry it. A conversation with no agent reads as the
 * Space's person, as it did before it had a writer of its own; `--as` names the Space.
 */
export function whoIsReading(cwd = process.cwd()): string[] {
  const agent = agentHere(cwd);
  return agent && !agent.space ? [agent.name, ...(agent.address ? [agent.address] : [])] : [SPACE_PERSON];
}

/** The names an entry's writer goes by: the agent `written_by` names, when it names one, else the author. */
export function writerNames(frontmatter: Record<string, unknown>, person?: string): string[] {
  const by = writtenBy(frontmatter);
  if (by) return [...(!ROLE_NAMES.has(nameKey(by.name)) && !isPersonName(by.name, person, typeof frontmatter.author === "string" ? frontmatter.author : undefined) ? [by.name] : []), by.agent];
  if (frontmatter.written_by !== undefined) return [];
  return typeof frontmatter.author === "string" && frontmatter.author ? [frontmatter.author] : [];
}
