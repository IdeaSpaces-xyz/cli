/**
 * `sync push` in an app: send the person's own changes, and bring nothing in (contract/share-and-sync.md §2.2, §2.6).
 *
 * Everything is checked before anything is made or sent, in this order: which Space, that IdeaSpaces has nothing this
 * folder lacks, conversation numbers, sizes, and the check for sign-ins and keys, which fails closed. Only then is a
 * Space made (private, with nobody added), the identity written into a folder that had none, and the commit sent through
 * the scratch transport: fast-forward only, never forced, never a deletion.
 */
import { realpathSync } from "node:fs";
import { basename } from "node:path";
import { inspectFrontmatterSyntax } from "@ideaspaces/protocol";
import { ApiStatusError, createRepo, deriveWebBase } from "./auth/api.js";
import { checkForKeys, type KeyCheck, type KeyCheckResult } from "./key-check.js";
import { canonicalRepoUrl, rootNodeIdFromGitUrl } from "./repo-locator.js";
import { carriesConversationNumber, openSpaceTransport, TransportError, type SendResult, type SpaceTransport, type TransportSignIn } from "./space-transport.js";
import { clean, count, fromTransport, notKnown, NOT_SIGNED_IN, ok, refused, type SyncAnswer, type SyncFacts } from "./sync-answer.js";
import { handleOf, hostedAs, noIdentity, person, sharedWith, standingOf, type SharedWith, type Standing } from "./sync-space.js";
import { worktreeIdentity } from "./sync-status.js";

/** The server's cap on one file: "blobs over 200,000 bytes rejected". */
export const SIZE_CAP_BYTES = 200_000;

export interface SyncPushOptions {
  root: string;
  signIn: TransportSignIn & { host?: true };
  /**
   * What the host checked before it let this run: a Space's root id, so a folder declaring another is refused; or `new`,
   * a yes for a folder not yet on IdeaSpaces, which covers only a send that makes the Space.
   */
  expect?: string;
  /** The person's choice for commits that carry conversation numbers. Without one, they are refused. */
  numbers?: "send" | "strip";
  /**
   * The person's yes to a push that makes a shared repository a Space: it adds a Space Map, so everyone who reads it also sees its
   * `_agent/` folders (Security, msg_8fc6acd3). Without it, such a push is refused with who would see them.
   */
  makeSpace?: boolean;
  /** A name for a Space being made; the folder's own by default. */
  spaceName?: string;
  /** The check for sign-ins and keys. Left out, the built-in one; null means there is none, and nothing is sent. */
  check?: KeyCheck | null;
  checkDeadlineMs?: number;
}

const SEEN: Record<Exclude<Standing, "alone" | "unread">, string> = {
  public: "anyone can read it",
  people: "someone else has access to it",
  team: "a team has access to it",
  company: "it sits in a company's Space",
};

/** The paths that make a repository a Space (protocol: a Space Map at the root, or in `maps/`). */
export const SPACE_MAPS = ["home.map.md", "maps/home.map.md"] as const;

/** Who would also see the `_agent/` folders, in words, as far as they could be counted. */
function whoWouldSee(shared: Exclude<SharedWith, { alone: true }>): string {
  if (shared.public) return "anyone who can read it, since it's public,";
  const parts = [
    ...(shared.people ? [count(shared.people, "person").replace(/persons$/, "people")] : []),
    ...(shared.teams ? [count(shared.teams, "team")] : []),
  ];
  const company = shared.company ? " and the company it sits in" : "";
  return parts.length && shared.people !== undefined && shared.teams !== undefined ? `the ${parts.join(" and ")} it's shared with${company}`
    : `the people and teams it's shared with${company}`;
}

/** A push that adds a Space Map to a repository others read: stopped before anything is sent, with who would see what. */
const becomesSpace = (name: string, map: string, shared: Exclude<SharedWith, { alone: true }>): SyncAnswer =>
  refused("push", "becomes_space",
    `Not sent: this adds ${map} to ${name}, which makes it a Space, and ${whoWouldSee(shared)} will also see its _agent/ folders (Agreements and skills). Nothing was sent. The person decides: send it with --make-space, or keep the Map out of it.`,
    null, { space_map: map, shared_with: { ...(shared.people !== undefined ? { people: shared.people } : {}), ...(shared.teams !== undefined ? { teams: shared.teams } : {}),
      ...(shared.public ? { public: true as const } : {}), ...(shared.company ? { company: true as const } : {}) } });

