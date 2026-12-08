/**
 * The check for sign-ins and keys that runs before anything leaves (contract/share-and-sync.md §2.6).
 *
 * It reads everything a send would add, past included: every commit with its message, every file version, and the name
 * each was met under. **It fails closed.** Only `{ clean: true }` lets a send go on; a find, an error, running past the
 * deadline or no check at all each stop it. What was found is never returned, only where.
 */
import type { Outgoing } from "./space-transport.js";

export const KEY_CHECK_DEADLINE_MS = 120_000;
const BATCH_BYTES = 32 * 1024 * 1024;

const PATTERNS: readonly RegExp[] = [
  // Private keys: PEM, OpenSSH and PGP headers.
  /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/,
  // GitHub tokens.
  /(?:ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{22,}/,
  // IdeaSpaces bearers: API keys and an app's access, refresh and agent tokens.
  /sk_sw_[A-Za-z0-9_-]{20,}/,
  // AWS.
  /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/,
  /aws_secret_access_key["']?[ \t]*[:=][ \t]*["']?[A-Za-z0-9/+]{40}/i,
  // Google.
  /AIza[0-9A-Za-z_-]{35}/,
  /GOCSPX-[A-Za-z0-9_-]{20,}/,
  /ya29\.[0-9A-Za-z_-]{30,}/,
  // Anthropic.
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  // OpenAI: a project key, or `sk-` and 40 or more. Not inside a longer word, so `task-…` is not one.
  /(?<![A-Za-z0-9_-])sk-proj-[A-Za-z0-9_-]{20,}/,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{40,}/,
  // Slack: its tokens carry numbers, which a written placeholder doesn't.
  /xox[abprs]-(?=[A-Za-z0-9-]*[0-9])[A-Za-z0-9-]{10,}/,
  // Stripe live secret and restricted keys.
  /(?<![A-Za-z0-9])(?:sk|rk)_live_[A-Za-z0-9]{16,}/,
];

/**
 * A `.env` line setting a `*_TOKEN`, `*_KEY` (`*_API_KEY` among them), `*_SECRET` or `*_PASSWORD`: an upper-case name at
 * the line's start, no space before `=`. A quoted value is read to its closing quote, so a `#` or a space in a password
 * doesn't hide it.
 */
const ENV_LINE = /^[ \t]*(?:export[ \t]+)?[A-Z][A-Z0-9_]*_(?:TOKEN|KEY|SECRET|PASSWORD)=(?:"([^"\r\n]{8,})|'([^'\r\n]{8,})|([^\s"']{8,}))/gm;

/** A value that names where a secret comes from, or stands in for one, rather than being one. */
function standsIn(value: string): boolean {
  // A call (`os.getenv(`), not just any bracket: a password may hold one.
  return /^(?:[$<{%[]|~\/|\.{1,2}\/|process\.env|os\.environ|import\.meta|[A-Za-z_][\w.]*\()/.test(value)
    || /\.\.\.|…|\*{3}|x{4}|changeme|replace[-_]?me|^your[-_ ]/i.test(value)
    || new Set(value).size === 1;
}

export function holdsSecret(text: string): boolean {
  if (PATTERNS.some((pattern) => pattern.test(text))) return true;
  for (const [, double, single, bare] of text.matchAll(ENV_LINE)) if (!standsIn(double ?? single ?? bare)) return true;
  return false;
}

export type KeyCheckResult =
  | { clean: true }
  /** `path` is null when it is in a change's message. `in_past` when the newest version no longer holds that file as it was. */
  | { clean: false; found: true; path: string | null; oid: string }
  | { clean: false; found: false; why: "timeout" | "error" | "missing" };

export interface KeyCheckInput {
  outgoing: Outgoing;
  read: (oids: string[], timeoutMs?: number) => Map<string, Buffer>;
  deadlineMs?: number;
  now?: () => number;
}

export type KeyCheck = (input: KeyCheckInput) => KeyCheckResult;

/** Both readings of a file: its bytes as they are, and as two-byte text when it holds zero bytes. */
function textsOf(bytes: Buffer): string[] {
  return bytes.includes(0) ? [bytes.toString("latin1"), bytes.toString("utf16le"), bytes.subarray(1).toString("utf16le")] : [bytes.toString("latin1")];
}

export const checkForKeys: KeyCheck = ({ outgoing, read, deadlineMs = KEY_CHECK_DEADLINE_MS, now = Date.now }) => {
  const until = now() + deadlineMs;
  const left = () => until - now();
  try {
    // A file's name leaves too.
    for (const { path, oid } of outgoing.objects) if (path && holdsSecret(path)) return { clean: false, found: true, path, oid };
    // Commits carry messages, blobs content. Trees are names, checked above.
    const wanted = outgoing.objects.filter((object) => object.type !== "tree");
    for (let at = 0; at < wanted.length;) {
      let bytes = 0;
      const batch: typeof wanted = [];
      while (at < wanted.length && (!batch.length || bytes + wanted[at].bytes <= BATCH_BYTES)) {
        bytes += wanted[at].bytes;
        batch.push(wanted[at++]);
      }
      if (left() <= 0) return { clean: false, found: false, why: "timeout" };
      const found = read(batch.map((object) => object.oid), Math.ceil(left()));
      for (const { oid, type, path } of batch) {
        if (left() <= 0) return { clean: false, found: false, why: "timeout" };
        const content = found.get(oid);
        if (content === undefined) return { clean: false, found: false, why: "error" };
        if (textsOf(content).some(holdsSecret)) return { clean: false, found: true, path: type === "blob" ? path : null, oid };
      }
    }
    return { clean: true };
  } catch {
    return { clean: false, found: false, why: left() <= 0 ? "timeout" : "error" };
  }
};
