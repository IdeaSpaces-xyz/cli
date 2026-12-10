/**
 * Bare `sync` in an app: where this computer and IdeaSpaces stand, by file and by who (contract/share-and-sync.md §2.3).
 *
 * It changes nothing. The Space's history is read into the scratch transport's own repository, so the folder gets no
 * object, ref or setting, and no Git runs under the folder's settings.
 */
import { readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { canonicalRepoUrl } from "./repo-locator.js";
import { rootIdentityOfContracts } from "./root-identity.js";
import { openSpaceTransport, TransportError, type SpaceTransport, type TransportSignIn } from "./space-transport.js";
import { clean, count, fromTransport, ok, refused, type SyncAnswer, type SyncChange } from "./sync-answer.js";
import { handleOf, hostedAs, noIdentity, person } from "./sync-space.js";

export interface SyncStatusOptions {
  root: string;
  /** The part asked about, relative to the root, or "" for the whole repo. */
  within?: string;
  signIn: TransportSignIn & { host?: true };
}

/** The files an unfinished join left for the person to choose between. */
function waiting(root: string): Set<string> {
  try {
    const record = JSON.parse(readFileSync(join(root, ".git", "ideaspaces", "join.json"), "utf8")) as { files?: Record<string, unknown> };
    return new Set(Object.keys(record.files ?? {}));
  } catch { return new Set(); }
}

/** What the folder's work tree declares, read as files. */
export function worktreeIdentity(root: string) {
  const read = (path: string) => { try { return readFileSync(join(root, path), "utf8"); } catch { return null; } };
  return rootIdentityOfContracts(read("_agent/agreement.md"), read("_agent/foundation.md"));
}

export async function syncStatus({ root, within = "", signIn }: SyncStatusOptions): Promise<SyncAnswer> {
  const name = basename(realpathSync.native(root));
  let transport: SpaceTransport | undefined;
  try {
    transport = openSpaceTransport(root);
    const unsaved = transport.notSaved();
    const counts = { sent: 0, received: 0, ...(unsaved === null ? {} : { not_in_history: unsaved }) };
    const onlyHere = (facts: object = {}) => ok("status", `${name} is only on this computer, so send it to put it on IdeaSpaces, private, before it can be shared.`, { ...facts, counts, in_sync: "only_here" });

    const { rootNodeId, problem } = transport.identity;
    if (problem) return refused("status", "no_identity", `Not synced: ${name} declares which one it is on IdeaSpaces in a way that can't be read, so ask the person.`);
    const who = await person("status", signIn, name);
    if ("outcome" in who) return who;
    if (!rootNodeId) {
      const hosted = hostedAs(transport.originUrl(), who.me, signIn.apiUrl);
      return hosted ? noIdentity("status", hosted, signIn.apiUrl) : onlyHere();
    }

    const identity = { item: `repo:${rootNodeId}`, address: canonicalRepoUrl(signIn.apiUrl, rootNodeId) };
    let there: string | null;
    try { there = transport.peek({ signIn, expect: rootNodeId }).there; }
    catch (error) {
      if (error instanceof TransportError && error.code === "not_there") return onlyHere();
      throw error;
    }
    if (there === null) return onlyHere(identity);

    const head = transport.head;
    const mine = transport.count(there, head);
    const theirs = transport.count(head, there);
    const state = there === head ? "same" : transport.contains(there, head) ? "newer_here" : transport.contains(head, there) ? "newer_there" : "newer_both";
    const base = state === "same" ? head : transport.mergeBase(head, there);

    const H = transport.tree(head);
    const T = transport.tree(there);
    const B = base === head ? H : base === there ? T : base === null ? new Map<string, string>() : transport.tree(base);
    const byPath = new Map<string, string>();
    const everyone = new Set<string>();
    for (const { email, paths } of theirs ? transport.history(head, there) : []) {
      const handle = handleOf(email);
      if (!handle) continue;
      everyone.add(handle);
      for (const path of paths) if (!byPath.has(path)) byPath.set(path, handle);
    }
    const toChoose = waiting(root);
    const inPart = (path: string) => within === "" || path === within || path.startsWith(`${within}/`);
    const changes: SyncChange[] = [...new Set([...H.keys(), ...T.keys()])]
      .filter((path) => H.get(path) !== T.get(path) && inPart(path))
      .sort()
      .map((path) => {
        const here = H.get(path) !== B.get(path);
        const away = T.get(path) !== B.get(path);
        const where = here && away ? "both" as const : away ? "there" as const : "here" as const;
        const by = where === "here" ? undefined : byPath.get(path);
        return { path: clean(path), where, ...(by ? { who: by } : {}), ...(where === "both" && toChoose.has(path) ? { to_choose: true as const } : {}) };
      });

    const names = [...everyone].join(", ") || "someone else";
    const files = count(changes.length, "file");
    const said = state === "same" ? `${name} is the same on this computer and on IdeaSpaces, so it can be shared as it is.`
      : state === "newer_here" ? `${name} has ${count(mine, "change")} on this computer, in ${files}, that IdeaSpaces doesn't have yet; a share shares it as it is on IdeaSpaces, and sending puts them there too.`
      : state === "newer_there" ? `${name} has ${count(theirs, "change")} on IdeaSpaces, in ${files}, from ${names}, that this computer doesn't have yet; bringing them in leaves the person's own here as they are.`
      : `${name} has ${mine} of the person's changes here and ${theirs} from ${names} on IdeaSpaces; bringing theirs in, then sending, makes the two the same.`;
    return ok("status", said, { ...identity, counts, changes, in_sync: state });
  } catch (error) {
    if (error instanceof TransportError) return fromTransport("status", error, name);
    throw error;
  } finally {
    transport?.close();
  }
}