/** A first send goes only into a Space that reads back as the person's alone. */
const notAlone = (name: string, standing: Exclude<Standing, "alone">, facts: Partial<SyncFacts>): SyncAnswer =>
  refused("push", "not_private",
    standing === "unread"
      ? `Not sent: it couldn't be confirmed that ${name} is private on IdeaSpaces and the person's alone, so nothing was sent; try again, and tell the person if it fails again.`
      : `Not sent: ${name} doesn't read back from IdeaSpaces as private and the person's alone: ${SEEN[standing]}. Nothing was sent; the person should look at it there.`,
    null, { ...facts, why: standing });

const notCovered = (name: string): SyncAnswer =>
  refused("push", "other_space", `Not sent: ${name} is already on IdeaSpaces, and the yes given was for putting a new one there, so ask the person for that one's own yes.`);

function keysRefusal(result: Exclude<KeyCheckResult, { clean: true }>, name: string, inPast: (oid: string, path: string) => boolean): SyncAnswer {
  if (!result.found)
    return refused("push", "check_failed", "Not synced: the check for sign-ins and keys could not run, so nothing left this computer; try again, and tell the person if it fails again.", null, { why: result.why });
  if (result.path === null)
    return refused("push", "secrets_found", `Not synced: the note on one of the changes in ${name} holds what looks like a sign-in or a key, so nothing left this computer; tell the person.`);
  const past = inPast(result.oid, result.path);
  return refused("push", "secrets_found",
    `Not synced: a file in ${name} holds what looks like a sign-in or a key${past ? " in an earlier change" : ""}, so nothing left this computer; tell the person which file.`,
    null, { path: clean(result.path), in_past: past });
}

