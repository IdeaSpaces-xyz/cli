/**
 * What every `sync` request answers (contract/share-and-sync.md §2.5, §2.6): `said` first, then facts under fixed
 * names, and on a refusal the call that would work. And which repo on this computer a request is about.
 */
import { lstatSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { TransportError } from "./space-transport.js";

export type SyncRequest = "status" | "push" | "pull";

export type InSync = "same" | "newer_here" | "newer_there" | "newer_both" | "only_here";

export type SyncReason =
  | "not_a_repo" | "side_line" | "not_saved" | "no_identity" | "other_space" | "newer_there" | "conversation_numbers"
  | "secrets_found" | "check_failed" | "too_large" | "frontmatter" | "redirected" | "no_subscription" | "no_username"
  | "not_under_name" | "not_signed_in" | "not_known" | "turned_down" | "invalid_field" | "unknown_request" | "unexpected_field"
  | "unfinished_here" | "git_too_old" | "different_history" | "join_failed" | "not_private" | "becomes_space"
  | "not_allowed" | "not_there" | "already_here" | "folder_in_the_way" | "nothing_saved";

export type SyncNext =
  | { verb: "sync"; request: SyncRequest; target?: string }
  | { verb: "write"; history: true }
  | { verb: "look" }
  | { verb: "share" }
  | null;

export interface SyncChange {
  path: string;
  where: "here" | "there" | "both";
  who?: string;
  to_choose?: true;
}

export interface SyncFacts {
  item?: string;
  address?: string;
  /** Whether anyone else can read it now: said only where this call knows. */
  shared?: boolean;
  counts: { sent: number; received: number; not_in_history?: number };
  changes: SyncChange[];
  in_sync?: InSync;
  /** A push: the Space's commits before and after, `<from>..<to>`; nothing before `..` on a first send. */
  range?: string;
  /** A push: this call made the Space. */
  created?: boolean;
  /** A push: the file the identity was written into. */
  identity_written?: string;
  /** How many commits carry conversation numbers (refused or sent), and how many had them taken out. */
  conversation_numbers?: number;
  stripped?: number;
  signatures_dropped?: number;
  /** A push that was taken, but this computer's history couldn't be moved to match. */
  folder_advanced?: false;
  /** For `secrets_found` and `too_large`: the file. */
  path?: string;
  in_past?: boolean;
  limit?: number;
  /** For `check_failed`, why it couldn't run; for `not_private`, what the Space read back as. */
  why?: "timeout" | "error" | "missing" | "public" | "people" | "team" | "company" | "unread";
  where?: string;
  /** A pull: changed files that steer how an agent works, files finished with the version here, and for `to_choose`
   * files where IdeaSpaces's version and the one both started from are. */
  steering?: string[];
  kept_here?: string[];
  versions?: { there: string; before: string };
  /**
   * For `becomes_space`: the Space Map this push adds, and who would also see the repository's `_agent/` folders, as far as this
   * sign-in can count them. A count that couldn't be read is left out: it isn't zero.
   */
  space_map?: string;
  shared_with?: { people?: number; teams?: number; public?: true; company?: true };
  /** For a pull's `not_saved`: how many files are in the way. */
  unsaved?: number;
  /** A pull that made a copy: the folder it is in. For `already_here` and `folder_in_the_way`, the folder asked about. */
  folder?: string;
}

export interface SyncAnswer {
  outcome: "ok" | "refused";
  request: SyncRequest;
  said: string;
  reason_code?: SyncReason;
  next?: SyncNext;
  facts: SyncFacts;
}

const empty = (): SyncFacts => ({ counts: { sent: 0, received: 0 }, changes: [] });

export function ok(request: SyncRequest, said: string, facts: Partial<SyncFacts> = {}): SyncAnswer {
  return { outcome: "ok", request, said, facts: { ...empty(), ...facts } };
}

export function refused(request: SyncRequest, reason_code: SyncReason, said: string, next: SyncNext = null, facts: Partial<SyncFacts> = {}): SyncAnswer {
  return { outcome: "refused", request, reason_code, said, next, facts: { ...empty(), ...facts } };
}

/** Someone else chose this text, so it is one line with nothing hidden in it. */
export const clean = (path: string): string => path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?").slice(0, 240);

export const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? "" : "s"}`;

export const NOT_SIGNED_IN = "Not done: the person isn't signed in to IdeaSpaces here, so ask them to sign in.";

export const notKnown = (request: SyncRequest, name: string): SyncAnswer =>
  refused(request, "not_known", `Not known: IdeaSpaces didn't answer in time, so ${name} may or may not have changed; look at it before trying again.`, { verb: "look" });

