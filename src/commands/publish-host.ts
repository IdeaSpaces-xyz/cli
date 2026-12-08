/**
 * `ideaspaces publish --yes --json --token-fd <n>` under `IDEASPACES_AUTH=host`: an app publishes the folder it runs in,
 * on the person's sign-in it passes once on a descriptor. The Desktop's "publish privately".
 *
 * What differs from a terminal publish, and why:
 * - **The sign-in** is only the host's token (`hostedConfig`), never credentials.json or IS_API_KEY.
 * - **`~/.ideaspaces` is left alone**: no registry read or write. A folder is published once it has the canonical origin
 *   for its committed `root_node_id`; publishing it again answers `already` and pushes nothing.
 * - **No Git runs in the folder.** The push, and every read of what would be pushed, go through the scratch transport
 *   (space-transport.ts): a repository made for this call borrows the folder's objects, so nothing in the folder's
 *   config or hooks steers a step. The token leaves this process only as a header for the exact https URL built from
 *   the committed `root_node_id` (the service's new one for a folder that declares none).
 * - **Identity is added, never rewritten**: when the tip's author isn't the person, one empty commit goes on top under the
 *   person's IdeaSpaces identity, so the pre-receive check passes. It reaches the folder only once the push is taken.
 *   Nothing is amended and the folder's `user.*` stays.
 * - **Private**: a new repo is private until it's shared. It goes with its whole history.
 *
 * Every answer is one JSON object on stdout: the result, or `ideaspaces.hosted.error.v1` with a `state` and a `code` an app
 * can word for itself. The terminal's `publish` is unchanged.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { inspectFrontmatterSyntax } from "@ideaspaces/protocol";
import { createRepo, fetchAuthMe, UnauthorizedError, ApiStatusError } from "../auth/api.js";
import { hostedConfig, HostAuthRefusal, type HostedConfig } from "../auth/credentials.js";
import { identityEmail, identityName } from "../auth/identity.js";
import { canonicalRepoUrl, rootNodeIdFromGitUrl } from "../repo-locator.js";
import { rootIdentityOfContracts } from "../root-identity.js";
import { openSpaceTransport, TransportError, type SpaceTransport, type TransportCode } from "../space-transport.js";

/** The server's cap on one file: "blobs over 200,000 bytes rejected". */
export const SIZE_CAP_BYTES = 200_000;

/** Why a host publish stopped. `state` is the hosted verbs' failure set; `code` says which refusal it was. */
export type HostPublishCode =
  | "not_git" | "not_main" | "no_commits" | "identity" | "origin" | "too_large" | "frontmatter" | "no_username"
  | "subscription" | "redirected" | "push_refused" | "signed_out" | "expired" | "offline" | "unavailable" | "not_confirmed";

/** The transport's reasons for not opening a folder, in publish's codes. */
const OPENING: Partial<Record<TransportCode, [HostPublishCode, string]>> = {
  not_git: ["not_git", "invalid_request"],
  unsupported: ["not_git", "invalid_request"],
  not_main: ["not_main", "invalid_request"],
  no_commits: ["no_commits", "invalid_request"],
};

/** The working copy's declaration, read as files, to tell an uncommitted change of identity. */
function worktreeIdentity(cwd: string) {
  const read = (path: string) => { try { return readFileSync(join(cwd, path), "utf8"); } catch { return null; } };
  return rootIdentityOfContracts(read("_agent/agreement.md"), read("_agent/foundation.md"));
}

const answer = (data: unknown) => { process.stdout.write(`${JSON.stringify(data, null, 2)}\n`); return 0; };
const fail = (code: HostPublishCode, state: string, message: string) => {
  process.stdout.write(`${JSON.stringify({ schema: "ideaspaces.hosted.error.v1", error: { state, code, message } }, null, 2)}\n`);
  process.stderr.write(`${message}\n`);
  return 1;
};

export async function publishInHost(cwd: string, flags: { name?: string }): Promise<number> {
  // The Git service is the host's, beside its API: never an IS_GIT_URL override from the environment.
  delete process.env.IS_GIT_URL;
  let config: HostedConfig;
  try { config = hostedConfig("Publishing"); }
  catch (err) { return fail("signed_out", "signed_out", err instanceof HostAuthRefusal ? err.message : "No sign-in was passed."); }

  let transport: SpaceTransport;
  try { transport = openSpaceTransport(cwd); }
  catch (err) {
    if (!(err instanceof TransportError)) throw err;
    const [code, state] = OPENING[err.code] ?? ["unavailable", "unavailable"];
    return fail(code, state, err.message);
  }
  try { return await publishThrough(transport, config, cwd, flags); }
  finally { transport.close(); }
}

