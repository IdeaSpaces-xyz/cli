/**
 * What `sync` and `sync push` ask about the person and their Spaces: who is signed in, and which Space a folder that
 * declares no identity already is. The origin line only suggests which one to ask the service about; nothing is ever
 * sent to an address taken from it.
 */
import { deriveGitBase, deriveWebBase, fetchAuthMe, getSpaceAccess, listPersonShares, listTeamShares, UnauthorizedError, type AuthMeRepo, type AuthMeResponse } from "./auth/api.js";
import { identityEmail, identityName } from "./auth/identity.js";
import { normalizeRepoUrl } from "./git.js";
import { canonicalRepoUrl, repoDisplaySlug, repoKeys, rootNodeIdFromGitUrl } from "./repo-locator.js";
import type { TransportSignIn } from "./space-transport.js";
import { clean, notKnown, NOT_SIGNED_IN, refused, type SyncAnswer, type SyncRequest } from "./sync-answer.js";

export interface Person { me: AuthMeResponse; author: { name: string; email: string } }

export async function person(request: SyncRequest, signIn: TransportSignIn & { host?: true }, name: string): Promise<Person | SyncAnswer> {
  let me: AuthMeResponse;
  try { me = await fetchAuthMe(signIn); }
  catch (error) {
    return error instanceof UnauthorizedError ? refused(request, "not_signed_in", NOT_SIGNED_IN) : notKnown(request, name);
  }
  if (!me.username) return refused(request, "no_username", "Not synced: this account has no username yet, so ask the person to choose one.");
  return { me, author: { name: identityName({ name: me.name, username: me.username }) || me.username, email: identityEmail(me.username) } };
}

export interface HostedAs {
  /** The Space's name, or what the origin calls it when the service lists none. */
  name: string;
  rootNodeId: string | null;
}

/** For a folder with no identity: whether its origin says it is already on IdeaSpaces, and as what. */
export function hostedAs(origin: string | null, me: AuthMeResponse, apiUrl: string): HostedAs | null {
  if (!origin) return null;
  const key = normalizeRepoUrl(origin);
  const gitBase = deriveGitBase(apiUrl, "");
  const matches: AuthMeRepo[] = key ? me.repos.filter((repo) => repoKeys(repo, me, gitBase, apiUrl).includes(key)) : [];
  if (matches.length === 1) return { name: matches[0].name || repoDisplaySlug(matches[0]), rootNodeId: matches[0].root_node_id ?? null };
  const said = clean((origin.replace(/\/+$/, "").split(/[/:]/).pop() ?? "").replace(/\.git$/, ""));
  const canonical = rootNodeIdFromGitUrl(origin, apiUrl);
  if (canonical) return { name: said, rootNodeId: canonical };
  const host = (url: string) => { try { return new URL(url).hostname; } catch { return null; } };
  const ours = [host(gitBase), host(deriveWebBase(apiUrl))];
  const theirs = key ? key.split("/")[0] : null;
  return theirs !== null && ours.includes(theirs) ? { name: said, rootNodeId: null } : null;
}

export function noIdentity(request: SyncRequest, hosted: HostedAs, apiUrl: string): SyncAnswer {
  const again = request === "push" ? "sync push again" : "sync again";
  if (!hosted.rootNodeId)
    return refused(request, "no_identity", `This folder was copied from IdeaSpaces as ${hosted.name}, but doesn't say which one it is, and the service lists none for it to this person. Nothing was sent; ask the person.`);
  return refused(request, "no_identity",
    `This folder is on IdeaSpaces as ${clean(hosted.name)}, but doesn't say so itself. Add \`root_node_id: ${hosted.rootNodeId}\` to its \`_agent/agreement.md\`, save it, and ${again}.`,
    null,
    { item: `repo:${hosted.rootNodeId}`, address: canonicalRepoUrl(apiUrl, hosted.rootNodeId) });
}

export type Standing = "alone" | "public" | "people" | "team" | "company" | "unread";

