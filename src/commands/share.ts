/**
 * `ideaspaces share` — manage who can use a repo, and whether it is public.
 *
 * The product surface is recipient-shaped: `person`, `team`, `list`, `remove`,
 * `resend`, `history`, and `visibility`. People and teams receive one exact level, Explore, Copy or
 * Collaborate (served as explore/fork/collaborate); public visibility means anonymous view plus bounded history-free local
 * Fork, never Git history, clone, push, or an anonymous hosted owner. Internal
 * user, organization, Grant, and repository ids stay behind the command.
 *
 * All owner-gated on the backend (403 otherwise). `--json` everywhere.
 */

import { readBoolean } from "../argv.js";
import {
  addPersonShare,
  ApiStatusError,
  apiErrorDetail,
  deriveWebBase,
  describeShareRefusal,
  fetchAuthMe,
  removePersonShare,
  revokePersonShareInvite,
  resendPersonShareInvite,
  setPersonShareHistory,
  listPersonShares,
  listPersonShareInvites,
  listEligibleTeamAudiences,
  listTeamShares,
  setTeamShare,
  removeTeamShare,
  getSpaceAccess,
  getNodePublicAccess,
  listNodeGrants,
  listNodeGrantEvents,
  fetchContentTree,
  setSpaceAccess,
  UnauthorizedError,
  type ShareGrade,
  type ShareCapability,
  type PersonShareAddResult,
  type PersonShareStanding,
  type NodeGrant,
  type NodeGrantEvent,
  type NodePublicAccessResponse,
  type SpaceAccessResponse,
} from "../auth/api.js";
import { shareDoor } from "./share-door.js";
import { loadConfig, type LoadedConfig } from "../auth/credentials.js";
import { resolveSpaceBinding } from "../auth/resolve-space.js";
import { repoRoot } from "../git.js";
import { parseRepoLocator } from "../repo-locator.js";
import { createOutput, type Output } from "../output.js";
import { personUndo, removeCommand, standingsOrUndefined, teamUndo, undoText, type ShareUndo } from "../share-undo.js";
import type { CommandDef, GlobalFlags } from "../types.js";
import { quoted, remoteLine } from "./hosted-threads.js";
import { NODE_ID } from "./thread-flags.js";
import { INVALID_GRADE, parseShareGrade, SHARE_GRADE_FLAG, SHARE_GRADE_HELP, shareGradeLabel } from "../share-grades.js";

type Flags = Record<string, string | boolean>;

const USAGE =
  "ideaspaces share <status|log|person|team|list|remove|resend|history|visibility|door> …";

/**
 * The grades a Space is shared at, one per invitation, by the words a person reads:
 *
 *   explore      Explore: see it as it is now
 *   fork         Copy: take their own copy to change
 *   collaborate  Collaborate: change it together; including history also enables Git
 */

const COLLABORATE_HISTORY_WARNING =
  "Including version history gives them a Git clone with the full history. A downloaded clone cannot be withdrawn.";

/** A team at Collaborate always gets the past: the service gives it with the right to change, and has no way to leave it out. */
const TEAM_COLLABORATE_WARNING =
  "At Collaborate, everyone in the team, now or later, gets every earlier version too. A full copy they take cannot be withdrawn.";

/** The session, or null after saying so. Recipient-shaped verbs have no repo id. */
function requireConfig(output: Output) {
  const config = loadConfig();
  if (!config) {
    output.error("Not logged in. Run `ideaspaces login`.");
    return null;
  }
  return config;
}

function flagStr(flags: Flags, key: string): string | undefined {
  return typeof flags[key] === "string" ? (flags[key] as string) : undefined;
}

/**
 * `--history` on a share: absent is off, bare is on, a word has to say which (argv.ts `readBoolean`). History can't
 * be taken back, so null for any other word, which is refused.
 */
function historyChoice(flags: Flags, output: Output): boolean | null {
  const history = flags.history === undefined ? false : readBoolean(flags.history);
  if (history === null) output.error("--history takes on or off (alone it means on). Nothing was shared.");
  return history;
}

/** The repo to act on. `--space` is the pre-rename spelling, still accepted. */
function repoFlag(flags: Flags): string | undefined {
  return flagStr(flags, "repo") ?? flagStr(flags, "space");
}

function parseGrade(flags: Flags, output: Output): ShareGrade | null {
  const grade = parseShareGrade(flagStr(flags, "grade") ?? "explore");
  if (!grade) {
    output.error(INVALID_GRADE);
    return null;
  }
  return grade;
}

/**
 * Existing-share management still accepts an email. New shares refuse it
 * before this parser is called. IdeaSpaces sends no
 * invitation emails, and asking for one (`invite_if_no_match`) is the one thing
 * the service refuses with an email.
 */
function personSelector(value: string):
  | { username: string; invite_if_no_match: false }
  | { email: string; invite_if_no_match: false }
  | null {
  if (value.startsWith("@") && value.length > 1 && !value.slice(1).includes("@")) {
    return { username: value.slice(1), invite_if_no_match: false };
  }
  if (value.includes("@") && !value.startsWith("@")) {
    return { email: value, invite_if_no_match: false };
  }
  return null;
}