async function publishThrough(transport: SpaceTransport, config: HostedConfig, cwd: string, flags: { name?: string }): Promise<number> {
  const committed = transport.identity;
  const working = worktreeIdentity(cwd);
  if (working.rootNodeId !== committed.rootNodeId || working.problem !== committed.problem)
    return fail("identity", "invalid_request", "The root identity declaration has an uncommitted change. Publish sends what's committed; commit or restore the selected _agent entrypoint before publishing.");
  if (committed.problem === "conflict") return fail("identity", "invalid_request", "Agreement and Foundation declare different root identities. Align them before publishing.");
  if (committed.problem === "invalid") return fail("identity", "invalid_request", "Root identity evidence is invalid. Fix the selected contract declaration before publishing.");

  // Already published: the canonical origin for the committed identity. Nothing is pushed here; keeping it current is sync's.
  const origin = transport.originUrl();
  if (origin) {
    const named = rootNodeIdFromGitUrl(origin, config.apiUrl);
    if (named && committed.rootNodeId && named !== committed.rootNodeId)
      return fail("identity", "invalid_request", "Root identity drift: the committed contract entrypoint disagrees with the hosted origin. Refusing to rebind or rekey the Space.");
    if (named) return answer({ status: "already", root_node_id: named, repo_url: canonicalRepoUrl(config.apiUrl, named) });
    return fail("origin", "conflict", "This folder already has a Git origin that isn't its IdeaSpaces home, so it isn't published again.");
  }

  const files = transport.files();
  const big = files.filter((file) => file.bytes > SIZE_CAP_BYTES);
  if (big.length) return fail("too_large", "invalid_request", `${big.length} file${big.length === 1 ? " is" : "s are"} over IdeaSpaces' 200 KB limit: ${big.slice(0, 3).map((o) => o.path).join(", ")}.`);
  const notes = transport.contents(files.filter((file) => file.path.endsWith(".md")).map((file) => file.oid));
  if ([...notes.values()].some((content) => inspectFrontmatterSyntax(content).status === "malformed"))
    return fail("frontmatter", "invalid_request", "Some Notes have frontmatter IdeaSpaces can't read. Fix it, commit, and publish again.");

  let me;
  try { me = await fetchAuthMe(config); }
  catch (err) {
    if (err instanceof UnauthorizedError) return fail("expired", "expired", "The sign-in was refused.");
    return fail("offline", "offline", "IdeaSpaces couldn't be reached.");
  }
  if (!me.username) return fail("no_username", "invalid_request", "This account has no username yet.");

  const committedId = committed.rootNodeId ?? undefined;
  let repo: { repo_id: string | null; root_node_id?: string; name: string } | undefined;
  try {
    repo = await createRepo(config, { name: flags.name?.toString() || basename(cwd), ...(committedId ? { root_node_id: committedId } : {}) }, { statusError: true });
  } catch (err) {
    if (err instanceof ApiStatusError) {
      if (err.status === 402) return fail("subscription", "forbidden", "Publishing needs a publishing plan.");
      if (err.status === 401) return fail("expired", "expired", "The sign-in was refused.");
      // A retry after a push that failed: the repository is there, empty. The push below decides by the token whose it is.
      if (err.status === 409 && committedId) repo = { repo_id: null, root_node_id: committedId, name: flags.name?.toString() || basename(cwd) };
      else if (err.status === 409) return fail("identity", "conflict", "IdeaSpaces already has a repository with this folder's identity.");
      else return fail("unavailable", err.status === 429 ? "rate_limited" : "unavailable", `IdeaSpaces refused to create the repository (${err.status}).`);
    } else return fail("offline", "offline", "IdeaSpaces couldn't be reached.");
  }
  if (!repo?.root_node_id || (committedId && repo.root_node_id !== committedId))
    return fail("identity", "conflict", "IdeaSpaces didn't keep this folder's identity. Nothing was pushed.");

  // The pre-receive check reads the tip's author. Add, never rewrite: the transport puts one empty commit on top under
  // the person, if needed.
  let sent;
  try {
    sent = transport.send({
      signIn: config,
      ...(committedId ? { expect: committedId } : { created: repo.root_node_id }),
      author: { name: identityName({ name: me.name, username: me.username }), email: identityEmail(me.username), message: "Published to IdeaSpaces" },
    });
  } catch (err) {
    if (!(err instanceof TransportError)) throw err;
    if (err.code === "too_large") return fail("too_large", "invalid_request", "A file is over IdeaSpaces' 200 KB limit.");
    if (err.code === "address") return fail("redirected", "invalid_request", err.message);
    return fail("push_refused", "invalid_request", "IdeaSpaces refused the push.");
  }
  // The remote carries no credential: the next push asks the host again.
  transport.setOrigin(sent.url);
  return answer({ status: "published", private: true, with_history: true, root_node_id: repo.root_node_id, repo_id: repo.repo_id, name: repo.name,
    repo_url: canonicalRepoUrl(config.apiUrl, repo.root_node_id), commit_added: sent.commit_added, ...(sent.folder_advanced ? {} : { folder_advanced: false }) });
}
