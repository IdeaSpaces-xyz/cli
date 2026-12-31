/**
 * What the four verbs (`map`, `look`, `post`, `write`) share on their text route: the person's words,
 * never the words of what keeps the history underneath (contract/words.md).
 * `--json` field names are a host's contract and are not renamed here.
 */
import { existsSync } from "node:fs";
import { HOSTED_THREAD_ID } from "@ideaspaces/protocol";
import { SAID_FORBIDDEN_WORDS } from "../said-words.js";
import { isHostedThreadTarget } from "./threads.js";

/** The sentences more than one verb says, in the protocol's words where its table has one. */
export const NO_NAME = "this Space doesn't have the person's name to save it under yet, so tell the person";

const LINK_HOSTS = new Set(["ideaspaces.xyz", "www.ideaspaces.xyz"]);

/**
 * The hosted Thread a target names: its `x_…` id (unless this Space has a folder of that name),
 * `thread:x_…`, or its link `https://ideaspaces.xyz/t/x_…`. Anything else is not one.
 */
export function hostedThreadId(target: string): string | undefined {
  const address = /^thread:(.+)$/.exec(target)?.[1];
  if (address !== undefined) return HOSTED_THREAD_ID.test(address) ? address : undefined;
  if (/^https?:\/\//i.test(target)) {
    let url: URL;
    try { url = new URL(target); } catch { return undefined; }
    const id = /^\/t\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    return url.protocol === "https:" && LINK_HOSTS.has(url.hostname) && id && HOSTED_THREAD_ID.test(id) ? id : undefined;
  }
  // A bare id never shadows what is here: a file or folder of that name is read on this computer.
  return !existsSync(target) && isHostedThreadTarget(target) ? target : undefined;
}

/** A target written as an address on a service, by shape: never a file or folder on this computer. */
export function isAddress(target: string): boolean {
  return /^(?:repo|thread|person|hostname):/i.test(target) || /^[a-z][a-z0-9+.-]*:\/\//i.test(target) || (target === "ideaspaces" && !existsSync(target));
}

export interface HostedRepoTarget { id: string; position: string }

const REPO_ID = /^n_(?:[0-9a-f]{12}|[0-9a-f]{24})$/;
export const REPO_FORMS = "something in a repo by repo:n_… or repo:n_…//<path>";

/**
 * What `repo:n_…` or `repo:n_…//<path>` names on IdeaSpaces: `"unreadable"` for a `repo:` target that is neither,
 * undefined for anything else. A path is only names joined by `/`: with a `.` or `..` part, the address asked of the
 * service would be a different one.
 */
export function hostedRepoTarget(target: string): HostedRepoTarget | "unreadable" | undefined {
  if (!target.startsWith("repo:")) return undefined;
  const at = target.indexOf("//");
  const id = target.slice("repo:".length, at < 0 ? undefined : at);
  const position = at < 0 ? "" : target.slice(at + 2).replace(/\/$/, "");
  if (!REPO_ID.test(id)) return "unreadable";
  if (position && (/[\p{Cc}\\]/u.test(position) || position.split("/").some((part) => !part || part === "." || part === ".."))) return "unreadable";
  return { id, position };
}

/** That address as a person or an agent can paste it after `look`: quoted when a shell would read it as more than one plain word. */
export function repoAddress(id: string, position = ""): string {
  const shown = position.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ");
  const address = `repo:${id}${shown ? `//${shown}` : ""}`;
  return /^[\p{L}\p{N}._/@+:-]+$/u.test(address) ? address : `'${address.replace(/'/g, `'\\''`)}'`;
}

export const HOSTED_FORMS = "a hosted Thread by its x_ id, thread:x_… or its link";

const forbidden = new RegExp(`\\b(?:${SAID_FORBIDDEN_WORDS.join("|")})\\b`, "i");

/**
 * A failure's own text, kept when it speaks plainly. When it carries a word of what is underneath,
 * the reader gets `instead`, and the original stays in `--json` for whoever can act on it.
 */
export function plainReason(reason: string, instead: string): string {
  return forbidden.test(reason) ? instead : reason;
}