function standingForSelector(
  standings: PersonShareStanding[],
  selector: Exclude<ReturnType<typeof personSelector>, null>,
): PersonShareStanding | undefined {
  const needle = ("username" in selector ? selector.username : selector.email).toLowerCase();
  return standings.find((standing) =>
    "username" in selector
      ? standing.username?.toLowerCase() === needle
      : standing.email?.toLowerCase() === needle,
  );
}

function rejectLegacyShare(sub: string, output: Output): number {
  const replacements: Record<string, string> = {
    access: "Use `ideaspaces share list` to inspect access.",
    "set-access": "Use `ideaspaces share visibility public|private`.",
    members: "Use `ideaspaces share list`.",
    invites: "Use `ideaspaces share list`.",
    "legacy-invite": `Use \`ideaspaces share person <@handle> --grade ${SHARE_GRADE_FLAG}\`.`,
    revoke: "Use `ideaspaces share remove <email>`.",
    invite: `Use \`ideaspaces share person <@handle> --grade ${SHARE_GRADE_FLAG}\`.`,
    people: "Use `ideaspaces share list`.",
    unshare: "Use `ideaspaces share remove <email|@handle|team:hostname>`.",
  };
  output.error(`The legacy \`share ${sub}\` command was removed. ${replacements[sub]}`);
  return 1;
}

/** Said once above the people of `share list`, when a name is printed there. */
const PEOPLE_NAMES_NOTE = "Names in quotes are other people's own words.";

/** A person where `share` prints one: the name they chose on one line, in quotes; without one, their address or number. */
function personText(person: Pick<PersonShareStanding, "user_id" | "name" | "username" | "email">): string {
  const name = remoteLine(person.name, 60) || remoteLine(person.username, 60);
  return name ? quoted(name) : remoteLine(person.email, 254) || `user ${person.user_id}`;
}

/** Derive a product grade only from an exact direct bundle. */
function personStandingGrade(standing: PersonShareStanding): ShareGrade | null {
  const direct = new Set(standing.direct_capabilities);
  const hasContent = direct.has("read") || direct.has("write");
  const hasCopy = direct.has("space_copy");
  const hasFetch = direct.has("git_fetch");
  const hasPush = direct.has("git_push");
  // Current Collaborate stores edit + snapshot copy, with either both Git
  // rights or neither. Keep reading older content + Git bundles below; a
  // partial Git bundle remains custom access, not an inferred grade.
  if (direct.has("write") && hasCopy && hasFetch === hasPush) return "collaborate";
  if (hasContent && hasCopy && !hasFetch && !hasPush) return "fork";
  if (hasContent && !hasCopy && hasFetch && hasPush) return "collaborate";
  if (hasContent && !hasCopy && !hasFetch && !hasPush) return "explore";
  return null;
}

function invitationDeliverySummary(invite: {
  delivery_status: "unknown" | "sending" | "sent" | "failed";
  delivery_error?: string | null;
  can_resend: boolean;
  resend_retry_after_seconds?: number | null;
}): string {
  if (invite.delivery_status === "sent") return "";
  if (invite.delivery_status === "sending") return "; delivery in progress";
  const why = remoteLine(invite.delivery_error);
  const state = invite.delivery_status === "failed"
    ? `; delivery failed${why ? ` (${why})` : ""}`
    : "; delivery status unknown";
  if (invite.can_resend) return `${state}; resend available`;
  const wait = invite.resend_retry_after_seconds;
  return wait && wait > 0 ? `${state}; resend in ${wait}s` : state;
}

function capabilitySummary(capabilities: ShareCapability[]): string {
  const labels: Record<ShareCapability, string> = {
    read: "view",
    write: "edit",
    history: "history",
    space_copy: "copy",
    git_fetch: "clone",
    git_push: "push",
  };
  return capabilities.map((capability) => labels[capability]).join(", ");
}

/**
 * The Content target to share: an explicit repo URL, or the clone you are in.
 *
 * Resolution reuses the binding ladder, so a clone whose registry record
 * predates root node ids still resolves — from its own origin, or from the
 * account. Without that, "share what I am standing in" would work only for
 * clones made recently enough.
 */
async function resolveTarget(
  repoUrl: string | undefined,
  config: LoadedConfig,
  output: Output,
): Promise<string | null> {
  if (repoUrl) {
    try {
      return parseRepoLocator(repoUrl, config.apiUrl).rootNodeId;
    } catch (err) {
      output.error(err instanceof Error ? err.message : String(err));
      return null;
    }
  }
  let root: string;
  try {
    root = repoRoot();
  } catch {
    output.error(
      "Not inside a repository. Run this from a clone, or name one: --repo <url>",
    );
    return null;
  }
  const binding = await resolveSpaceBinding(root, config);
  if ("rootNodeId" in binding) return binding.rootNodeId;
  output.error(
    binding.failure === "unpublished"
      ? "This is a local fork that isn't published. Publish it before sharing."
      : binding.failure === "local-only"
        ? "This repo isn't on IdeaSpaces yet. Publish it before sharing."
        : binding.failure === "identity-dirty"
        ? "The root identity declaration has an uncommitted change. Commit or restore the selected _agent entrypoint before sharing."
        : binding.failure === "identity-drift"
          ? "This folder's files name a different repo than its remote or its saved link. Nothing was changed. Fix that first."
          : binding.failure === "identity-ambiguous"
            ? "This folder's remote and its saved link name different repos. Fix the link before sharing."
            : binding.failure === "identity-entrypoint-conflict"
              ? "Agreement and Foundation declare different root identities. Align them before sharing."
              : binding.failure === "identity-invalid"
                ? "Couldn't tell which repo this is from its Agreement. Check the Agreement, then share."
              : binding.failure === "unreachable"
                ? "Couldn't reach IdeaSpaces to work out which repo this is. Try again when you're back online."
                : binding.failure === "ambiguous"
                  ? "This clone's origin matches more than one of your repositories. Name one: --repo <url>"
                  : "Could not tell which repository this clone belongs to. Name one: --repo <url>",
  );
  return null;
}