export async function syncPush(options: SyncPushOptions): Promise<SyncAnswer> {
  const { root, signIn } = options;
  const name = basename(realpathSync.native(root));
  let transport: SpaceTransport | undefined;
  /** What this call has already done on the service or in the folder, said with whatever happens next. */
  const done: Partial<SyncFacts> = {};
  try {
    transport = openSpaceTransport(root);
    const { rootNodeId: declared, problem } = transport.identity;
    if (problem) return refused("push", "no_identity", `Not sent: ${name} declares which one it is on IdeaSpaces in a way that can't be read, so ask the person.`);
    const working = worktreeIdentity(root);
    if (working.rootNodeId !== declared || working.problem !== problem)
      return refused("push", "not_saved", `Not sent: the line in ${name} that says which one it is on IdeaSpaces has a change that isn't saved, so save it or put it back first.`, { verb: "write", history: true });
    if (options.expect !== undefined && options.expect !== "new" && options.expect !== declared)
      return refused("push", "other_space", `Not sent: ${name} is not the one that was checked, so ask the person.`);

    const who = await person("push", signIn, name);
    if ("outcome" in who) return who;
    const origin = transport.originUrl();
    if (declared) {
      const named = origin ? rootNodeIdFromGitUrl(origin, signIn.apiUrl) : null;
      if (named && named !== declared)
        return refused("push", "other_space", `Not sent: ${name} says it is one thing on IdeaSpaces and was copied from another, so ask the person which they mean.`);
    } else {
      const hosted = hostedAs(origin, who.me, signIn.apiUrl);
      if (hosted) return noIdentity("push", hosted, signIn.apiUrl);
    }

    // Where IdeaSpaces stands. A Space that isn't there, or holds nothing, makes this a first send.
    const listed = declared !== null && who.me.repos.some((repo) => repo.root_node_id === declared);
    let there: string | null = null;
    if (declared) {
      try { there = transport.peek({ signIn, expect: declared }).there; }
      catch (error) { if (!(error instanceof TransportError && error.code === "not_there")) throw error; }
    }
    if (options.expect === "new" && (listed || there !== null)) return notCovered(name);

    const head = transport.head;
    const identityOf = (id: string) => ({ item: `repo:${id}`, address: canonicalRepoUrl(signIn.apiUrl, id) });
    const unsaved = transport.notSaved();
    const counts = (sent: number) => ({ sent, received: 0, ...(unsaved === null ? {} : { not_in_history: unsaved }) });
    if (there !== null) {
      if (there === head) return ok("push", `IdeaSpaces already had everything in ${name}, so nothing was sent.`, { ...identityOf(declared!), counts: counts(0), in_sync: "same" });
      if (!transport.contains(there, head)) {
        const theirs = transport.count(head, there);
        const names = [...new Set(transport.history(head, there).flatMap(({ email }) => handleOf(email) ?? []))].join(", ") || "someone else";
        return refused("push", "newer_there",
          `Not sent: IdeaSpaces has ${count(theirs, "change")} from ${names} that this computer doesn't have yet, and sending never replaces them, so bring them in first, then send.`,
          { verb: "sync", request: "pull" }, { ...identityOf(declared!), counts: counts(0), in_sync: transport.contains(head, there) ? "newer_there" : "newer_both" });
      }
    }
    const first = there === null;

    // Everything that would leave, past included.
    const outgoing = transport.outgoing(there);
    const commits = transport.read(outgoing.commits);
    const numbered = [...commits.values()].filter(carriesConversationNumber).length;
    if (numbered && options.numbers === undefined)
      return refused("push", "conversation_numbers",
        `${count(numbered, "commit")} you'd send ${numbered === 1 ? "carries" : "carry"} conversation numbers from this Mac. Nothing was sent. The person chooses: send them as they are, or take the numbers out of the commits not yet on IdeaSpaces.`,
        null, { conversation_numbers: numbered });
    // The service measures the newest version only: a large file since removed from it stays in the past and goes.
    const files = transport.files();
    const big = files.find((file) => file.bytes > SIZE_CAP_BYTES);
    if (big)
      return refused("push", "too_large", `Not sent: a file in ${name} is larger than IdeaSpaces takes, so nothing was sent; tell the person which file.`, null, { path: clean(big.path), limit: SIZE_CAP_BYTES });
    if (first) {
      const notes = transport.contents(files.filter((file) => file.path.endsWith(".md")).map((file) => file.oid));
      if ([...notes.values()].some((content) => inspectFrontmatterSyntax(content).status === "malformed"))
        return refused("push", "frontmatter", `Not sent: some Notes in ${name} have a header IdeaSpaces can't read, so fix it, save it, and send again.`, { verb: "write", history: true });
    }

    const check = options.check === undefined ? checkForKeys : options.check;
    let checked: KeyCheckResult;
    try {
      checked = typeof check === "function"
        ? check({ outgoing, read: transport.read, deadlineMs: options.checkDeadlineMs })
        : { clean: false, found: false, why: "missing" };
    } catch { checked = { clean: false, found: false, why: "error" }; }
    // Only a plain "clean" goes on: anything else, a malformed answer included, stops here.
    if (checked?.clean !== true) {
      const reader = transport;
      const stopped = checked?.found === true ? checked : { clean: false as const, found: false as const, why: checked?.why ?? "error" as const };
      return keysRefusal(stopped, name, (oid, path) => reader.tree(head).get(path)?.split(" ")[1] !== oid);
    }

    // A push that adds a Space Map to a repository already on IdeaSpaces turns it into a Space, and everyone who reads it then
    // also sees its `_agent/` folders (sw_space #1268). Asked before anything is made or sent; the person's yes is --make-space.
    if (!first && !options.makeSpace) {
      const map = SPACE_MAPS.find((path) => transport!.tree(head).has(path));
      const hadOne = SPACE_MAPS.some((path) => transport!.tree(there!).has(path));
      if (map && !hadOne) {
        const repoId = who.me.repos.find((repo) => repo.root_node_id === declared)?.repo_id;
        const shared = await sharedWith(signIn, { rootNodeId: declared!, repoId, userId: who.me.user_id });
        if (!shared.alone) return becomesSpace(name, map, shared);
      }
    }

    const declaration = declared ? null : transport.declaration(name);
    if (declaration && "problem" in declaration)
      return declaration.problem === "not_saved"
        ? refused("push", "not_saved", `Not sent: ${declaration.path} has a change that isn't saved, and ${name}'s identity has to be written there, so save it or put it back first.`, { verb: "write", history: true })
        : refused("push", "no_identity", `Not sent: ${declaration.path} has a header this can't add to, so ${name}'s identity can't be written there; fix it, save it, and send again.`, { verb: "write", history: true });

    // A Space, private and the person's alone: no placement in a company, no visibility, nobody added.
    let id = declared;
    let repoId = who.me.repos.find((repo) => declared !== null && repo.root_node_id === declared)?.repo_id;
    if (first && !listed) {
      try {
        const made = await createRepo(signIn, { name: options.spaceName || name, ...(declared ? { root_node_id: declared } : {}) }, { statusError: true });
        if (!made?.root_node_id || (declared && made.root_node_id !== declared))
          return refused("push", "turned_down", `Not sent: IdeaSpaces didn't keep ${name}'s identity, so nothing was sent; tell the person.`);
        id = made.root_node_id;
        repoId = made.repo_id;
        done.created = true;
      } catch (error) {
        if (!(error instanceof ApiStatusError)) return notKnown("push", name);
        if (error.status === 401) return refused("push", "not_signed_in", NOT_SIGNED_IN);
        if (error.status === 402)
          return refused("push", "no_subscription", `Not sent: putting ${name} on IdeaSpaces needs a plan the person doesn't have yet, so give them the page.`, null, { where: deriveWebBase(signIn.apiUrl) });
        // Registered already: the send below decides, by the sign-in, whether it is the person's to send to.
        if (error.status === 409 && declared) {
          if (options.expect === "new") return notCovered(name);
        } else if (error.status === 409) {
          return refused("push", "turned_down", `Not sent: the person already has one on IdeaSpaces that takes the name ${name}, so ask them whether this is the same one.`);
        } else return refused("push", "turned_down", `Not sent: IdeaSpaces turned the send down without a reason this knows, so nothing was sent; tell the person.`);
      }
    }
    if (!id) return refused("push", "no_identity", `Not sent: ${name} has nowhere to be sent, so ask the person.`);
    Object.assign(done, identityOf(id));

    if (declaration) {
      transport.declare(declaration, id, who.author);
      done.identity_written = declaration.path;
      transport.close();
      transport = openSpaceTransport(root);
    }

    // The service's default is not taken on trust: read it back, whoever made it and however long ago.
    if (first) {
      const standing = await standingOf(signIn, { rootNodeId: id, repoId, userId: who.me.user_id });
      if (standing !== "alone") return notAlone(name, standing, done);
      done.shared = false;
    }

    const sent: SendResult = transport.send({
      signIn,
      expect: id,
      from: there,
      strip: options.numbers === "strip" && numbered > 0,
      author: { ...who.author, message: first ? "Published to IdeaSpaces" : "Sent to IdeaSpaces" },
    });
    // A first send leaves the folder knowing its home; an origin the person already has stays theirs.
    if (first && !origin) transport.setOrigin(sent.url);

    // The person's own changes: not the one this call added to sign the send.
    const changes = sent.count - (sent.commit_added ? 1 : 0);
    const said = [
      first
        ? `Put ${name} on IdeaSpaces, private, on the person's profile: only the person can read it there.`
        : `Sent the person's ${count(changes, "change")} to ${name} on IdeaSpaces; nothing was brought in.`,
      ...(done.identity_written ? [`Which one it is was written into ${done.identity_written} and saved as one change.`] : []),
      ...(numbered && options.numbers === "send" ? [`${count(numbered, "change")} went with conversation numbers from this Mac.`] : []),
      ...(sent.stripped ? [`The conversation numbers were taken out of ${count(sent.stripped, "change")} that IdeaSpaces didn't have yet.`] : []),
      ...(sent.unsigned ? [`${count(sent.unsigned, "signature")} couldn't be kept on the changed ones.`] : []),
      ...(sent.folder_advanced ? [] : ["This computer's history couldn't be moved to match, so look before sending again."]),
    ].join(" ");
    return ok("push", said, {
      ...done,
      counts: counts(changes),
      range: `${sent.from ?? ""}..${sent.to}`,
      created: done.created ?? false,
      ...(sent.folder_advanced ? { in_sync: "same" as const } : { folder_advanced: false as const }),
      ...(numbered && options.numbers === "send" ? { conversation_numbers: numbered } : {}),
      ...(sent.stripped ? { stripped: sent.stripped } : {}),
      ...(sent.unsigned ? { signatures_dropped: sent.unsigned } : {}),
    });
  } catch (error) {
    if (error instanceof TransportError) return fromTransport("push", error, name, done);
    throw error;
  } finally {
    transport?.close();
  }
}