/** The scratch transport's reasons, as a sync's. */
export function fromTransport(request: SyncRequest, error: TransportError, name: string, facts: Partial<SyncFacts> = {}): SyncAnswer {
  const not = request === "push" ? "Not sent" : "Not synced";
  const say = (reason: SyncReason, said: string, next: SyncNext = null) => refused(request, reason, said, next, facts);
  switch (error.code) {
    case "not_git": case "unsupported": return say("not_a_repo", `${not}: ${error.message}`);
    case "not_main": return say("side_line", `${not}: this computer has a different version of ${name} open than the one IdeaSpaces keeps, so ask the person which they mean to send.`);
    case "no_commits": return say("not_saved", `${not}: nothing in ${name} is saved yet, so save it first.`, { verb: "write", history: true });
    case "no_identity": case "identity": return say("no_identity", `${not}: ${name} doesn't say clearly which one it is on IdeaSpaces, so ask the person.`);
    case "other_space": return say("other_space", `${not}: ${name} is not the one that was checked, so ask the person.`);
    case "address": return say("redirected", `${not}: ${name} is set to send itself somewhere other than IdeaSpaces, so tell the person.`);
    case "unauthorized": return say("not_signed_in", NOT_SIGNED_IN);
    case "unreachable": return { ...notKnown(request, name), facts: { ...empty(), ...facts } };
    case "newer_there": return say("newer_there", "Not sent: IdeaSpaces has changes that this computer doesn't have yet, and sending never replaces them, so bring them in first, then send.", { verb: "sync", request: "pull" });
    case "too_large": return say("too_large", `Not sent: a file in ${name} is larger than IdeaSpaces takes, so nothing was sent; tell the person which file.`);
    case "git": case "scratch": return say("turned_down", `${not}: ${error.message}`);
    default: return say("turned_down", `${not}: IdeaSpaces turned the ${request === "push" ? "send" : "request"} down without a reason this knows, so nothing was sent; tell the person.`);
  }
}

// ─── Which repo ────────────────────────────────────────────────────

const real = (path: string): string | null => { try { return realpathSync.native(path); } catch { return null; } };

export interface SyncTarget {
  /** The repo's root, by its real path. */
  root: string;
  name: string;
  /** The part asked about, relative to the root with `/`, or "" for the whole repo. */
  within: string;
}

/**
 * The repo a request is about, found by walking up to `.git` and never by asking Git, which would read the folder's
 * settings. `sync` may ask about a part; a send takes the repo's own root.
 */
export function syncTarget(request: SyncRequest, given: string | undefined, cwd = process.cwd()): SyncTarget | SyncAnswer {
  if (given !== undefined && /^(https?:\/\/|repo:|thread:)/i.test(given))
    return refused(request, "invalid_field", "Not done: sync works on something on this computer, and that is an address on IdeaSpaces; look at it there instead.", { verb: "look" });
  const path = real(resolve(cwd, given ?? "."));
  let root: string | null = null;
  for (let at = path; at !== null; at = dirname(at) === at ? null : dirname(at)) {
    if (lstatSync(join(at, ".git"), { throwIfNoEntry: false })) { root = at; break; }
  }
  const name = basename(path ?? resolve(cwd, given ?? "."));
  if (path === null || root === null || [homedir(), userInfo().homedir].map(real).includes(root))
    return refused(request, "not_a_repo", `Not synced: ${name} isn't a repo of its own, so ask the person which one they mean.`);
  const within = relative(root, path).split(sep).join("/");
  if (request !== "status" && given !== undefined && within !== "")
    return refused(request, "not_a_repo", `Not synced: ${name} is a folder inside ${basename(root)}, so ask the person whether they mean ${basename(root)}.`, { verb: "sync", request, target: root });
  return { root, name: basename(root), within: given === undefined ? "" : within };
}

/** `said` first, then one fact per line. */
export function asText({ said, facts }: SyncAnswer): string {
  return [
    said,
    ...facts.changes.map((change) => `  ${change.to_choose ? "to choose" : change.where}  ${change.path}${change.who ? `  ${change.who}` : ""}`),
    ...(facts.path ? [`  file  ${facts.path}`] : []),
    ...(facts.folder ? [`  folder  ${facts.folder}`] : []),
    ...(facts.steering ?? []).map((path) => `  steers a session  ${path}`),
    ...(facts.versions ? [`  IdeaSpaces's versions: ${facts.versions.there}`, `  the versions both started from: ${facts.versions.before}`] : []),
    ...(facts.address ? [`  ${facts.address}`] : []),
  ].join("\n");
}
