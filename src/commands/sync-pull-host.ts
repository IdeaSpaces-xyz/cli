/**
 * `ideaspaces sync pull [<path>] [--expect <root_node_id>] --token-fd <n>` under `IDEASPACES_AUTH=host`: bring in what is new on IdeaSpaces, on
 * the person's sign-in the app passes once on a descriptor. The join itself is sync-pull.ts.
 *
 * Nothing here starts Git: the repo's root is found by walking up to `.git`, since a `git rev-parse` would read the
 * folder's config with this process's environment. By the time Git runs in the folder, the descriptor has been read and
 * closed (host-token-flag.ts), and that Git gets an environment built from nothing.
 */
import { lstatSync, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fetchAuthMe, UnauthorizedError } from "../auth/api.js";
import { hostedConfig } from "../auth/credentials.js";
import { identityEmail, identityName } from "../auth/identity.js";
import { createOutput } from "../output.js";
import { syncPull, type SyncPullAnswer } from "../sync-pull.js";
import type { GlobalFlags } from "../types.js";

type Refusal = NonNullable<SyncPullAnswer["reason_code"]>;

const ROOT_ID = /^n_(?:[0-9a-f]{12}|[0-9a-f]{24})$/;

const refused = (reason_code: Refusal, said: string, next: SyncPullAnswer["next"] = null): SyncPullAnswer =>
  ({ outcome: "refused", request: "pull", reason_code, said, next, facts: { counts: { sent: 0, received: 0, not_in_history: 0 }, changes: [], steering: [] } });

const real = (path: string): string | null => { try { return realpathSync.native(path); } catch { return null; } };

/** The repo a folder is in: the nearest one up from it that holds `.git`. */
function rootOf(folder: string): string | null {
  for (let at = folder; ; at = dirname(at)) {
    if (lstatSync(join(at, ".git"), { throwIfNoEntry: false })) return at;
    if (dirname(at) === at) return null;
  }
}

/** The repo to bring changes into, or why there is none. A path given must be a repo's own root. */
function target(given: string | undefined): string | SyncPullAnswer {
  if (given !== undefined && /^(https?:\/\/|repo:|thread:)/i.test(given))
    return refused("invalid_field", "Not done: sync works on something on this computer, and that is an address on IdeaSpaces; look at it there instead.");
  const folder = real(resolve(given ?? "."));
  const root = folder === null ? null : rootOf(folder);
  const name = basename(folder ?? resolve(given ?? "."));
  const home = [homedir(), userInfo().homedir].map(real);
  if (folder === null || root === null || home.includes(root))
    return refused("not_a_repo", `Not brought in: ${name} isn't a repo of its own, so ask the person which one they mean.`);
  if (given !== undefined && root !== folder)
    return refused("not_a_repo", `Not brought in: ${name} is a folder inside ${basename(root)}, so ask the person whether they mean ${basename(root)}.`, { verb: "sync", request: "pull" });
  return root;
}

/** `expect` is the repo the app's yes names: a folder that says it is another by the time this runs is refused. */
async function pull(args: string[], expect: string | boolean | undefined): Promise<SyncPullAnswer> {
  // Never run without the check that was asked for.
  if (expect !== undefined && !(typeof expect === "string" && ROOT_ID.test(expect)))
    return refused("invalid_field", "Not done: --expect takes the root id of the repo that was checked.");
  if (args.length > 1) return refused("invalid_field", "Not done: sync pull takes one folder, so name only that one.");
  const root = target(args[0]);
  if (typeof root !== "string") return root;
  // Without the app's token this refuses, as every remote command does.
  const signIn = hostedConfig("Bringing changes in");
  let me;
  try { me = await fetchAuthMe(signIn); }
  catch (error) {
    return error instanceof UnauthorizedError
      ? refused("not_signed_in", "Not done: the person isn't signed in to IdeaSpaces here, so ask them to sign in.")
      : refused("not_known", "Not brought in: IdeaSpaces didn't answer, so try again.", { verb: "sync", request: "pull" });
  }
  if (!me.username) return refused("no_username", "Not brought in: this account has no username yet, so ask the person to choose one.");
  const author = { name: identityName({ name: me.name, username: me.username }) || me.username, email: identityEmail(me.username) };
  return syncPull({ root, signIn, author, ...(typeof expect === "string" ? { expect } : {}) });
}

/** `said` first, then one fact per line. */
function asText({ said, facts }: SyncPullAnswer): string {
  return [
    said,
    ...facts.changes.map((change) => `  ${change.to_choose ? "to choose" : change.where}  ${change.path}${change.who ? `  ${change.who}` : ""}`),
    ...facts.steering.map((path) => `  steers a session  ${path}`),
    ...(facts.versions ? [`  IdeaSpaces's versions: ${facts.versions.there}`, `  the versions both started from: ${facts.versions.before}`] : []),
  ].join("\n");
}

export async function syncPullInHost(args: string[], flags: Record<string, string | boolean>, global: GlobalFlags): Promise<number> {
  const output = createOutput(global);
  const answer = await pull(args, flags.expect);
  const ok = answer.outcome === "ok";
  if (global.json || ok) output.result(answer, asText(answer));
  if (!ok) output.error(answer.said);
  return ok ? 0 : 1;
}