/**
 * Read a Space back before its first send: private, nobody added, no team, in no company. The send takes the whole
 * history, so only `alone` lets it go; an answer that can't be read, or in another shape, is `unread`.
 *
 * Public reading, people and teams are asked of the service each time. A company placement is seen only where the
 * account's list shows it, and that list can lag a Space just made by about a minute.
 */
export async function standingOf(
  signIn: TransportSignIn & { host?: true },
  { rootNodeId, repoId, userId }: { rootNodeId: string; repoId: string | undefined; userId: number },
): Promise<Standing> {
  try {
    const repo = repoId ?? (await fetchAuthMe(signIn)).repos.find((r) => r.root_node_id === rootNodeId)?.repo_id;
    if (!repo) return "unread";
    const access = await getSpaceAccess(signIn, repo);
    if (access?.read_public === true || access?.copy_public === true || access?.copy_access === "public") return "public";
    if (access?.read_public !== false) return "unread";
    const shares = await listPersonShares(signIn, rootNodeId);
    if (!Array.isArray(shares?.relationships) || !Array.isArray(shares.standings)) return "unread";
    if ([...shares.relationships, ...shares.standings].some((held) => held.user_id !== userId)) return "people";
    const teams = await listTeamShares(signIn, rootNodeId);
    if (!Array.isArray(teams?.relationships)) return "unread";
    if (teams.relationships.length) return "team";
    const listed = (await fetchAuthMe(signIn)).repos.find((r) => r.root_node_id === rootNodeId);
    if (listed?.hostname || listed?.route_kind === "hostname") return "company";
    return "alone";
  } catch {
    return "unread";
  }
}

/** Who can read a repository already, as far as this sign-in can count: `alone` only when every read says so. */
export type SharedWith = { alone: true } | { alone: false; people?: number; teams?: number; public?: true; company?: true };

/**
 * Who would also see a repository's `_agent/` folders if it became a Space (Security, msg_8fc6acd3). The reads are the ones a
 * first send makes (`standingOf`), counted. Person shares are the owner's to read, so a member who can push but doesn't own
 * it gets no count of people: that is unknown, never none, and the repository counts as shared.
 */
export async function sharedWith(
  signIn: TransportSignIn & { host?: true },
  { rootNodeId, repoId, userId }: { rootNodeId: string; repoId: string | undefined; userId: number },
): Promise<SharedWith> {
  const seen: { people?: number; teams?: number; public?: true; company?: true } = {};
  let unknown = false;
  try {
    const access = repoId ? await getSpaceAccess(signIn, repoId) : undefined;
    if (access?.read_public === true || access?.copy_public === true || access?.copy_access === "public") seen.public = true;
    else if (access?.read_public !== false) unknown = true;
  } catch { unknown = true; }
  try {
    const shares = await listPersonShares(signIn, rootNodeId);
    if (!Array.isArray(shares?.relationships) || !Array.isArray(shares.standings)) unknown = true;
    else seen.people = new Set([...shares.relationships, ...shares.standings].map((held) => held.user_id).filter((id) => id !== userId)).size;
  } catch { unknown = true; }
  try {
    const teams = await listTeamShares(signIn, rootNodeId);
    if (!Array.isArray(teams?.relationships)) unknown = true;
    else seen.teams = teams.relationships.length;
  } catch { unknown = true; }
  try {
    const listed = (await fetchAuthMe(signIn)).repos.find((r) => r.root_node_id === rootNodeId);
    if (listed?.hostname || listed?.route_kind === "hostname") seen.company = true;
  } catch { /* a company placement is seen only where the list shows it */ }
  const anyone = !!seen.public || !!seen.company || (seen.people ?? 0) > 0 || (seen.teams ?? 0) > 0;
  return !anyone && !unknown ? { alone: true } : { alone: false, ...seen };
}

/** The handle a change is signed with, from the identity the service gives the person who makes it. */
export const handleOf = (email: string): string | null => {
  const found = /^person:([A-Za-z0-9._-]{1,64})@ideaspaces$/.exec(email)?.[1];
  return found ? `@${found}` : null;
};
