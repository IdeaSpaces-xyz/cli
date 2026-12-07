/**
 * What the four verbs (`map`, `look`, `post`, `write`) share on their text route: the person's words,
 * never the words of what keeps the history underneath (protocol `schema/verbs.md`, "The words").
 * `--json` field names are a host's contract and are not renamed here.
 */
import { existsSync } from "node:fs";
import { HOSTED_THREAD_ID, SAID_FORBIDDEN_WORDS } from "@ideaspaces/protocol";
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

export const HOSTED_FORMS = "a hosted Thread by its x_ id, thread:x_… or its link";

const forbidden = new RegExp(`\\b(?:${SAID_FORBIDDEN_WORDS.join("|")})\\b`, "i");

/**
 * A failure's own text, kept when it speaks plainly. When it carries a word of what is underneath,
 * the reader gets `instead`, and the original stays in `--json` for whoever can act on it.
 */
export function plainReason(reason: string, instead: string): string {
  return forbidden.test(reason) ? instead : reason;
}