/** What happened, in the words the person sharing needs. */
function describeShare(res: PersonShareAddResult, spaceLink?: string): string {
  // Straight from username to the *invite's* email skipped the relationship's
  // own address, so anyone without a username became "them" — and
  // "them's account cannot receive access" with it.
  const who =
    res.relationship?.username ??
    res.relationship?.email ??
    res.pending_invite?.invited_email ??
    "them";
  const history = res.share_history ? ", with the trail" : "";
  // `where` is a route, not a URL — label it, or it reads as stray output.
  const where = res.recipient_route ? `\nThey reach it at ${res.recipient_route}` : "";
  switch (res.status) {
    case "added":
      return `Shared with ${who} at ${shareGradeLabel(res.grade)}${history}.${where}`;
    case "invited":
      return `No account yet — invited ${who} at ${shareGradeLabel(res.grade)}${history}.\nThey get access when they accept.`;
    case "already_pending":
      return `Already invited ${who}; that invitation still stands.`;
    case "already_direct":
      // Not an error, and not a no-op worth hiding: they hold this already, by
      // a relationship someone granted before.
      return `${who} already has direct access here. Nothing changed.`;
    case "self":
      return "That's your own address. You already have this repo.";
    case "no_match":
      return (
        "No IdeaSpaces account has that address, so nothing was shared. IdeaSpaces sends no invitation emails: " +
        "share with their @handle once they have an account" +
        (spaceLink ? `, or send them the repo's link and they can ask for access:\n${spaceLink}` : ".")
      );
    case "recipient_unavailable":
      return `${who}'s account cannot receive access right now.`;
    default:
      return `${res.status}: ${who}`;
  }
}

/**
 * A service refusal in the service's own words, with the link it sent, instead
 * of the raw `POST /path → 409: {...}` line. Any other error keeps its message,
 * which already says where it happened.
 */
function refusalText(err: unknown): string {
  return err instanceof Error && /^[A-Z]+ \/\S* → \d{3}: /.test(err.message) ? apiErrorDetail(err) : errorText(err);
}

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

async function repoIdForRoot(config: LoadedConfig, rootNodeId: string): Promise<string> {
  const me = await fetchAuthMe(config);
  const matches = me.repos.filter((repo) => repo.root_node_id === rootNodeId);
  if (matches.length === 1) return matches[0].repo_id;
  if (matches.length > 1) {
    throw new Error("This folder matches more than one of your repos. Re-link it before changing who can see it.");
  }
  throw new Error("This isn't a repo you manage, so who can see it can't be changed here.");
}

function describeTeamShareRefusal(err: unknown): string | null {
  const message = errorText(err);
  if (message.includes("active_team_membership_required")) {
    return "You must be an active member of that registered team to share with it.";
  }
  if (message.includes("git_authority_not_established")) {
    return "Collaborate isn't available for this repo yet. Choose Explore or Copy.";
  }
  if (message.includes("root_governance_unestablished")) {
    return "Team sharing isn't available for this repo yet.";
  }
  if (message.includes("organization_unregistered") || message.includes("organization_invalid")) {
    return "That team is not available for sharing.";
  }
  return null;
}

async function shareWithPerson(
  rest: string[],
  flags: Flags,
  output: Output,
): Promise<number> {
  const who = rest[0];
  if (!who || rest.length !== 1) {
    output.error(
      `Usage: ideaspaces share person <@handle> [--grade ${SHARE_GRADE_FLAG}] [--history [on|off]] [--repo <url>]`,
    );
    return 1;
  }
  // Stop before loading a sign-in or resolving a target; no address leaves this process.
  if (who.includes("@") && (!who.startsWith("@") || who.slice(1).includes("@"))) {
    output.result(
      { status: "refused", reason: "email_not_supported", sent: false,
        next: { command: "ideaspaces share person", recipient: "<@handle>" } },
      "Sharing by email is unavailable; use their @handle instead.",
    );
    return 1;
  }
  const selector = personSelector(who);
  if (!selector || !("username" in selector)) {
    output.error("Use their @handle to share with them.");
    return 1;
  }
  const grade = parseGrade(flags, output);
  if (!grade) return 1;
  const history = historyChoice(flags, output);
  if (history === null) return 1;
  // Said no to history, and asked for the grade that carries it: neither is guessed.
  if (grade === "collaborate" && flags.history !== undefined && !history) {
    output.error("Collaborate includes version history, so it can't be shared with history off. Choose Explore or Copy. Nothing was shared.");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;
  if (grade === "collaborate" && history) {
    // Always disclose before the write, including --quiet/--json. JSON stdout
    // stays the server response, and today's server needs no new request field.
    output.error(COLLABORATE_HISTORY_WARNING);
  }
  // A grade is set, not added, so what they hold now is read before it changes.
  const before = await standingsOrUndefined(config, target);
  const result = await addPersonShare(config, target, {
    ...selector,
    grade,
    share_history: history,
  });
  // "added" is any change, a higher or a lower grade included; the other answers changed nothing.
  const handle = result.relationship?.username ?? selector.username;
  const undo: ShareUndo = result.status === "added" ? personUndo(config, target, { userId: result.relationship?.user_id, handle }, before)
    : result.status === "invited" ? removeCommand(config, target, result.pending_invite?.invited_email ?? `@${handle}`)
    : { undo: [] };
  output.result({ ...result, ...undo }, describeShare(result, `${deriveWebBase(config.apiUrl)}/repos/${target}`) + undoText(undo));
  return 0;
}

async function shareWithTeam(
  rest: string[],
  flags: Flags,
  output: Output,
): Promise<number> {
  const hostname = rest[0]?.replace(/^team:/i, "").toLowerCase();
  if (!hostname || rest.length !== 1) {
    output.error(
      `Usage: ideaspaces share team <hostname> [--grade ${SHARE_GRADE_FLAG}] [--repo <url>]`,
    );
    return 1;
  }
  const history = historyChoice(flags, output);
  if (history === null) return 1;
  if (history) {
    output.error("A team gets every earlier version at Collaborate, and never at Explore or Copy. Leave out --history. Nothing was shared.");
    return 1;
  }
  const grade = parseGrade(flags, output);
  if (!grade) return 1;
  // As for a person: said no to history, and asked for the grade that carries it.
  if (grade === "collaborate" && flags.history !== undefined) {
    output.error("At Collaborate a team always gets every earlier version, so it can't be shared with history off. Choose Explore or Copy. Nothing was shared.");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;

  const audiences = await listEligibleTeamAudiences(config);
  const matches = audiences.filter((audience) => audience.hostname.toLowerCase() === hostname);
  if (matches.length !== 1) {
    const available = audiences.map((audience) => audience.hostname).sort();
    output.error(
      matches.length > 1
        ? `More than one registered team matches ${hostname}.`
        : `No registered team you belong to matches ${hostname}.` +
            (available.length ? `\nAvailable teams: ${available.join(", ")}` : ""),
    );
    return 1;
  }

  // Said before the write, and on stderr, so --json and --quiet carry it too.
  if (grade === "collaborate") output.error(TEAM_COLLABORATE_WARNING);
  // Read what the team holds before changing it: an earlier grade is restored, not removed.
  const before = await listTeamShares(config, target).then(
    (collection) => collection.relationships.find((row) => row.org_node_id === matches[0].org_node_id) ?? null,
    () => undefined,
  );
  const result = await setTeamShare(config, target, matches[0].org_node_id, grade);
  const unchanged = result.status === "already_shared";
  const undo: ShareUndo = unchanged ? { undo: [] } : teamUndo(config, target, hostname, before);
  output.result(
    { ...result, ...undo },
    (unchanged
      ? `${hostname} already has ${shareGradeLabel(grade)} access.`
      : `${hostname}'s access is now ${shareGradeLabel(grade)}${grade === "collaborate" ? ", with every earlier version" : ""}.`) + undoText(undo),
  );
  return 0;
}

async function listProductAccess(rest: string[], flags: Flags, output: Output): Promise<number> {
  if (rest.length) {
    output.error("Usage: ideaspaces share list [--repo <url>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;

  const [peopleResult, invitesResult, teamsResult, visibilityResult] = await Promise.allSettled([
    listPersonShares(config, target),
    listPersonShareInvites(config, target),
    listTeamShares(config, target),
    repoIdForRoot(config, target).then((repoId) => getSpaceAccess(config, repoId)),
  ]);
  if (
    peopleResult.status === "rejected" &&
    teamsResult.status === "rejected" &&
    visibilityResult.status === "rejected"
  ) {
    throw peopleResult.reason;
  }

  const people = peopleResult.status === "fulfilled" ? peopleResult.value : null;
  const invites = invitesResult.status === "fulfilled" ? invitesResult.value.invites : [];
  const teams = teamsResult.status === "fulfilled" ? teamsResult.value : null;
  const visibility = visibilityResult.status === "fulfilled" ? visibilityResult.value : null;
  const unavailable = {
    people: peopleResult.status === "rejected" ? errorText(peopleResult.reason) : null,
    invitations: invitesResult.status === "rejected" ? errorText(invitesResult.reason) : null,
    teams: teamsResult.status === "rejected" ? errorText(teamsResult.reason) : null,
    visibility: visibilityResult.status === "rejected" ? errorText(visibilityResult.reason) : null,
  };

  const lines: string[] = ["Visibility"];
  if (!visibility) {
    lines.push("  unavailable");
  } else if (visibility.read_public && visibility.copy_access === "public") {
    lines.push("  public — anyone can read and copy it; sharing a copy requires sign-in");
  } else if (!visibility.read_public && visibility.copy_access === "owner") {
    lines.push("  private");
  } else {
    lines.push(
      `  custom compatibility policy — read ${visibility.read_public ? "public" : "private"}, copy ${visibility.copy_access}`,
    );
  }

  lines.push("", "People");
  const standings = people?.standings ?? [];
  if (!people) lines.push("  accepted access unavailable");
  if (standings.some((standing) => personText(standing).startsWith("“"))) lines.push(PEOPLE_NAMES_NOTE);
  for (const standing of standings) {
    const grade = personStandingGrade(standing);
    const history = standing.direct_capabilities.includes("history") ? " + history" : "";
    const direct = grade ? shareGradeLabel(grade) : (capabilitySummary(standing.direct_capabilities) || "no exact direct grade");
    const effectiveOnly = standing.effective_capabilities.filter(
      (capability) => !standing.direct_capabilities.includes(capability),
    );
    lines.push(
      `  ${personText(standing).padEnd(24)} ${direct}${history}` +
        (effectiveOnly.length ? `; also ${capabilitySummary(effectiveOnly)} through another path` : ""),
    );
  }
  for (const invite of invites) {
    lines.push(
      `  ${remoteLine(invite.invited_email, 254).padEnd(24)} invited (${shareGradeLabel(invite.grade)}${invite.share_history ? " + history" : ""})` +
        invitationDeliverySummary(invite),
    );
  }
  if (invitesResult.status === "rejected") lines.push("  pending invitations unavailable");
  if (people && !standings.length && invitesResult.status === "fulfilled" && !invites.length) {
    lines.push("  none");
  }
  if (people && !people.actions.can_add && people.actions.add_blocked_reason) {
    lines.push(`  You cannot add people here: ${remoteLine(people.actions.add_blocked_reason)}`);
  }
  if (people && !people.actions.can_manage_existing && people.actions.manage_blocked_reason) {
    lines.push(`  You cannot change who has it: ${remoteLine(people.actions.manage_blocked_reason)}`);
  }

  lines.push("", "Teams");
  if (!teams) {
    lines.push("  unavailable");
  } else if (!teams.relationships.length) {
    lines.push("  none");
  } else {
    for (const team of teams.relationships) {
      lines.push(
        `  ${(remoteLine(team.hostname, 253) || "unavailable team").padEnd(24)} ${team.grade ? shareGradeLabel(team.grade) : (capabilitySummary(team.direct_capabilities) || "no exact grade")}`,
      );
    }
  }

  output.result(
    {
      target_node_id: target,
      visibility,
      people,
      pending_invites: invites,
      teams,
      unavailable,
    },
    lines.join("\n"),
  );
  return 0;
}

/** Recursively read the hosted Content tree: an outline omits directory identity rows. */
async function accessTargets(config: LoadedConfig, root: string): Promise<Array<{ path: string; node_id: string }>> {
  const queue = [""];
  const targets: Array<{ path: string; node_id: string }> = [];
  const seen = new Set<string>([root]);
  while (queue.length) {
    // Each directory response is a full depth-one tree, not a paginated list.
    // This client-side crawl is a stopgap until a server aggregate exists.
    // Bound concurrent walks as well as the per-node access calls below.
    const trees = await Promise.all(queue.splice(0, 8).map(async (path) => {
      try { return await fetchContentTree(config, root, path); }
      catch (err) {
        if (err instanceof UnauthorizedError) throw err;
        throw new Error(`Cannot inspect hosted tree at ${path || "/"}: ${errorText(err)}`, { cause: err });
      }
    }));
    for (const tree of trees) for (const child of tree.children) {
      if (!child.node_id) {
        throw new Error(`Cannot inspect access at ${child.path}: the hosted path has no Node identity yet. Try again after indexing completes.`);
      }
      // One identity is inspected once even if the tree aliases it at another path.
      if (!seen.has(child.node_id)) {
        seen.add(child.node_id);
        targets.push({ path: child.path, node_id: child.node_id });
        if (child.type === "dir") queue.push(child.path);
      }
    }
  }
  return targets;
}

function differsFromRoot(public_access: NodePublicAccessResponse, grants: NodeGrant[], root: SpaceAccessResponse): boolean {
  // Show direct grants even when the current public bit matches the root: an
  // override is important to see before somebody widens the Space later.
  return public_access.effective_read_public !== root.read_public ||
    public_access.read_public !== root.read_public || grants.length > 0 ||
    Object.entries(public_access.effective_publication_policy).some(([key, value]) =>
      value !== root.effective_publication_policy[key as keyof typeof root.effective_publication_policy] ||
      public_access.publication_policy[key as keyof typeof public_access.publication_policy] !==
        root.publication_policy[key as keyof typeof root.publication_policy]);
}

async function accessStatus(rest: string[], flags: Flags, output: Output): Promise<number> {
  if (rest.length > 1 || (rest.length && repoFlag(flags))) {
    output.error("Usage: ideaspaces share status [<repo-url>|--repo <url>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(rest[0] ?? repoFlag(flags), config, output);
  if (!target) return 1;
  const repoId = await repoIdForRoot(config, target);
  const [visibility, people, teams, invites, rootGrants] = await Promise.all([
    getSpaceAccess(config, repoId), listPersonShares(config, target),
    listTeamShares(config, target), listPersonShareInvites(config, target),
    listNodeGrants(config, repoId, target),
  ]);
  output.log("Checking who can open each path; large repos may take a while…");
  const targets = await accessTargets(config, target);
  // Bound in-flight calls, not coverage. An inaccessible path is an error,
  // never a silently missing private/public item in an agent's answer.
  const paths: Array<{ path: string; node_id: string; public_access: NodePublicAccessResponse; grants: NodeGrant[] }> = [];
  output.progress(`Scanning ${targets.length} paths for access and grants…`);
  for (let i = 0; i < targets.length; i += 8) {
    const batch = await Promise.all(targets.slice(i, i + 8).map(async ({ path, node_id }) => {
      try {
        const [public_access, grants] = await Promise.all([
          getNodePublicAccess(config, repoId, node_id), listNodeGrants(config, repoId, node_id),
        ]);
        return { path, node_id, public_access, grants };
      } catch (err) {
        if (err instanceof UnauthorizedError) throw err;
        throw new Error(`Cannot inspect access at ${path}: ${errorText(err)}`, { cause: err });
      }
    }));
    paths.push(...batch);
    output.progress(`Scanned ${paths.length}/${targets.length} paths…`);
  }
  const exceptions = paths.filter(({ public_access, grants }) => differsFromRoot(public_access, grants, visibility));
  const result = {
    repo_id: repoId, root_node_id: target,
    visibility: visibility.read_public ? "public" : "private",
    root: { access: visibility, grants: rootGrants },
    paths: exceptions, paths_scanned: paths.length,
    people, teams, pending_invites: invites.invites,
  };
  output.result(result,
    `${result.visibility} — ${exceptions.length} path${exceptions.length === 1 ? "" : "s"} with distinct access or policy (${paths.length} checked).\n` +
    `People: ${people.standings.length}; teams: ${teams.relationships.length}; root grants: ${rootGrants.length}.` +
    (exceptions.length ? "\n" + exceptions.map(({ path, public_access, grants }) =>
      `${path}  ${public_access.effective_read_public ? "public" : "private"}  grants:${grants.length}` +
      `  policy:${JSON.stringify(public_access.publication_policy)}` +
      `  effective:${JSON.stringify(public_access.effective_publication_policy)}`).join("\n") : "") +
    "\nUse --json for exact grants and signals.");
  return 0;
}

/** One event is one row. Who did it and who got it are ids, so they stand without quotes. */
function eventRow(event: NodeGrantEvent): string {
  const [at, by, action, grantee, capability, source] = [event.at, event.by, event.action, event.grantee, event.capability, event.source].map((value) => remoteLine(value));
  return `${at}  ${by}  ${action} ${grantee} ${capability} (${source})`;
}

async function accessLog(rest: string[], flags: Flags, output: Output): Promise<number> {
  if (rest.length > 1 || (rest.length && repoFlag(flags))) {
    output.error("Usage: ideaspaces share log [<repo-url>|--repo <url>] [--node <node-id>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const root = await resolveTarget(rest[0] ?? repoFlag(flags), config, output);
  if (!root) return 1;
  const nodeId = flagStr(flags, "node") ?? root;
  if (!NODE_ID.test(nodeId)) {
    output.error(`Invalid Node id: ${nodeId}. Use an n_… id from this repo (for example, from share status --json).`);
    return 1;
  }
  const repoId = await repoIdForRoot(config, root);
  const events = await listNodeGrantEvents(config, repoId, nodeId);
  output.result(
    { repo_id: repoId, node_id: nodeId, scope: "node_grants_only", complete_repo_log: false, events },
    `Grant events for ${nodeId} only (not a repo-wide log; publication and ownership changes absent).\n` +
      (events.length ? events.map(eventRow).join("\n") : `No grant events for ${nodeId}.`),
  );
  return 0;
}

async function removeProductAccess(
  rest: string[],
  flags: Flags,
  output: Output,
): Promise<number> {
  const who = rest[0];
  if (!who || rest.length !== 1) {
    output.error("Usage: ideaspaces share remove <email|@handle|team:hostname> [--repo <url>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;

  if (who.toLowerCase().startsWith("team:")) {
    const hostname = who.slice(5).toLowerCase();
    const collection = await listTeamShares(config, target);
    const relationship = collection.relationships.find(
      (row) => row.hostname?.toLowerCase() === hostname,
    );
    if (!relationship) {
      output.error(`${hostname} has no direct team access here.`);
      return 1;
    }
    const result = await removeTeamShare(config, target, relationship.org_node_id);
    output.result(
      result,
      result.status === "removed"
        ? `Removed direct team access for ${hostname}. Members may still have access through another path.`
        : `Direct team access was already removed for ${hostname}.`,
    );
    return 0;
  }

  const selector = personSelector(who);
  if (!selector) {
    output.error(`Expected an email address, @handle, or team:hostname, got: ${who}`);
    return 1;
  }
  const [peopleResult, invitesResult] = await Promise.allSettled([
    listPersonShares(config, target),
    listPersonShareInvites(config, target),
  ]);
  if (peopleResult.status === "rejected") throw peopleResult.reason;
  const needle = ("username" in selector ? selector.username : selector.email).toLowerCase();
  const standing = standingForSelector(peopleResult.value.standings, selector);
  if (standing?.direct_capabilities.length) {
    const result = await removePersonShare(config, target, standing.user_id);
    let effectiveCapabilities: ShareCapability[] | null = null;
    let effectiveCapabilitiesUnavailable: string | null = null;
    try {
      const after = await listPersonShares(config, target);
      effectiveCapabilities =
        after.standings.find((row) => row.user_id === standing.user_id)?.effective_capabilities ?? [];
    } catch (err) {
      effectiveCapabilitiesUnavailable = errorText(err);
    }
    const verified = {
      ...result,
      effective_read_remains: effectiveCapabilities?.includes("read") ?? null,
      effective_capabilities: effectiveCapabilities,
      effective_capabilities_unavailable: effectiveCapabilitiesUnavailable,
    };
    const remains = effectiveCapabilities === null
      ? " Direct access was removed, but remaining access could not be checked."
      : effectiveCapabilities.length
        ? ` ${personText(standing)} still has ${capabilitySummary(effectiveCapabilities)} through another path.`
        : "";
    output.result(
      verified,
      (result.status === "removed"
        ? `Removed direct access for ${personText(standing)}.`
        : `Direct access was already removed for ${personText(standing)}.`) + remains,
    );
    return 0;
  }

  const invites = invitesResult.status === "fulfilled" ? invitesResult.value.invites : [];
  const invite = "email" in selector
    ? invites.find((row) => row.invited_email.toLowerCase() === needle)
    : undefined;
  if (invite) {
    await revokePersonShareInvite(config, target, invite.invite_id);
    output.result(
      { revoked: invite.invite_id, invited_email: invite.invited_email, target_node_id: target },
      `Withdrew the invitation to ${invite.invited_email}.`,
    );
    return 0;
  }

  output.error(
    invitesResult.status === "rejected"
      ? `${who} has no direct accepted access here, and pending invitations could not be read (${errorText(invitesResult.reason)}).`
      : `${who} has no direct access or pending invitation here.`,
  );
  return 1;
}

async function resendInvitation(
  rest: string[],
  flags: Flags,
  output: Output,
): Promise<number> {
  const email = rest[0];
  const selector = email ? personSelector(email) : null;
  if (!email || rest.length !== 1 || !selector || !("email" in selector)) {
    output.error("Usage: ideaspaces share resend <email> [--repo <url>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;
  const collection = await listPersonShareInvites(config, target);
  const invite = collection.invites.find(
    (row) => row.invited_email.toLowerCase() === selector.email.toLowerCase(),
  );
  if (!invite) {
    output.error(`${email} has no pending invitation here.`);
    return 1;
  }
  if (!invite.can_resend) {
    const wait = invite.resend_retry_after_seconds;
    output.error(
      wait && wait > 0
        ? `That invitation cannot be resent yet. Try again in ${wait} second${wait === 1 ? "" : "s"}.`
        : "That invitation cannot be resent right now.",
    );
    return 1;
  }
  const resent = await resendPersonShareInvite(config, target, invite.invite_id);
  output.result(
    resent,
    resent.delivery_status === "failed"
      ? `Tried to resend the invitation to ${resent.invited_email}, but delivery failed${resent.delivery_error ? `: ${resent.delivery_error}` : "."}`
      : `Resent the ${shareGradeLabel(resent.grade)} invitation to ${resent.invited_email}.`,
  );
  return 0;
}

async function setHistory(
  rest: string[],
  flags: Flags,
  output: Output,
): Promise<number> {
  const who = rest[0];
  const requested = rest[1]?.toLowerCase();
  const selector = who ? personSelector(who) : null;
  if (!who || !selector || (requested !== "on" && requested !== "off") || rest.length !== 2) {
    output.error("Usage: ideaspaces share history <email|@handle> <on|off> [--repo <url>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;
  const people = await listPersonShares(config, target);
  const standing = standingForSelector(people.standings, selector);
  if (!standing?.direct_capabilities.length) {
    output.error(`${who} has no direct person share here. Share with them before changing history.`);
    return 1;
  }
  const enabled = requested === "on";
  // The root history writer composes Git from direct edit, not inherited edit.
  // Legacy content + Git bundles already carry the same irreversible history.
  if (enabled && (personStandingGrade(standing) === "collaborate" || standing.direct_capabilities.includes("write"))) {
    output.error(COLLABORATE_HISTORY_WARNING);
  }
  const result = await setPersonShareHistory(config, target, standing.user_id, enabled);
  if (result.status === "not_direct") {
    output.result(
      result,
      enabled
        ? `${personText(standing)} no longer has a direct person share, so hosted history was not enabled.`
        : `No direct hosted history remained for ${personText(standing)}. Other access was not changed by this command.`,
    );
    return 0;
  }
  output.result(
    result,
    result.status === "already_granted"
      ? `Hosted history was already on for ${personText(standing)}.`
      : `Hosted history is now ${enabled ? "on" : "off"} for ${personText(standing)}.` +
          (enabled ? "" : " This may also remove Git access. Copies already downloaded can't be taken back."),
  );
  return 0;
}

async function setVisibility(
  rest: string[],
  flags: Flags,
  output: Output,
  yes: boolean,
): Promise<number> {
  const requested = rest[0]?.toLowerCase();
  if ((requested !== "public" && requested !== "private") || rest.length !== 1) {
    output.error("Usage: ideaspaces share visibility <public|private> [--yes] [--repo <url>]");
    return 1;
  }
  const config = requireConfig(output);
  if (!config) return 1;
  const target = await resolveTarget(repoFlag(flags), config, output);
  if (!target) return 1;
  const repoId = await repoIdForRoot(config, target);
  // Going public is an outward action: plan-first without --yes, applied only
  // on the explicit flag so no non-interactive mode can skip the agreement.
  // Going private reduces exposure and stays ungated.
  if (requested === "public" && !yes) {
    output.result(
      { plan: { action: "visibility", visibility: "public", repo_id: repoId }, applied: false },
      [
        "Plan — make this repo public.",
        "",
        "  Anyone can read and copy it without an account; sharing a copy",
        "  requires sign-in and its earlier versions stay private.",
        "",
        "Nothing has changed yet — re-run with --yes to apply.",
      ].join("\n"),
    );
    return 0;
  }
  const result = await setSpaceAccess(config, repoId, {
    read_public: requested === "public",
    copy_access: requested === "public" ? "public" : "owner",
  });
  output.result(
    { ...result, visibility: requested },
    requested === "public"
      ? "Public — anyone can read and copy it without an account; sharing a copy requires sign-in and its earlier versions stay private."
      : "Private — public reading and copying are off. Named people and team access are unchanged.",
  );
  return 0;
}

async function run(
  sub: string,
  rest: string[],
  flags: Flags,
  output: Output,
  yes: boolean,
): Promise<number> {
  try {
    switch (sub) {
      case "door":
        return await shareDoor(rest, flags, output);
      case "status":
        return await accessStatus(rest, flags, output);
      case "log":
        return await accessLog(rest, flags, output);
      case "person":
        return await shareWithPerson(rest, flags, output);
      case "team":
        return await shareWithTeam(rest, flags, output);
      case "list":
        return await listProductAccess(rest, flags, output);
      case "visibility":
        return await setVisibility(rest, flags, output, yes);
      case "resend":
        return await resendInvitation(rest, flags, output);
      case "history":
        return await setHistory(rest, flags, output);
      case "remove":
        if (rest.length === 2 && rest[0]?.startsWith("repo_")) {
          output.error(
            "Repository-member removal was retired. Use `ideaspaces share remove <email|@handle|team:hostname>`.",
          );
          return 1;
        }
        return await removeProductAccess(rest, flags, output);
      case "access":
      case "set-access":
      case "members":
      case "invites":
      case "legacy-invite":
      case "revoke":
      case "invite":
      case "people":
      case "unshare":
        return rejectLegacyShare(sub, output);
      default:
        output.error(`Usage: ${USAGE}`);
        return 1;
    }
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      output.error("Session expired. Run `ideaspaces login`.");
      return 1;
    }
    if (sub === "door" && err instanceof ApiStatusError) {
      output.error(apiErrorDetail(err));
      return 1;
    }
    const teamOperation =
      sub === "team" || (sub === "remove" && rest[0]?.toLowerCase().startsWith("team:"));
    output.error(
      (teamOperation
        ? describeTeamShareRefusal(err) ?? describeShareRefusal(err)
        : describeShareRefusal(err) ?? describeTeamShareRefusal(err)) ??
        refusalText(err),
    );
    return 1;
  }
}

export const shareCommand: CommandDef = {
  name: "share",
  description: "Inspect and manage access (log is per-node: share log [--node <id>])",
  usage: USAGE,
  help: SHARE_GRADE_HELP,
  subcommands: {
    door: "ideaspaces share door open <item_node_id>",
    person: `ideaspaces share person <@handle> [--grade ${SHARE_GRADE_FLAG}] [--history [on|off]] [--repo <url>]`,
    team: `ideaspaces share team <hostname> [--grade ${SHARE_GRADE_FLAG}] [--repo <url>]`,
    status: "ideaspaces share status [<repo-url>|--repo <url>]",
    log: "ideaspaces share log [<repo-url>|--repo <url>] [--node <node-id>] [--json]",
    list: "ideaspaces share list [--repo <url>]",
    remove: "ideaspaces share remove <email|@handle|team:hostname> [--repo <url>]",
    resend: "ideaspaces share resend <email> [--repo <url>]",
    history: "ideaspaces share history <email|@handle> <on|off> [--repo <url>]",
    visibility: "ideaspaces share visibility <public|private> [--yes] [--repo <url>]",
  },
  examples: [
    "ideaspaces share person @someone --grade explore",
    "ideaspaces share person @someone --grade copy",
    `ideaspaces share person @someone --grade collaborate --history  # ${COLLABORATE_HISTORY_WARNING}`,
    `ideaspaces share team acme.com --grade collaborate  # ${TEAM_COLLABORATE_WARNING}`,
    "ideaspaces share status --repo https://ideaspaces.xyz/repos/n_0123456789abcdef01234567  # crawls the whole repo; may take a while, exits nonzero on failure",
    "ideaspaces share log --node n_0123456789abcdef01234567 --json  # per-node events; scope identifies this partial log",
    "ideaspaces share list",
    "ideaspaces share resend someone@example.com",
    `ideaspaces share history @someone on  # For a Collaborator: ${COLLABORATE_HISTORY_WARNING}`,
    "ideaspaces share history @someone off",
    "ideaspaces share remove @someone",
    "ideaspaces share remove team:acme.com",
    "ideaspaces share visibility public        # plan only — shows what opens up",
    "ideaspaces share visibility public --yes  # apply",
    "ideaspaces share visibility private --repo https://ideaspaces.xyz/repos/n_0123456789abcdef01234567",
  ],
  async run(args, flags, global: GlobalFlags) {
    const output = createOutput(global);
    const [sub, ...rest] = args;
    // `--repo` is parsed as a global flag, so it never reaches command flags.
    // Fold it back in here rather than threading it through every subcommand.
    const withRepo: Flags =
      global.repo === undefined ? flags : { repo: global.repo, ...flags };
    return run(sub ?? "", rest, withRepo, output, global.yes === true);
  },
};
