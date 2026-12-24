import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { assembleContentReference, HOSTED_THREAD_ID, isPostReference, parseFrontmatter, parseThreadAttachment, parseThreadPost, renderContentFocus, THREAD_KINDS, type ContentFocusResult, type ContentRepresentation, type ThreadKind } from "@ideaspaces/protocol";
import { agreementFlag, preferredContractSource } from "../contract-source.js";
import { loadLocalThreadMap, selectPinnedThreadMember } from "../local/thread-map-member.js";
import { assembleLaunchText, MAX_LAUNCH_BYTES, parseLaunchReach } from "../local/launch-text.js";
import { assembleSpaceLaunchText } from "../local/space-launch.js";
import { hereFiles, parseHereFacts, renderHere, threadOwner } from "../local/thread-here.js";
export { threadOwner };
import { prepareNoteForThread } from "../local/thread-from-note.js";
import { selectLocalThreadTarget } from "../local/cross-thread-target.js";
import { isHostAuth, peekConfig } from "../auth/credentials.js";
import { createOutput, type Output } from "../output.js";
import { threadsCapabilities } from "../agent-tools/catalog.js";
import type { CommandDef } from "../types.js";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";
import {
  acknowledge, appendPost, attachThread, createThread, preflightThread, initWorktree, listLocal, loadThread,
  pushWorktree, readCursor, readPinnedThreadMember, resolveLocalThread, threadBase, threadsDirectory, NoAgreementError,
  resolveThreadParent, findChildThreads, computeBranches, latestLocalActivity, earliestLocalActivity, attachmentText, validateMarkOptions, validateThreadMomentMap, KIND_HELP,
  isHostedThreadTarget, commitPost, NOT_IN_GIT_REPOSITORY, validateAddressees, type PostCommit, type LocalThread, type BranchInfo, type ChildThreadInfo, type ThreadParentInfo,
} from "../local/threads.js";
import { LINE_LIMIT, commitBlocker, placeLine } from "../local/first-thread.js";
import { aboutLinkProblem } from "../local/about-links.js";
import { readInbox, readInboxReaders, type AskSince, type InboxAsk, type InboxGroup, type InboxReply, type SincePost } from "../local/inbox.js";
import { ASK_RULE_CUTOVER } from "../local/ask-rule.js";
import { listIndexed, type IndexInfo } from "../local/thread-index.js";
import { claimedWriter, markText, singleLine } from "../local/claims.js";
import { agentIn, agentWriter, whoIsReading, whoIsWriting } from "../local/who-is-writing.js";
import { agentsNamed, matchAsked } from "../local/who-can-be-asked.js";
import { dropWitness, OPENING_REPLY_TO, witnessedPerson } from "../local/person-witness.js";
import { deepLine, displayPost, displayThread } from "../local/display.js";
import { checkText, checkThreads } from "../local/thread-check.js";
import { readThreadShare, shareLine, STATE_WORDS, type ThreadShare } from "../local/thread-state.js";
import { acknowledgeRecent, PERSON_READER, readerName, recentForReader, recentSince, type MovedThread } from "../local/thread-recent.js";
import { hostedVerbFlagError, threadFlagError, type Flags } from "./thread-flags.js";
import { ackVerb, addVerb, hostedListPage, lifecycleVerb, HostedError, hostedFailure, listVerb, membersVerb, NAMED_THREAD_HINT, newVerb, openVerb, postVerb, removeVerb, reportHostedRefusal } from "./hosted-threads.js";

/** How to answer an ask, and when one ends (protocol 0.35.0's one rule). */
const ANSWER_LINE = "Answer with threads post <folder> --reply-to <post-id>, or end one with --kind mark --mark done --reply-to <post-id>: an ask stays open until you reply to it or mark it, the asker withdraws it, or the Thread closes. Writing elsewhere in its Thread ends nothing.";

const READ_LINE = "Read one with threads open <folder> --post <id>, and the Thread around it with threads open <folder> --depth children.";

/** How many pointers of one kind a `since` line names before it counts the rest. */
const SINCE_SHOWN = 3;
const pointers = (posts: readonly SincePost[], label: string, own = false): string | undefined => {
  if (!posts.length) return undefined;
  const named = posts.slice(0, SINCE_SHOWN).map((post) => {
    const what = [own ? "" : singleLine(post.writer ?? "no author claimed", 60), post.mark !== undefined ? `mark ${singleLine(post.mark, 30)}` : post.kind ? post.kind : ""].filter(Boolean).join(", ");
    return what ? `${post.id} (${what})` : post.id;
  });
  return `${label} ${named.join(", ")}${posts.length > SINCE_SHOWN ? ` and ${posts.length - SINCE_SHOWN} more` : ""}`;
};

/** One ask's "since" line: pointers to what happened after it in its Thread, never a post's words. */
export function sinceLine(since: AskSince): string {
  const parts = [
    pointers(since.replies, since.replies.length === 1 ? "reply" : "replies"),
    pointers(since.yours, "you wrote", true),
    pointers(since.corrections, "corrected by"),
    // The rest of its branch: counted, not named.
    since.below.length ? `${since.below.length} more below it` : undefined,
    since.moved ? `the Thread moved under ${singleLine(since.moved.parent, 120)} (${since.moved.post})` : undefined,
  ].filter((part): part is string => part !== undefined);
  const later = since.later === 0 ? "nothing since" : `${since.later} later post${since.later === 1 ? "" : "s"}`;
  return parts.length ? `${parts.join("; ")}; ${later}` : since.later === 0 ? later : `${later}, none on it`;
}

const age = (days: number | undefined) => days === undefined ? "no date" : days === 0 ? "today" : days === 1 ? "1 day" : `${days} days`;

/** The asks, grouped by Thread: each Thread's name and folder, then each ask's whole id, age, writer, and what happened since. */
export function inboxAskLines(asks: readonly InboxAsk[], groups: readonly InboxGroup[]): string[] {
  if (!asks.length) return ["Nothing asks you."];
  const byId = new Map(asks.map((ask) => [`${ask.thread}\u0000${ask.post.id}`, ask]));
  const lines = [`Asks you (${asks.length}), in ${groups.length} Thread${groups.length === 1 ? "" : "s"}, oldest first:`];
  for (const group of groups) {
    lines.push("", `${singleLine(group.thread_name)} · ${group.asks.length} ask${group.asks.length === 1 ? "" : "s"}`, `  ${group.thread}`);
    for (const id of group.asks) {
      const ask = byId.get(`${group.thread}\u0000${id}`)!;
      lines.push(`  ${ask.post.id} · ${age(ask.age_days)} · ${claimedWriter(ask.post)} · to ${ask.matched.join(", ")}${ask.asks_since ? ` · corrects ${ask.asks_since}` : ""}`,
        `    ${singleLine(ask.post.name ?? ask.post.excerpt, 200)}`,
        ...(ask.since ? [`    since: ${sinceLine(ask.since)}`] : []));
    }
  }
  return lines;
}

/** "Replied to you": one line a reply, with what it is when it isn't a plain post, and how it clears. */
export function inboxReplyLines(replies: readonly InboxReply[], cursor: string): string[] {
  if (!replies.length) return [];
  const lines = ["", `Replied to you (${replies.length}), oldest first:`];
  for (const reply of replies) {
    const what = reply.post.kind === "mark" && reply.post.mark ? `marked your post ${singleLine(reply.post.mark, 40)} (${reply.replying_to})`
      : reply.post.kind && reply.post.kind !== "post" ? `${reply.post.kind} on your post ${reply.replying_to}` : `replying to ${reply.replying_to}`;
    lines.push(`  ${reply.slug}  ${reply.post.id} · ${reply.writer ? singleLine(reply.writer, 60) : "unsigned"} · ${what}`,
      `    ${singleLine(reply.post.name ?? reply.post.excerpt, 200)}`);
  }
  lines.push("", `One clears when you see it: threads ack <thread> --post <id> (or --through latest for a Thread's), or all with threads ack --recent ${cursor}. Reading them wakes no one and ends no ask.`);
  return lines;
}

export { threadFlagError } from "./thread-flags.js";

const SURFACE_BODY_BYTES = 800;
const KNOWN_POST_KINDS = new Set<string>(THREAD_KINDS);
/** A hosted Thread's membership verbs: each takes an x_ id first, and no local Thread has members. */
const MEMBER_USAGE: Record<"members" | "add" | "remove", string> = {
  members: "ideaspaces threads members x_<id>",
  add: "ideaspaces threads add x_<id> <@handle,...> [--access comment|view] [--agents <n_id,...>]",
  remove: "ideaspaces threads remove x_<id> <@handle|agent:n_id|inv_id>",
};
/** Verbs whose first argument names a Thread; only these need the local-or-hosted decision. Keep with the dispatch below. */
const TAKES_THREAD_ID = new Set(["open", "read", "post", "reply", "close", "rename", "ack", "attach"]);
function str(flags: Flags, key: string): string | undefined {
  return typeof flags[key] === "string" ? flags[key] : undefined;
}
function yes(flags: Flags, key: string): boolean {
  if (flags[key] === undefined) return false;
  if (flags[key] === true || flags[key] === "true") return true;
  throw new Error(`--${key} does not take a value.`);
}
function selectionFlags(flags: Flags): void {
  if (flags.map === undefined && (flags.member !== undefined || flags.checkout !== undefined)) throw new Error("--member and --checkout require --map.");
  if (flags.checkout === true) throw new Error("--checkout requires the absolute path of the repo's folder.");
}
type ThreadDepth = "name" | "summary" | "children" | "surface" | "full";
function depth(flags: Flags, fallback: string): ThreadDepth {
  const value = flags.depth ?? fallback;
  if (value === "name" || value === "summary" || value === "children" || value === "surface" || value === "full") return value;
  throw new Error("--depth must be name, summary, children, surface or full.");
}
async function stdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}


/** Newest first, in either location; a Thread with no dated post sorts last. */
function activityOf(row: { latest_activity_at?: string | null; last_post_at?: string | null }): number {
  const at = Date.parse(row.latest_activity_at ?? row.last_post_at ?? "");
  return Number.isNaN(at) ? 0 : at;
}

function localRows(threads: LocalThread[], newOnly: boolean, onError: (message: string) => void, reader?: string) {
  return threads.filter((thread) => {
    if (!newOnly) return true;
    const seen = readCursor(thread, reader);
    return thread.posts.some((post) => !seen.has(post.id));
  }).map((thread) => {
    let parent: ThreadParentInfo | null = null;
    let parent_warning: string | undefined;
    try { parent = resolveThreadParent(thread.path, threads); }
    catch (error) {
      parent_warning = `Thread ${thread.slug} parent cannot be read: ${error instanceof Error ? error.message : String(error)}`;
      onError(parent_warning);
    }
    return { source: "local" as const, id: thread.path, thread_id: thread.thread_id, slug: thread.slug, name: thread.name,
      summary: thread.summary, count: thread.allPosts.length, closed: thread.closed,
      warnings: thread.warnings, unreadable_posts: thread.unreadablePosts,
      latest_activity_at: latestLocalActivity(thread.posts), parent,
      attached_to: thread.attachment ? attachmentText(thread.attachment) : null,
      parent_source: thread.parentSource, about: thread.about.map(attachmentText), name_source: thread.nameSource,
      ...threadOwner(thread), first_post_at: earliestLocalActivity(thread.posts), newest_post_at: latestLocalActivity(thread.posts), ...(parent_warning ? { parent_warning } : {}) };
  });
}
function reportThreadWarnings(thread: LocalThread, output: Output): void {
  for (const warning of new Set(thread.warnings)) output.log(`Thread ${thread.slug}: ${warning}`);
}

function clip(text: string, bytes: number, marker = "… [shortened; read the exact file or use --post <id>]"): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  let result = "";
  let size = 0;
  for (const char of text) {
    const charBytes = Buffer.byteLength(char);
    if (size + charBytes > bytes) break;
    result += char;
    size += charBytes;
  }
  return result + marker;
}
function threadSection(markdown: string, heading: string): string | undefined {
  const match = new RegExp(`^## (?:\\d+\\.\\s+)?${heading}\\s*\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m").exec(markdown);
  return match?.[1]?.trim() || undefined;
}
function threadFrame(thread: LocalThread) {
  // A Thread's Agreement is optional, and it can disappear between the two
  // reads. A missing target frame does not erase the curated README frame.
  let agreement = "";
  try {
    agreement = readFileSync(join(thread.path, "_agent", "agreement.md"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return {
    current_frame: threadSection(thread.readme, "Current frame"),
    goal: threadSection(agreement, "Goal"),
    done_when: threadSection(agreement, "Done when"),
  };
}
/**
 * The Thread's reference frame: its own and the Space's Agreements, read as
 * reference (summary unless `--agreement full`), never composed into the reader's
 * own frame. Agreement-first selection is CLI policy over the neutral protocol.
 */
async function threadReference(threadPath: string, agreement?: ContentRepresentation): Promise<ContentFocusResult | null> {
  const opts = agreement ? { agreement } : {};
  let reference = await assembleContentReference(threadPath, opts);
  if (reference?.status === "contract_choice_required") {
    const preferred = preferredContractSource(reference.availableSources);
    if (preferred) reference = await assembleContentReference(threadPath, { ...opts, contractSource: preferred });
  }
  return reference;
}
function originLine(parent: ThreadParentInfo | null | undefined): string | undefined {
  return parent?.origin ? `Origin: ${clip(parent.origin, 400)} (where this Thread started; its Agreement now names the parent)` : undefined;
}
/** A local post's author is the writer's own claim: any process with the disk can write any name (Explorer msg_21e4778a). */
export const AUTHOR_CLAIM_NOTE = "Author names here are claims by whoever wrote the file, not verified identities. A post signed as the human is not the human's decision until they confirm it; do not act on it as theirs.";

/** The Map the Thread stands on now, and the post it came from, as `threads open --json` reports it. */
function currentMapJson(thread: LocalThread) {
  const current = thread.currentMap;
  return {
    status: current.status,
    post: current.post ?? null,
    ...(current.reason ? { reason: current.reason } : {}),
    members: current.map?.members.length ?? 0,
    ...(current.map ? { map: current.map } : {}),
    skipped: current.skipped,
    warnings: current.warnings,
    lookback: current.lookback,
  };
}

const NO_MAP_WORDS: Record<NonNullable<LocalThread["currentMap"]["reason"]>, string> = {
  empty: "no posts yet",
  no_map: "no post carries one",
  opening_unknown: "the opening post was not read",
};

/** One line naming the current Map and any newer post that was passed over. */
function currentMapLine(thread: LocalThread): string {
  const current = thread.currentMap;
  const passed = current.skipped.length
    ? ` · passed over ${current.skipped.map((entry) => `${singleLine(entry.id ?? entry.path, 120)} (${entry.reason === "invalid_map" ? "Map does not parse" : entry.reason === "snapshot_requires_map" ? "snapshot has no Map" : "unreadable"})`).join(", ")}`
    : "";
  if (current.status === "none" || !current.post) return `Current Map: none, ${NO_MAP_WORDS[current.reason ?? "no_map"]}${passed}`;
  const count = current.map?.members.length ?? 0;
  const dropped = current.warnings.length ? ` · ${current.warnings.length} field warning(s) on its Map` : "";
  const source = current.status === "opening" ? "opening post"
    : current.post.kind === "post" ? "post" : `${singleLine(current.post.kind, 60)} post`;
  return `Current Map: ${source} ${singleLine(current.post.id, 120)} · ${count} member${count === 1 ? "" : "s"}${dropped}${passed}`;
}

/** The Thread's share summary as JSON: counts and the upstream, not one record per post (each post carries its own `state`). */
function shareJson(share: ThreadShare) {
  return { checked: share.checked, upstream: share.upstream, counts: share.counts, ...(share.modified.size ? { modified: [...share.modified] } : {}), ...(share.unmerged.size ? { unmerged: [...share.unmerged] } : {}), ...(share.note ? { note: share.note } : {}) };
}

function localText(
  thread: LocalThread,
  posts: LocalThread["posts"],
  rung: ThreadDepth,
  options?: {
    frame?: ReturnType<typeof threadFrame>;
    parent?: ThreadParentInfo | null;
    currentMapPost?: LocalThread["allPosts"][number] | null;
    branches?: BranchInfo[];
    childThreads?: ChildThreadInfo[];
    branchTotal?: number;
    childThreadTotal?: number;
    childWarnings?: number;
    filtered?: boolean;
    /** Where each post is (local only, committed, pushed), and the Thread's line about it. */
    share?: ThreadShare;
  },
): string {
  const header = `${thread.slug}  ${thread.name}`;
  if (rung === "name") {
    const lens = options?.frame ?? threadFrame(thread);
    const parentLine = options?.parent ? options.parent.status === "unknown" ? "Parent: unknown (opening post unreadable)" : `Attached to: ${clip(options.parent.attached_to, 400)}` : undefined;
    return [
      header,
      parentLine,
      originLine(options?.parent),
      lens.current_frame && `Current frame: ${clip(lens.current_frame, 1200, "… [shortened; read this Thread's README.md for the full frame]")}`,
      lens.goal && `Goal: ${clip(lens.goal, 1200, "… [shortened; read this Thread's _agent/agreement.md for the full goal]")}`,
      lens.done_when && `Done when: ${clip(lens.done_when, 1200, "… [shortened; read this Thread's _agent/agreement.md for the full criterion]")}`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const shared = options?.share ? shareLine(options.share) : undefined;
  const context = `${rung === "full" ? thread.name : clip(thread.name, 200)} (${singleLine(thread.path, Number.MAX_SAFE_INTEGER)})\n${rung === "full" ? thread.summary : clip(thread.summary, 400)}\n${thread.closed === "unknown" ? "closed: unknown" : thread.closed ? "closed" : "open"} · ${thread.allPosts.length} posts${shared ? `\n${shared}` : ""}\n${clip(currentMapLine(thread), 600)}${thread.allPosts.length ? `\n${AUTHOR_CLAIM_NOTE}` : ""}`;
  const stateOf = (p: LocalThread["posts"][number]): string => { const state = options?.share?.states.get(p.path); return state ? ` · ${STATE_WORDS[state]}` : ""; };

  if (rung === "summary") {
    const parts = [context];
    if (options?.parent) {
      const p = options.parent;
      parts.push(`Parent post: ${p.id ?? p.attached_to}${p.slug ? ` (${p.slug})` : ""}${p.name ? ` · ${clip(p.name, 200)}` : ""}${p.summary ? `\n  ${clip(p.summary, 400)}` : ""}`);
      const origin = originLine(p);
      if (origin) parts.push(origin);
    }
    if (thread.about.length) parts.push(`About: ${clip(thread.about.map(attachmentText).join(", "), 600)}`);
    if (options?.currentMapPost) {
      const p = options.currentMapPost;
      parts.push(`Current Map post: ${singleLine(p.id, 120)} · ${singleLine(p.kind, 60)} · ${singleLine(p.date ?? "undated", 60)} · ${clip(singleLine(p.frontmatter.name ?? p.id, 200), 200)} · ${claimedWriter(p.frontmatter)}\n  ${clip(singleLine(p.frontmatter.summary ?? "(no summary)", 400), 400)}`);
    }
    if (options?.filtered && posts.length) {
      parts.push(
        posts
          .map(
            (p) =>
              `${p.id} · ${p.kind} · ${p.date ?? "undated"} · ${clip(p.frontmatter.name ?? p.id, 200)} · in_reply_to ${p.inReplyTo.join(", ") || "—"} · ${claimedWriter(p.frontmatter)}${stateOf(p)}${p.marks?.length ? ` · marks: ${p.marks.map((m) => `${markText(m)}`).join(", ")}` : ""}\n  ${clip(p.frontmatter.summary ?? "(no summary)", 400)}`,
          )
          .join("\n\n"),
      );
    }
    return parts.join("\n\n");
  }

  if (rung === "children") {
    const parts = [context];
    if (options?.parent) {
      parts.push(`Parent: ${clip(options.parent.attached_to, 400)}${options.parent.slug ? ` (${options.parent.slug})` : ""}`);
      const origin = originLine(options.parent);
      if (origin) parts.push(origin);
    }
    const branches = options?.branches ?? [];
    if (branches.length) {
      parts.push(`Branches (${branches.length} of ${options?.branchTotal ?? branches.length}):\n${branches.map((b) => `  ${clip(b.root_name, 200)} (${b.root_id}) → ${clip(b.tip_name, 200)} (${b.tip_id}) · ${b.count} posts`).join("\n")}`);
    }
    if (options?.childThreads && options.childThreads.length > 0) {
      const childLines = options.childThreads.map(
        (c) => `  ${c.slug}  ${clip(c.name, 200)}\n    attached to ${c.attached_to_post_id ?? c.attached_to} · ${c.count} posts · ${c.closed === "unknown" ? "closed: unknown" : c.closed ? "closed" : "open"}${c.latest_activity_at ? ` · latest: ${c.latest_activity_at}` : ""}\n    summary: ${clip(c.summary || "(no summary)", 200)}`,
      );
      parts.push(`Child Threads (${options.childThreads.length} of ${options.childThreadTotal ?? options.childThreads.length} known):\n${childLines.join("\n")}`);
    }
    if (options?.childWarnings) parts.push(`Child Thread lookup incomplete: ${options.childWarnings} unreadable sibling(s).`);
    return parts.join("\n\n");
  }

  return [
    context,
    ...posts.map(
      (p) =>
        `\n${p.id} · ${claimedWriter(p.frontmatter)} · ${p.kind}${stateOf(p)}${p.inReplyTo.length ? ` ↳ ${p.inReplyTo.join(", ")}` : ""}${p.frontmatter.tags?.length ? ` · tags: ${p.frontmatter.tags.join(", ")}` : ""}${p.to?.length ? ` · asks: ${p.to.join(", ")}` : ""}\n${p.frontmatter.name ?? ""}\n${p.body}${p.marks?.length ? `\nMarks: ${p.marks.map((m) => `${markText(m)}`).join(", ")}` : ""}`,
    ),
  ].join("\n");
}
/** The caller of a selected cross-Space post, by its own Agreement: its name, and its address when it is an agent's. */
function selectedWriter(): { name: string; address?: string } {
  const cwd = realpathSync(process.cwd());
  const prefix = spawnSync(gitBinary(), ["rev-parse", "--show-prefix"], { cwd, encoding: "utf8", env: sanitizedGitEnvironment() });
  // Derive the checkout root from native cwd, not Git's differently spelled
  // --show-toplevel (Windows). Never ascend into a parent checkout's Agreement.
  const boundary = prefix.status === 0
    ? prefix.stdout.trim().split("/").filter(Boolean).reduce((at) => dirname(at), cwd)
    : cwd;
  let at = cwd;
  while (true) {
    const pathFromRoot = relative(boundary, at);
    const outsideRoot = pathFromRoot === ".." || pathFromRoot.startsWith(`..${sep}`) || isAbsolute(pathFromRoot);
    if (outsideRoot) break;
    const agentDir = join(at, "_agent");
    const agreement = join(agentDir, "agreement.md");
    if (existsSync(agentDir) || existsSync(agreement)) {
      if (!existsSync(agentDir) || lstatSync(agentDir).isSymbolicLink() || !lstatSync(agentDir).isDirectory() ||
          !existsSync(agreement) || lstatSync(agreement).isSymbolicLink() || !lstatSync(agreement).isFile()) {
        throw new Error("Caller POV needs a regular _agent/agreement.md with a name to author a selected Thread post.");
      }
      const agent = agentIn(readFileSync(agreement, "utf8"), true);
      if (!agent) throw new Error("The caller's Agreement needs an agent name. Nothing was written.");
      return agent;
    }
    if (at === boundary) break;
    at = dirname(at);
  }
  throw new Error("Selected Thread posts require the caller's own _agent/agreement.md with a name; no git-author fallback.");
}
export const threadsCommand: CommandDef = {
  name: "threads",
  description: "List, read and write local or hosted Threads (local posts stay in Git)",
  usage: "ideaspaces threads <list|recent|open|read|new|post|send|reply|members|add|remove|ack|close|rename|locate|launch-text|home-text|here|attach|render|check|init|push|capabilities> ...",
  help: "For hosted new or send, --home map:<id> places the Thread in a hosted Space. Placement is not a grant and does not add a Map member. Local and remote Spaces remain independent; local Threads do not accept --home.\n\n" +
    "launch-text builds the text a session starts with when it is launched from a post of a local Thread, in the four parts a home shows, in this order (AX, v26 msg_d3dd2542). Part 1, what this place is about: the Thread's Agreement in full, as it is now, up to the protocol's 12,288 bytes and its summary and headings past them (not repeated when --pov is that Thread's own folder), each Note it links for its terms in full (a .md directly in an _agent/ folder of the Space, not an Agreement or a skill), its skills (_agent/skills/*.md) in full, and where it sits; --json's head counts them. Part 2, who's here: one line per actor and what they are to it (the person, you, who holds it, who listens). Part 3, what happens and what needs me: For you (open asks to you and replies to you since the snapshot), the card the launch started from, loaded whole, the snapshot in one line and the posts since it one line each, and who's working now and lately (the app's conversations here, with their titles). Part 4, the subthreads, one row each. Then the rest, one line of pointers: the Map, the older posts, the conversations. " +
    "A Thread with no Map still launches (the human, 2026-12-16): the opening post stands where the snapshot would and comes whole, the newest few posts after it come whole, and the post launched from is the card (`map_post.origin` is `none`); `--package` and `--member` need a Map and say so. The snapshot is the post's own Map when the post launched from carries one; else the Thread's current Map (the newest post that carries one, of any kind, else the opening post's). The Map is not read: the rest names it, and look or `ideaspaces map <note>` opens it. The card is the post launched from, or the post the Map's member names: the Map's own post, a post either is attached to, else the Note the Thread is about (read alone in the Map at its declared depth); --member <ordinal> names another. Who you are comes from --facts' you or --pov; --facts <json> adds the app's half (its conversations, who's working, who listens). Any other Thread's Agreement is one line and where to read it. " +
    "One builder (the human, 2026-12-16 14:29): every launch from a post gives the post whole; the history is progressive (the human, 2026-12-16 15:53): the newest three posts whole and one line counting the rest with how to pull more (look, `threads open`, `search`); `--history <n>` sets how many are loaded whole; the post's own Map, when it carries one, at the depths its author wrote (`--package` now only insists on one); the Thread's frame; the newest few posts whole; the Thread repo's HEAD as the pin; and a line saying what it gave and how to get more. A launch has no size limit (the human, 2026-12-16: \"allow for context closing and reload to have no limit\"): nothing is lowered, dropped or cut for size. The head and the card come whole; every post since the snapshot is one line; the lists (who's here, subthreads, conversations) keep their own counts. --chosen says whoever launches named the post: its own Map is then read at its authors' depths even when it is the Thread's newest Map; leave it out for a post the host picked, which gets the Map as a pointer when it is the newest. --session-reach <json> is the launched session's reach ({\"folders\": [[real paths], …], \"appData\": [real paths], \"agent\": name}): each Map member is checked by its real path in the checkout that is read, and one outside a folder of every layer, or inside app data, is one line saying why, with none of its content (cut kind withheld); a card outside it is refused. With --package the Map is a package handed to the session (Continue from here): it is read under the card at the depths its author wrote; --budget <chars> is for an agent that wants it smaller, and lowers the Map to fit, last member first. launch-text returns the text whatever its size; past what one command-line argument takes here (over_runtime_bound), agent run hands the runtime the text as a file instead. Anything not listed is named, with where to read it. Reads the card at its authored pin and writes nothing. " +
    "home-text is the same four parts for a session launched from a Space's home, with no Thread: the Space's Agreement whole and its skills one line each; the person and the Space's agents; For you across every Thread (the Inbox's open asks to you and replies you haven't seen) and who's working; the Threads that moved in the last 14 days, newest first; then the rest (the Space's Map with --map, every Thread). --space names a folder of the Space (default: here). It writes nothing.",
  subcommands: {
    capabilities: "ideaspaces threads capabilities --json",
    list: "ideaspaces threads list [<directory>] [--depth name|summary|full] [--new|--unread] [--hosted] [--limit <n>] [--cursor <cursor>] [--reader <name>]",
    recent: "ideaspaces threads recent [--cursor <cursor>] [--reader <name>] [--limit <n>]",
    inbox: "ideaspaces threads inbox [--as <names>] [--reader <name>] [--limit <n>] [--hosted] [--only-reader-ends <thread>,…] [--cutover <instant|none>] [--ended-days <n>] | --readers <name>[|<address>],<name>… [--cutover <instant|none>]",
    ...Object.fromEntries(["open", "read"].map((verb) => [verb,
      `ideaspaces threads ${verb} <slug|path> [--depth name|summary|children|surface|full] [--post <id>] [--since <date|activity-id>] [--limit <n>] [--order older|newer] [--new] [--ack | --ack-unread] [--reader <name>] [--agreement summary|full] [--map <file> --member <n> [--checkout <root>]] [--pin <sha> --position <path>]\n       ideaspaces threads ${verb} x_<id> [--limit <n>] [--cursor <cursor>]`])),
    new: "ideaspaces threads new <slug> --about <title> [--summary <line>] [--attached-to <post>] [--link <type>:<id>[,…]] [--map <file>] [--message <words> [--to <names>] [--author <name>]]\n       ideaspaces threads new <slug> --from-note <note.md> [--about <title>] [--attached-to <post>] [--link <type>:<id>[,…]]\n       ideaspaces threads new --hosted --name <title> --summary <text> --message <text> [--home map:<id>] [--recipients <handles-or-emails>] [--map <file>] [--tags <labels>] [--post-id <id>]",
    post: "ideaspaces threads post <slug|path> --message <text> [--reply-to <id>] [--to <names>] [--kind <kind>] [--mark <value>] [--supersedes <id>] [--author <name>] [--name <title>] [--summary <text>] [--tags <labels>] [--map <file> [--member <n> --checkout <root>]] [--no-check-links] [--no-commit]\n       ideaspaces threads post x_<id> --message <text> [--reply-to <id>] [--to @handle,agent:n_…] [--name <title>] [--summary <text>] [--map <file>] [--tags <labels>] [--post-id <id>]",
    send: "ideaspaces threads send <@handle|email> --name <title> --summary <text> --message <text> [--home map:<id>] [--map <file>] [--tags <labels>] [--post-id <id>]",
    ...MEMBER_USAGE,
    reply: "ideaspaces threads reply x_<id> --reply-to <id> --message <text> [--name <title>] [--summary <text>] [--map <file>] [--tags <labels>] [--post-id <id>]",
    ack: "ideaspaces threads ack <slug|path> (--through <id|latest> | --post <id>) [--reader <name>]\n       ideaspaces threads ack --recent <cursor> [--reader <name>]\n       ideaspaces threads ack x_<id> (--cursor <cursor>|--seq <n>)",
    close: "ideaspaces threads close <slug|path> --message <text> [--reply-to <id>] [--author <name>] [--name <title>] [--summary <text>] [--map <file>] [--no-commit]\n       ideaspaces threads close x_<id> --message <text> [--post-id <id>] [--yes]",
    rename: "ideaspaces threads rename x_<id> --name <title> --summary <text> --message <text> [--post-id <id>]",
    locate: "ideaspaces threads locate <opening-id> <repo-root> [<repo-root> ...]",
    "launch-text": "ideaspaces threads launch-text <slug|path> --post <id> [--member <n>] [--pov <agent-folder>] [--budget <chars>] [--history <n>] [--facts <json>] [--note-depth summary] [--package] [--chosen] [--session-reach <json>] [--json]",
    "home-text": "ideaspaces threads home-text [--space <folder>] [--pov <agent-folder>] [--facts <json>] [--map <space-map>] [--json]",
    here: "ideaspaces threads here <slug|path> [--you <name>] [--before <id|moment>] [--facts <json>] [--agreement-above] [--json]",
    attach: "ideaspaces threads attach <slug|path> <post> --message <text> [--author <name>]",
    render: "ideaspaces threads render <slug|path>",
    check: "ideaspaces threads check [<slug|path>] [--strict]",
    init: "ideaspaces threads init",
    push: "ideaspaces threads push --remote <team-remote>",
  },
  examples: [
    "ideaspaces threads capabilities --json  # integrations refuse a stale CLI before any remote call",
    "ideaspaces threads list [--new|--unread]  # local Threads plus all accessible hosted Threads; Unread is the web's count",
    "ideaspaces threads list --hosted [--limit 50] [--cursor <cursor>] [--unread]  # one page, no implicit ack",
    "ideaspaces threads open x_<id> [--limit 50] [--cursor <cursor>]  # read is an alias",
    "ideaspaces threads new --hosted --name 'Title' --summary 'One line' --message 'Opening' [--home map:<id>] [--recipients '@handle,email@example.org'] [--map context.map.md] [--tags label] [--post-id msg_id]",
    "ideaspaces threads send @handle [--home map:<id>] --name 'Title' --summary 'One line' --message 'Opening' [--map context.map.md] [--tags label]  # alias of new --hosted --recipients; to someone new it's a knock: text only, up to 1,000 characters, alone, and nobody posts until they let you in",
    "ideaspaces threads members x_<id>  # who is in it, its agents, pending invitations, and the link someone knocks from",
    "ideaspaces threads add x_<id> @ann,@bo [--access view] [--agents n_<agent>]  # its owner adds people by @handle or sets their level; someone new to you knocks instead",
    "ideaspaces threads remove x_<id> @ann  # or agent:n_<agent>, or a pending invitation's inv_ id",
    "ideaspaces threads reply x_<id> --reply-to msg_parent --message 'Reply' [--map context.map.md] [--tags label] [--post-id msg_id]  # alias of post; old n_ parents are not accepted",
    "ideaspaces threads ack x_<id> --cursor <cursor from open>  # or --seq <n>; reading never acknowledges",
    "ideaspaces threads ack <slug|path> --through <post-id|latest> [--reader <name>]  # a local read position; other readers keep theirs",
    "ideaspaces threads ack <slug|path> --post <post-id> [--reader <name>]  # that one post seen, such as a reply opened alone; nothing before it",
    "ideaspaces threads open <slug|path> --depth full --limit 30 --order newer --ack-unread [--reader <name>]  # a page, and every post new since that reader looked marked seen, named in unseen; what an app does on open",
    "ideaspaces threads inbox [--as <names>] [--reader <name>] [--hosted]  # what waits for you: posts whose to names you, open until you reply to it or mark it (a post with two parents answers both), the asker withdraws it, or the Thread closes, grouped by Thread, each with its age and what happened since as whole ids (replies, your later posts, corrections, a move); then the Threads that moved since your position (as threads recent), leaving out those only you wrote in; --hosted adds the service's unread. Who you are is worked out: this Space's person is asked as human, and an agent in its own folder by its name; a post an agent wrote is that agent's, never its person's, except its done mark on your ask, which ticks it off. --as types other names, compared exactly; a name that is one of this Space's agents brings the address its Agreement gives, so a reply it signed with that address ends your ask",
    "ideaspaces threads post <slug|path> --kind mark --mark done --reply-to <post-id> --message 'Done: …'  # a mark folds onto the one post it names (done, claimed, declined, any one line); a reader shows it on that post, not as a new line in the Thread. A path may be the Thread's absolute folder, from any folder",
    "ideaspaces threads inbox --cutover 2026-12-05T00:00:00.000Z  # for a host: asks written before this instant (by their file name) read by the earlier rule, under which any later post of yours ended them; the default is the CLI's own change of rules, and none reads every ask by today's",
    "ideaspaces threads inbox --only-reader-ends lane,budget  # for a host: in these Threads, by folder name, only you end asks to you, and an agent's done mark ends nothing",
    "ideaspaces threads inbox --ended-days 30 --json  # for a host's Ended: also the asks to you that ended in the last 30 days, by the same rule in the same read, each with the entry that ended it",
    "ideaspaces threads inbox --readers AX,Integrator|agent:n_…  # what asks each of several readers in one read, each listed apart; after | the other names a reader goes by, such as its address, which the host passes: none is taken from a post; no moved Threads",
    "ideaspaces threads recent [--cursor <cursor>] [--reader <name>] [--limit 50]  # which local Threads moved, ids and counts only; --cursor writes nothing; a reader's first look stores a baseline; the host may name the reader with IDEASPACES_READER",
    "ideaspaces threads ack --recent <cursor> [--reader <name>]  # move a reader's recent position; a look never does",
    "ideaspaces threads close x_<id> --message 'Why' [--post-id msg_id]  # preview; --yes appends a closure Note",
    "ideaspaces threads rename x_<id> --name 'Title' --summary 'One line' --message 'Why' [--post-id msg_id]  # appends a reframe Note",
    "ideaspaces threads list <directory>  # local only, no network",
    "ideaspaces threads list --json  # each local row: attached_to, owner (+ owner_source), first_post_at, newest_post_at; owner = README `owner:`/`holder:`, `Held by X` in its summary or a `Holder:` line, else the opening post's author",
    "ideaspaces threads new <slug> --about 'Title' [--summary 'What it is for'] [--attached-to post:msg_parent] [--map context.map.md]  # opens with that line; a place's first Thread without --summary opens with the line its Agreement's summary (or else its first agent's) gives; says when Git can't commit posts here",
    "ideaspaces threads new <slug> --about 'Title' --link folder:@n_…//knowledge/research,https://example.org/page  # what the Thread is about: typed links or web addresses, as written; they grant nothing",
    "ideaspaces threads new <slug> --about 'Title' --message 'What I want to talk about' [--to d-pm]  # opens with your words, signed as a post is, asking whom --to names; without --message the opening is the title",
    "ideaspaces threads new <slug> --from-note Ideas/garden.md [--attached-to post:msg_parent]  # commits the Note (that one file), opens the Thread about it, with the Note's Map pinned and the Note first, in full; a member with no depth gets summary; a Note inside a Thread goes in its notes/ folder",
    "ideaspaces threads open <slug|path> [--depth name|summary|children|surface|full] [--post msg_id] [--limit 10] [--order older|newer] [--since msg_id] [--new] [--agreement full]  # each local post says local only, committed or pushed (Git, no network)",
    `ideaspaces threads post <slug|path> --message 'Which one?' --to human,d-pm  # who the post asks: a name is matched without case against this Space's person (human, or the name they sign with), its agents and whoever wrote in the Thread, and written in one spelling; a name that matches nobody is refused with the list; someone outside is asked by @handle; it grants no access and notifies no one. On a hosted Thread (x_…), --to names by address only, @handle for a person and agent:n_… for an agent: that's who the service keeps an ask for`,
    `ideaspaces threads post <slug|path> --message 'Decision' [--reply-to msg_id|latest] [--map <note>] [--author Name] [--tags ux] [--no-check-links] [--no-commit]  # who is writing is worked out: an agent in its own folder is written beside its person, a person at a terminal by the name they sign with, and anything else carries no name; --author is for a person who types who they are; a local post is saved to history (that one file, never shared) unless --no-commit; --kind is one of ${KIND_HELP}; a label goes in --tags; a post carrying --map <note> is the Thread's current Map`,
    "ideaspaces threads close <slug|path> --message 'Rationale' [--no-commit]  # writes closed: true (beside the legacy kind closure, for older readers); committed like any local post",
    "ideaspaces threads locate msg_opening <repo-root> [<repo-root> ...]",
    "ideaspaces threads launch-text <slug|path> --post msg_id [--member <ordinal>] [--pov <agent-folder>] [--budget <chars>] [--json]  # the text a session launched from that post starts with; see --help",
    "ideaspaces threads here <slug|path> [--you <name>] [--before msg_id]  # the Here block: the Thread, what it is about, where it sits, who wrote or is asked in the last 30 days, its subthreads, each a pointer look opens; --before reads an earlier 30 days; --facts adds an app's conversations",
    "ideaspaces threads attach <slug|path> post:msg_parent --message 'Why it moves'  # one reframe carrying parent, no name or summary (the Thread keeps its own); the Agreement's attached_to is written too, for older readers",
    "ideaspaces threads open <slug|path> --map context.map.md --member 0 [--checkout /path/to/root]  # pinned selection",
    "ideaspaces threads open <slug|path> --pin <sha> --position _threads/<slug>/<post>.md",
    "ideaspaces threads render <slug|path>",
    "ideaspaces threads check [<slug|path>] [--strict]  # post files edited or deleted after they were committed (posts are immutable); exits 0 unless --strict, which exits 1 on any finding, a shallow clone, or when Git can't be read",
    "ideaspaces threads init",
    "ideaspaces threads push --remote <team-remote>",
  ],
  async run(args, flags, global) {
    const output = createOutput(global);
    // A refused index folder turns the index off for the read; said on stderr under --json only, so the text an agent
    // reads never changes (AX, v24 msg_409f891d; d-pm on Security's msg_1608d844).
    const indexOff = (index: IndexInfo | undefined) => {
      if (global.json && index?.source === "files" && index.reason === "refused") output.log(`Thread index off: ${index.detail ?? "its folder was refused"}. This read came from the files.`);
    };
    const [sub, ...rest] = args;
    try {
      if (sub === "capabilities") {
        if (rest.length || Object.keys(flags).length) throw new Error("Usage: threads capabilities --json");
        output.result(threadsCapabilities, "Hosted Threads use /threads only (no legacy exchange fallback).");
        return 0;
      }
      const hostedTarget = TAKES_THREAD_ID.has(sub ?? "") && isHostedThreadTarget(rest[0] ?? "");
      const hostedFlag = flags.hosted !== undefined;
      if (hostedFlag && flags.hosted !== true) throw new HostedError("invalid_request", "--hosted takes no value.");
      if (["posts", "expand"].includes(sub ?? "")) throw new Error(`threads ${sub} retired with the Inbox; use threads list and open.`);
      // Membership is a hosted Thread's: who is in it, and its owner adding or removing people.
      if (sub === "members" || sub === "add" || sub === "remove") {
        const arity = sub === "members" ? 1 : 2;
        const memberFlagError = hostedVerbFlagError(sub, flags);
        if (memberFlagError) throw new HostedError("invalid_request", memberFlagError);
        if (rest.length !== arity || !isHostedThreadTarget(rest[0] ?? "")) {
          throw new HostedError("invalid_request", `Usage: ${MEMBER_USAGE[sub]}`);
        }
        if (sub === "members") return await membersVerb(output, global.json, rest[0]);
        if (sub === "add") return await addVerb(output, global.json, rest[0], rest[1], flags);
        return await removeVerb(output, global.json, rest[0], rest[1]);
      }
      if ((sub === "list" || sub === "new") && hostedFlag || sub === "send" || hostedTarget && ["open", "read", "post", "reply", "close", "rename", "ack"].includes(sub ?? "")) {
        const hostedFlagError = hostedVerbFlagError(sub!, flags);
        if (hostedFlagError) throw new HostedError("invalid_request", hostedTarget ? `${hostedFlagError} ${NAMED_THREAD_HINT}` : hostedFlagError);
        if (sub === "list" || sub === "new") {
          if (rest.length) throw new HostedError("invalid_request", `threads ${sub} --hosted takes no positional target.`);
          // The person's press signs a local opening only; on the service the sign-in says who writes.
          if (sub === "new" && dropWitness()) throw new HostedError("invalid_request", "--person-fd signs a local Thread's opening words; on IdeaSpaces your sign-in says who writes. No Thread created.");
          return sub === "list" ? await listVerb(output, global.json, flags) : await newVerb(output, global.json, flags);
        }
        if (sub === "send") {
          if (rest.length !== 1) throw new HostedError("invalid_request", "Usage: threads send <@handle|email> --name <title> --summary <summary> --message <opening> [--map <Map>]");
          return await newVerb(output, global.json, { ...flags, recipients: rest[0] });
        }
        if (rest.length !== 1 || !hostedTarget) throw new HostedError("invalid_request", `threads ${sub} needs a hosted x_ Thread id.`);
        if (sub === "post" || sub === "reply") return await postVerb(output, global.json, rest[0], flags);
        if (sub === "ack") return await ackVerb(output, global.json, rest[0], flags);
        if (sub === "close" || sub === "rename") return await lifecycleVerb(output, global.json, rest[0], sub, flags, global.yes);
        return await openVerb(output, global.json, rest[0], flags);
      }
      const flagError = threadFlagError(sub ?? "", flags);
      if (flagError) throw new Error(flagError);
      if (sub === "read") return threadsCommand.run(["open", ...rest], flags, global);
      if (sub === "home-text") {
        // A Space's home, with no Thread: the same four parts a Thread's launch reads, from the Space (AX, v26 msg_d3dd2542).
        if (rest.length) throw new Error("threads home-text reads the Space you are in and takes no Thread: run it from a folder of the Space, or give one with --space <folder>. For a Thread's launch, threads launch-text <thread> --post <id>.");
        if (flags.space === true) throw new Error("--space requires a folder of the Space.");
        if (flags.pov !== undefined && !str(flags, "pov")) throw new Error("--pov requires an agent folder.");
        if (flags.map !== undefined && !str(flags, "map")) throw new Error("--map requires the Space's Map file.");
        const facts = flags.facts === undefined ? undefined : parseHereFacts(str(flags, "facts") ?? "");
        const where = str(flags, "space");
        const launch = assembleSpaceLaunchText({ ...(where ? { cwd: where } : {}), pov: str(flags, "pov"), ...(facts ? { facts } : {}), map: str(flags, "map") });
        for (const warning of launch.warnings) output.log(warning);
        if (launch.over_runtime_bound) output.log(`This launch is ${launch.bytes} bytes, past the ${MAX_LAUNCH_BYTES} one command-line argument takes on this system: agent run hands the runtime the text as a file.`);
        output.result(launch, launch.text);
        return 0;
      }
      if (sub === "launch-text") {
        if (rest.length !== 1) throw new Error("Usage: threads launch-text <slug|path> --post <msg_id> [--member <ordinal>] [--pov <agent-folder>] [--budget <chars>] [--facts <json>] [--json]");
        if (isHostedThreadTarget(rest[0])) throw new Error("threads launch-text reads a local Thread; a hosted x_ Thread has no pinned Map to launch from.");
        const post = str(flags, "post");
        if (!post) throw new Error("--post <msg_id> is required: name the post the session starts from. Run `ideaspaces threads open <thread>` to list posts.");
        let budget: number | undefined;
        if (flags.budget !== undefined) {
          const raw = str(flags, "budget") ?? "";
          if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error("--budget must be a positive integer number of characters (a package's Map budget, with --package).");
          budget = Number(raw);
        }
        let history: number | undefined;
        if (flags.history !== undefined) {
          const raw = str(flags, "history") ?? "";
          if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error("--history takes the number of the Thread's newest posts to load whole besides the card (0 for none); the rest are counted, with how to pull more. Every post as a line is not loaded: use threads open.");
          history = Number(raw);
        }
        if (flags.member !== undefined && !str(flags, "member")) throw new Error("--member requires a zero-based ordinal of the post's Map.");
        if (flags.pov !== undefined && !str(flags, "pov")) throw new Error("--pov requires an agent folder.");
        const facts = flags.facts === undefined ? undefined : parseHereFacts(str(flags, "facts") ?? "");
        const noteDepth = str(flags, "note-depth");
        if (flags["note-depth"] !== undefined && noteDepth !== "summary") throw new Error("--note-depth takes summary: a post Note without its body, and where to read it whole.");
        const launch = await assembleLaunchText({ thread: rest[0], post, member: str(flags, "member"), pov: str(flags, "pov"), budget, ...(history !== undefined ? { history } : {}), ...(facts ? { facts } : {}), ...(noteDepth ? { noteDepth: "summary" as const } : {}),
          ...(yes(flags, "package") ? { package: true } : {}), ...(yes(flags, "chosen") ? { chosen: true } : {}),
          ...(flags["session-reach"] !== undefined ? { reach: parseLaunchReach(str(flags, "session-reach") ?? "") } : {}) });
        for (const entry of launch.cut) {
          output.log(entry.kind === "depth"
            ? `Lowered [${entry.index}] ${entry.address} ${entry.declared}→${entry.effective}: ${entry.reason}`
            : entry.kind === "dropped"
              ? `Dropped [${entry.index}] ${entry.address} (declared ${entry.declared}): ${entry.reason}`
              : entry.kind === "legend"
                ? `Legend left out: ${entry.reason}`
                : entry.kind === "withheld"
                  ? `Withheld [${entry.index}] ${entry.address}: ${entry.reason}`
                  : `Posts not listed (${entry.omitted}): ${entry.reason}`);
        }
        if (launch.over_runtime_bound) output.log(`This launch is ${launch.bytes} bytes, past the ${MAX_LAUNCH_BYTES} one command-line argument takes on this system: agent run hands the runtime the text as a file.`);
        for (const entry of launch.merged) output.log(`Not repeated ${entry.address} [${entry.index}]: it is this launch's Note`);
        output.result(launch, launch.text);
        return 0;
      }
      if (sub === "here") {
        if (rest.length !== 1) throw new Error("Usage: threads here <slug|path> [--you <name>] [--before <id|moment>] [--facts <json>] [--json]");
        if (isHostedThreadTarget(rest[0])) throw new Error("threads here reads a local Thread's files; for a hosted x_ Thread, threads members lists who is in it.");
        const facts = flags.facts === undefined ? {} : parseHereFacts(str(flags, "facts") ?? "");
        const you = str(flags, "you");
        if (flags.you !== undefined && (!you || /[\r\n]/.test(you))) throw new Error("--you is one name, as `to` takes it.");
        // A Thread named by its folder is read from its own Space, wherever the command runs.
        const holder = loadThread(resolveLocalThread(rest[0], isAbsolute(rest[0]) ? dirname(dirname(rest[0])) : process.cwd()));
        const owner = threadOwner(holder);
        const files = hereFiles(holder, { ...(str(flags, "before") ? { before: str(flags, "before") } : {}), holder: owner.owner_source === "readme" ? owner.owner : null });
        const text = renderHere(files, { ...facts, ...(you ? { you } : {}) }, { agreementAbove: flags["agreement-above"] === true }).join("\n");
        output.result({ ...files, text }, text);
        return 0;
      }
      if (sub === "locate") {
        if (rest.length < 2 || !/^msg_[0-9a-f-]+$/.test(rest[0])) throw new Error("Usage: threads locate <opening-post-id> <repo-root> [<repo-root> ...]");
        const matches = [...new Map(rest.slice(1).flatMap((root) => {
          if (!existsSync(resolve(root))) throw new Error(`Repo root not found: ${root}. Supply an existing folder with _agent/agreement.md.`);
          if (lstatSync(resolve(root)).isSymbolicLink()) throw new Error(`Refusing symlink repo root: ${root}`);
          const requested = realpathSync(resolve(root));
          if (threadBase(requested) !== requested) throw new Error(`Not a repo root: ${root}. Supply the folder with _agent/agreement.md.`);
          return listLocal(requested);
        })
          .filter((thread) => thread.thread_id === rest[0]).map((thread) => [thread.path, thread])).values()];
        const status = matches.length === 1 ? "found" : matches.length ? "ambiguous" : "not_found";
        output.result({ status, thread_id: rest[0], matches: matches.map(({ path, slug, name }) => ({ path, slug, name })) },
          status === "found" ? matches[0].path : status === "ambiguous" ? `Ambiguous Thread id: ${matches.length} locations. Name the repo explicitly:\n${matches.map((t) => `- ${t.path}`).join("\n")}` : "Thread not found in the supplied repo roots.");
        return 0;
      }
      if (sub === "recent") {
        if (rest.length) throw new Error("Usage: threads recent [--cursor <cursor>] [--reader <name>] [--limit <n>]");
        if (flags.cursor === true || flags.reader === true) throw new Error("--cursor and --reader require a value.");
        if (flags.cursor !== undefined && flags.reader !== undefined) throw new Error("Use --cursor or --reader, not both: a cursor is the position you hold, a reader is one held for you.");
        const limit = flags.limit === undefined ? 50 : Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be a whole number from 1 to 500.");
        const root = threadBase();
        const reader = flags.cursor === undefined ? readerName(str(flags, "reader")) : undefined;
        const result = reader ? recentForReader(root, threadsDirectory(), reader, limit) : recentSince(root, threadsDirectory(), str(flags, "cursor"), limit);
        const shown = result.threads;
        const label = (row: MovedThread) => `${row.slug}  ${row.new_thread ? `new Thread, ${row.new_posts} posts` : row.new_posts ? `${row.new_posts} new` : "changed"}`;
        const lines = result.baseline
          ? [`Baseline set${reader ? ` for ${reader}` : ""}: nothing new yet. Later reads show what moved after this point.`]
          : shown.length ? shown.map(label) : ["Nothing moved."];
        if (shown.length < result.moved) lines.push(`Showing ${shown.length} of ${result.moved} Threads that moved; the rest stay new.`);
        if (reader && !result.baseline && shown.length) lines.push(`Move ${reader}'s position past what is shown here: ideaspaces threads ack --recent ${result.cursor}${reader === PERSON_READER ? "" : ` --reader ${reader}`}`);
        output.result({ schema: "ideaspaces.threads.recent.v1", location: "folder", hosted_checked: false, baseline: result.baseline, ...(reader ? { reader } : {}),
          threads: shown, moved: result.moved, shown: shown.length, cursor: result.cursor }, lines.join("\n"));
        return 0;
      }
      if (sub === "inbox") {
        if (rest.length) throw new Error("Usage: threads inbox [--as <names>] [--reader <name>] [--limit <n>] [--hosted], or threads inbox --readers <name>,<name>…");
        for (const flag of ["as", "reader", "limit", "readers", "only-reader-ends", "cutover", "ended-days"]) if (flags[flag] === true) throw new Error(`--${flag} requires a value.`);
        // The instant before which asks read by protocol 0.35.0's rule: the CLI's own by default, else the host's, or none.
        let cutover: string | null | undefined;
        if (flags.cutover !== undefined) {
          const value = String(flags.cutover).trim();
          if (value === "none") cutover = null;
          else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value))) cutover = new Date(value).toISOString();
          else throw new Error(`--cutover takes an instant, such as ${ASK_RULE_CUTOVER}, or none: asks written before it read by the earlier rule, under which any later post of yours ended them.`);
        }
        if (flags.readers !== undefined) {
          // Several readers, one name each, in one read: each list kept apart (AX, v24 msg_409f891d). For an app that
          // asks for each of its agents; one reader's many names stay --as.
          for (const flag of ["as", "reader", "limit", "hosted", "only-reader-ends", "ended-days"]) if (flags[flag] !== undefined) throw new Error(`--readers reads only asks, one name per reader; it takes no --${flag}. For one reader's names, moved Threads or the service, use --as.`);
          // Each reader is its name, then any other name it goes by after a |: an agent's address, which only the host knows
          // (its record, or the Agreement's id). None is worked out from a post (Security's AR-A, v24 msg_3630df5c).
          const READERS_HOW = "--readers takes 1 to 50 readers, comma-separated, each a name and, after |, the other names it goes by, such as Scout|agent:n_…; names are compared exactly.";
          const seen = new Set<string>();
          const readers: string[][] = [];
          for (const entry of str(flags, "readers")!.split(",").map((part) => part.trim()).filter(Boolean)) {
            const names = entry.split("|").map((name) => name.trim());
            if (names.some((name) => !name) || names.length > 20) throw new Error(READERS_HOW);
            if (seen.has(names[0]!)) continue;
            seen.add(names[0]!);
            readers.push([...new Set(names)]);
          }
          if (!readers.length || readers.length > 50) throw new Error(READERS_HOW);
          const result = readInboxReaders(threadBase(), threadsDirectory(), readers, cutover !== undefined ? { cutover } : {});
          indexOff(result.index);
          for (const warning of result.warnings) output.log(warning);
          const lines = result.readers.flatMap((row) => [
            row.asks.length ? `${row.reader}: asks you (${row.asks.length}):` : `${row.reader}: nothing asks you.`,
            ...row.asks.map((ask) => `  ${ask.slug}  ${ask.post.id} · ${ask.post.author ?? "unknown"} · to ${ask.matched.join(", ")}\n    ${ask.post.name ?? ask.post.excerpt}`),
          ]);
          if (result.readers.some((row) => row.asks.length)) lines.push(ANSWER_LINE);
          output.result({ schema: "ideaspaces.threads.inbox-readers.v1", readers: result.readers,
            sides: { local: { complete: result.warnings.length === 0, ...(result.warnings.length ? { warnings: result.warnings } : {}) } }, index: result.index }, lines.join("\n"));
          return 0;
        }
        // Who is reading is worked out unless it is typed: an agent in its folder, else the Space's person,
        // human. Never the name the person set, which entries they did not write also carry (who-is-writing.ts).
        const typed = str(flags, "as")?.split(",").map((name) => name.trim()).filter(Boolean) ?? [];
        if (flags.as !== undefined && !typed.length) throw new Error("--as names who you are in a post's to: <name>[,<name>…], every name you go by. Leave it out to read as this Space's person, or as the agent whose folder you are in.");
        const asTyped = typed.length ? withAgentAddresses(typed, threadBase()) : undefined;
        for (const warning of asTyped?.warnings ?? []) output.log(warning);
        const names = asTyped ? asTyped.names : whoIsReading();
        const limit = flags.limit === undefined ? 50 : Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("--limit must be a whole number from 1 to 500.");
        const reader = readerName(str(flags, "reader"));
        // The host's own setting, passed as given: where only the reader ends asks (the protocol's onlyReaderEnds).
        let onlyReaderEnds: Set<string> | undefined;
        if (flags["only-reader-ends"] !== undefined) {
          const slugs = String(flags["only-reader-ends"]).split(",").map((slug) => slug.trim());
          if (!slugs.length || slugs.some((slug) => !slug || slug.startsWith(".") || /[\\/]/.test(slug))) throw new Error("--only-reader-ends takes the folder names of this Space's Threads, comma-separated, such as lane,budget: in those, only you end asks to you.");
          onlyReaderEnds = new Set(slugs);
        }
        // Ended (a host's): the asks that ended in these last days, read with the open ones.
        let endedSince: number | undefined;
        if (flags["ended-days"] !== undefined) {
          const days = Number(flags["ended-days"]);
          if (!Number.isInteger(days) || days < 1 || days > 90) throw new Error("--ended-days must be a whole number of days from 1 to 90.");
          endedSince = Date.now() - days * 86_400_000;
        }
        const result = readInbox(threadBase(), threadsDirectory(), names, reader, limit, { ...(onlyReaderEnds ? { onlyReaderEnds } : {}), ...(cutover !== undefined ? { cutover } : {}), ...(endedSince !== undefined ? { endedSince } : {}) });
        indexOff(result.index);
        for (const warning of result.warnings) output.log(warning);
        // Hosted: what's new on the service's read positions. Its posts don't carry to yet, so no hosted asks.
        type HostedRow = { source: "hosted"; id: string; name: string; unread_count: number; last_post_at?: string | null };
        let hosted: HostedRow[] = [];
        let hostedState: { state: "ok" | "not_checked" | "unavailable"; message?: string } = { state: "not_checked" };
        const config = yes(flags, "hosted") ? peekConfig() : undefined;
        if (yes(flags, "hosted") && !config) hostedState = { state: "unavailable", message: isHostAuth() ? "This call came without the app's sign-in (--token-fd); remote work runs on it." : "Not logged in; run ideaspaces login." };
        if (config) {
          try {
            let cursor: string | undefined;
            const pages = new Set<string>();
            do {
              if (pages.size >= 100) throw new HostedError("invalid_response", "Hosted list exceeded 100 pages; the unread list is incomplete.");
              const page = await hostedListPage(config, { limit: 200, ...(cursor ? { cursor } : {}) });
              hosted.push(...page.threads.filter((row: any) => row.unread_count > 0).map((row: any) => ({ source: "hosted" as const, id: row.id, name: row.name, unread_count: row.unread_count,
                ...(row.last_post_at !== undefined ? { last_post_at: row.last_post_at } : {}) })));
              cursor = page.next_cursor ?? undefined;
              if (cursor && pages.has(cursor)) throw new HostedError("invalid_response", "Service repeated a Thread list cursor; the unread list is incomplete.");
              if (cursor) pages.add(cursor);
            } while (cursor);
            hostedState = { state: "ok" };
          } catch (error) {
            hosted = []; // never a partial account list
            hostedState = { state: "unavailable", message: error instanceof Error ? error.message : String(error) };
            output.log(`Hosted Threads unavailable: ${hostedState.message}`);
          }
        }
        const lines = [
          ...inboxAskLines(result.asks, result.by_thread),
          ...inboxReplyLines(result.replies, result.moved.cursor),
          result.moved.baseline ? `Baseline set for ${reader}: later reads show what moved after this point.`
            : result.moved.threads.length ? `Moved (${result.moved.threads.length}${result.moved.moved > result.moved.threads.length ? ` of ${result.moved.moved}` : ""}):` : "Nothing moved.",
          ...result.moved.threads.map((row) => `  ${row.path}  ${row.new_thread ? `new Thread, ${row.new_posts} posts` : row.new_posts ? `${row.new_posts} new` : "changed"}${row.newest ? ` · newest ${row.newest.id}${row.newest.name ? ` · ${singleLine(row.newest.name)}` : ""}` : ""}`),
          ...(result.moved.yours ? [`  (${result.moved.yours} more Thread${result.moved.yours === 1 ? "" : "s"} moved only by your own posts: not listed.)`] : []),
          ...hosted.map((row) => `  ${row.id}  ${row.unread_count} unread · ${row.name} · hosted`),
          ...(result.asks.length ? ["", READ_LINE, ANSWER_LINE] : []),
          ...(result.ended ? [`Ended in the last ${String(flags["ended-days"])} days: ${result.ended.length}.`] : []),
        ];
        output.result({ schema: "ideaspaces.threads.inbox.v1", reader, as: names, asks: result.asks, by_thread: result.by_thread, ...(result.ended ? { ended: result.ended } : {}), replies: result.replies, moved: result.moved,
          hosted: hostedState.state === "ok" ? hosted : [], sides: { local: { complete: result.warnings.length === 0, ...(result.warnings.length ? { warnings: result.warnings } : {}) }, hosted: hostedState }, index: result.index },
          lines.join("\n"));
        return 0;
      }
      if (sub === "ack") {
        for (const flag of ["through", "recent", "reader", "post"]) if (flags[flag] === true) throw new Error(`--${flag} requires a value.`);
        const reader = readerName(str(flags, "reader"));
        if (flags.recent !== undefined) {
          if (rest.length || flags.through !== undefined || flags.post !== undefined) throw new Error("Usage: threads ack --recent <cursor> [--reader <name>]");
          acknowledgeRecent(threadBase(), reader, str(flags, "recent")!);
          output.result({ schema: "ideaspaces.threads.recent-ack.v1", reader, cursor: str(flags, "recent") }, `Moved ${reader}'s recent position.`);
          return 0;
        }
        const usage = "Usage: threads ack <slug|path> (--through <post-id|latest> | --post <post-id>) [--reader <name>]";
        if (rest.length !== 1) throw new Error(usage);
        const through = str(flags, "through");
        const one = str(flags, "post");
        if (through !== undefined && one !== undefined) throw new Error(`--through marks every post up to one; --post marks one alone. Say one of them. ${usage}`);
        if (!through && !one) throw new Error(`Say how far you read, so nothing unseen is marked read. ${usage}`);
        const thread = loadThread(resolveLocalThread(rest[0]));
        if (one !== undefined) {
          // One post alone, a mark among them: a reply opened by itself is seen without the posts before it.
          if (!thread.allPosts.some((post) => post.id === one)) throw new Error(`Post ${one} is not in this Thread.`);
          acknowledge(thread, [{ id: one }], reader);
          output.result({ schema: "ideaspaces.local-thread.ack.v1", path: thread.path, reader, position: one, acknowledged: 1 }, `Marked ${one} read for ${reader}.`);
          return 0;
        }
        const at = through === "latest" ? thread.posts.length - 1 : thread.posts.findIndex((post) => post.id === through);
        if (at < 0) throw new Error(through === "latest" ? "This Thread has no posts to acknowledge." : `Post ${through} is not in this Thread's timeline.`);
        const posts = thread.posts.slice(0, at + 1);
        // The marks folded on those posts are read with them, as a read that acknowledges marks them.
        acknowledge(thread, [...posts, ...posts.flatMap((post) => post.marks ?? [])], reader);
        output.result({ schema: "ideaspaces.local-thread.ack.v1", path: thread.path, reader, position: posts[at].id, acknowledged: posts.length },
          `Marked ${posts.length} posts read for ${reader}, through ${posts[at].id}.`);
        return 0;
      }
      if (sub === "list") {
        if (flags.depth === "children" || flags.depth === "surface") throw new Error("threads list supports name, summary or full; use threads open for a Thread rung.");
        if (rest.length > 1 || (rest.length && str(flags, "space"))) throw new Error("Usage: threads list [<dir>] [--new|--unread] (or --hosted --limit <n> --cursor <cursor>)");
        if (flags.limit !== undefined || flags.cursor !== undefined) throw new HostedError("invalid_request", "--limit and --cursor on list require --hosted; use threads list <directory> for local-only listing.");
        const newOnly = yes(flags, "new") || yes(flags, "unread");
        const rung = depth(flags, "summary");
        const space = str(flags, "space");
        if (space || flags.kind !== undefined || flags.since !== undefined) throw new Error("Inbox list filters retired; use threads list --hosted [--unread] [--cursor <cursor>] or an explicit local directory.");
        if ((flags.limit !== undefined || flags.cursor !== undefined || flags.unread !== undefined) && rest.length) throw new Error("Hosted list paging and --unread cannot be combined with a local directory.");
        const cwd = rest[0] ? resolve(rest[0]) : process.cwd();
        let local: ReturnType<typeof localRows> = [];
        let localThreads: LocalThread[] = [];
        let localWarnings = 0;
        let index: IndexInfo | undefined;
        const warn = (message: string) => { output.log(message); localWarnings++; };
        if (!space) {
          try {
            // Bodies come only from the files; every other rung can be answered by the index (v24 4.8).
            if (rung === "full") localThreads = listLocal(cwd, warn);
            else {
              const base = threadsDirectory(cwd);
              if (existsSync(base)) {
                const listed = listIndexed(base, threadBase(cwd), warn);
                localThreads = listed.threads;
                index = listed.index;
                indexOff(index);
              }
            }
            for (const thread of localThreads) {
              reportThreadWarnings(thread, output);
              localWarnings += thread.unreadablePosts.length;
            }
            local = localRows(localThreads, newOnly, warn, readerName(str(flags, "reader")));
          } catch (error) {
            // Outside a Space, hosted listing still works. A malformed Thread or
            // cursor inside a Space is not an empty list — fail visibly.
            if (rest.length || !(error instanceof NoAgreementError)) throw error;
          }
        }
        const config = peekConfig();

        let hosted: Array<{ source: "hosted"; id: string; name: string; summary?: string; closed: boolean; unread_count: number; last_post_at?: string | null }> = [];
        let hostedChecked = false;
        let hostedError: string | undefined;
        if (config && !rest.length) {
          try {
            // Default list drains all pages so --new/--unread includes the whole account.
            // Explicit cursor/limit paging is available through list --hosted.
            let cursor: string | undefined;
            const seen = new Set<string>();
            do {
              if (seen.size >= 100) throw new HostedError("invalid_response", "Hosted list exceeded 100 pages; use threads list --hosted with cursor paging. No complete Unread list is claimed.");
              const page = await hostedListPage(config, { limit: 200, ...(cursor ? { cursor } : {}) });
              hosted.push(...page.threads.filter((t: any) => !(newOnly || flags.unread) || t.unread_count > 0).map((t: any) => ({ ...t, source: "hosted" as const })));
              cursor = page.next_cursor ?? undefined;
              if (cursor && seen.has(cursor)) throw new HostedError("invalid_response", "Service repeated a Thread list cursor; listing is incomplete.");
              if (cursor) seen.add(cursor);
            } while (cursor);
            hostedChecked = true;
          } catch (error) {
            if (!local.length) throw hostedFailure(error);
            hostedError = error instanceof Error ? error.message : String(error);
            hosted = []; // Never render a partial account list alongside healthy local rows.
            output.log(`Hosted Threads unavailable: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const rows = [...local, ...hosted].filter((row) => !yes(flags, "open") || row.closed !== true).sort((a, b) => activityOf(b) - activityOf(a)).map((row) => {
          if (rung === "name") return { source: row.source, id: row.id, name: row.name,
            ...(row.source === "local" ? { closed: row.closed, slug: row.slug, thread_id: row.thread_id, latest_activity_at: row.latest_activity_at, parent: row.parent, attached_to: row.attached_to, parent_source: row.parent_source, about: row.about, name_source: row.name_source, owner: row.owner, owner_source: row.owner_source, first_post_at: row.first_post_at, newest_post_at: row.newest_post_at } : { unread_count: row.unread_count, ...(row.closed !== undefined ? { closed: row.closed } : {}) }) };
          if (rung === "full" && row.source === "local") {
            return { ...row, posts: localThreads.find((thread) => thread.path === row.id)?.posts ?? [] };
          }
          return row;
        });
        const text = rows.map((row) => {
          if (rung === "name") return `${row.id}  ${row.name}${(row.closed === true ? " · closed" : "") + ("unread_count" in row && row.unread_count ? ` · ${row.unread_count} unread` : "")}${"closed" in row && row.closed === "unknown" ? " · closed: unknown" : ""}`;
          if (rung === "full" && "posts" in row && Array.isArray(row.posts)) {
            const thread = localThreads.find((candidate) => candidate.path === row.id)!;
            return localText(thread, row.posts, "full");
          }
          if (rung === "full" && "text" in row && typeof row.text === "string") return row.text;
          return `${row.id}  ${row.name}${(row.closed === true ? " · closed" : "") + ("unread_count" in row && row.unread_count ? ` · ${row.unread_count} unread` : "")}${"closed" in row && row.closed === "unknown" ? " · closed: unknown" : ""}\n  ${"summary" in row ? row.summary : ""} · ${row.source}`;
        }).join("\n\n");
        const hint = !config && !rest.length ? isHostAuth()
          ? "\nHosted Threads not checked: this call came without the app's sign-in (--token-fd)."
          : "\nHosted Threads not checked (not logged in; run `ideaspaces login`)." : "";
        output.result({ schema: "ideaspaces.threads.list.v2", threads: rows, hosted_checked: hostedChecked, ...(hostedError ? { hosted_error: hostedError } : {}), local_complete: localWarnings === 0, ...(index ? { index } : {}) }, (text || "No local Threads here.") + (hostedError ? `\nHosted Threads unavailable: ${hostedError}` : "") + (localWarnings ? `\nLocal Thread listing incomplete: ${localWarnings} unreadable item(s).` : "") + hint);
        return newOnly && hostedError ? 1 : 0;
      }
      if (sub === "new") {
        const fromNoteFlag = flags["from-note"];
        if (fromNoteFlag !== undefined && (typeof fromNoteFlag !== "string" || !fromNoteFlag.trim())) throw new Error("--from-note requires the path of a Markdown Note. No Thread created.");
        const fromNote = typeof fromNoteFlag === "string" ? fromNoteFlag.trim() : undefined;
        if (rest.length !== 1 || (!str(flags, "about") && !fromNote)) throw new Error("Usage: threads new <slug> --about <title> [--summary <line>] [--attached-to <type>:<id>] [--map <pinned-note>] [--message <words> [--to <names>]], or threads new <slug> --from-note <note.md> [--about <title>] [--attached-to <post>]");
        if (fromNote && flags.map !== undefined) throw new Error("--from-note opens the Thread with the Note's own Map; omit --map, or put the members in the Note's map block. No Thread created.");
        if (fromNote && flags.summary !== undefined) throw new Error("--from-note opens the Thread with the Note's own summary; omit --summary, or change the Note's. No Thread created.");
        const attachedTo = str(flags, "attached-to");
        if (flags["attached-to"] === true) throw new Error("--attached-to requires a <type>:<id> value. No Thread created.");
        // What the Thread is about: typed links or web addresses, as written (v24 4.13). A post is a parent, in --attached-to.
        const links = flags.link === undefined ? [] : threadLinks(flags.link);
        if (flags.map !== undefined && !str(flags, "map")?.trim()) throw new Error("--map requires a pinned moment Map note; no Thread created.");
        const summaryFlag = flags.summary === undefined ? undefined : str(flags, "summary")?.trim();
        if (flags.summary !== undefined && (!summaryFlag || /[\r\n]/.test(summaryFlag) || [...summaryFlag].length > LINE_LIMIT)) {
          throw new Error(`--summary must be one line of at most ${LINE_LIMIT} characters: what the Thread is for. No Thread created.`);
        }
        // The opening in the writer's own words: `--message` is the opening post's body,
        // signed by who writes it, as `threads post` signs, and `--to` says whom it asks. Without it, the opening is the title.
        for (const flag of ["message", "to", "author"]) if (flags[flag] === true) throw new Error(`--${flag} requires a value. No Thread created.`);
        const words = typeof flags.message === "string" ? flags.message : undefined;
        if (words !== undefined && !words.trim()) throw new Error("--message is the words that open the Thread; it can't be empty. No Thread created.");
        if (words !== undefined && fromNote) throw new Error("--from-note opens the Thread with the Note; omit --message, and post your words after it. No Thread created.");
        const askedFlag = typeof flags.to === "string" ? flags.to.split(",").map((name) => name.trim()) : undefined;
        if (words === undefined && (askedFlag || flags.author !== undefined)) throw new Error("--to and --author go with --message: whom the opening words ask, and who wrote them. No Thread created.");
        // A press is for words: one passed without any is refused, never left unspent while the title is written.
        if (words === undefined && dropWitness()) throw new Error("--person-fd signs the opening words; pass them with --message. No Thread created.");
        if (fromNote || words !== undefined) preflightThread(rest[0]!, str(flags, "about"), attachedTo); // Before the Note's commit or the witness, so a bad slug or link writes nothing.
        // Who writes the opening and whom it asks: worked out before the folder is made, so a refusal leaves nothing half made.
        let opener: { author?: string; writtenBy?: { agent: string; name: string }; note?: string } | undefined;
        if (words !== undefined) {
          const at = join(threadsDirectory(), rest[0]!);
          if (askedFlag) matchAsked(validateAddressees(askedFlag), at, []);
          const person = witnessedPerson({ thread: at, replyTo: OPENING_REPLY_TO, kind: "post", body: words, ...(askedFlag ? { to: askedFlag } : {}) });
          if (person !== undefined && flags.author !== undefined) throw new Error("--person-fd names who is writing; omit --author. No Thread created.");
          opener = person !== undefined ? { author: person } : whoIsWriting(str(flags, "author"), at);
        }
        // The Note is committed before the folder is made: the opening Map pins it at that commit.
        const note = fromNote ? prepareNoteForThread(fromNote, process.cwd(), str(flags, "about")) : undefined;
        const title = str(flags, "about") ?? note!.name;
        const openingMap = note ? note.map : str(flags, "map") ? loadLocalThreadMap(str(flags, "map")!) : undefined;
        // A place's first Thread opens with what the place is for, unless the person said: never the title alone.
        // A Thread is a folder in _threads/; loose files there (a README, a .DS_Store) are no Thread yet.
        const threadsHere = threadsDirectory();
        const first = !existsSync(threadsHere) || !readdirSync(threadsHere, { withFileTypes: true }).some((entry) => entry.isDirectory());
        const derived = summaryFlag || note || !first ? undefined : placeLine(threadBase());
        const line = summaryFlag ?? derived?.line;
        if (openingMap !== undefined) validateThreadMomentMap(openingMap); // Before createThread mutates the folder.
        let thread: ReturnType<typeof createThread>;
        try {
          thread = createThread(rest[0]!, title, process.cwd(), attachedTo, note ? undefined : line);
        } catch (err) {
          if (!note) throw err;
          throw new Error(`${err instanceof Error ? err.message : String(err)} The Note stays as written${note.committed ? `, committed at ${note.commit.slice(0, 12)}` : ""}: ${note.path}`);
        }
        // During the compatibility window the opening post carries both fields: `parent` (a post) or `about`
        // (any other link), which readers on protocol 0.33.0 read, and `attached_to`, which readers before it read.
        // A Thread opened from a Note is about the Note, beside its parent.
        const link = attachedTo ? parseThreadAttachment(attachedTo) : null;
        const opensUnder = link !== null && isPostReference(link);
        const about = [...new Set([...(attachedTo && !opensUnder ? [attachedTo] : []), ...(note ? [note.about] : []), ...links])];
        const relation = { ...(opensUnder ? { parent: attachedTo } : {}), ...(about.length ? { about } : {}) };
        const body = note ? `${title}\n\nFrom the Note [${note.name.replace(/[[\]]/g, "")}](${relative(thread.path, note.path).split(sep).join("/")}).` : words ?? line ?? title;
        let opening: ReturnType<typeof appendPost>;
        try {
          opening = appendPost(thread.path, { body, name: thread.name, summary: note?.summary || (note ? undefined : line) || thread.summary, attachedTo: attachedTo ?? (note ? undefined : links[0]), ...relation, map: openingMap,
            ...(opener?.author ? { author: opener.author } : {}), ...(opener?.writtenBy ? { writtenBy: opener.writtenBy } : {}), ...(askedFlag ? { to: askedFlag } : {}),
            ...(words !== undefined ? { rejectEscapedNewlines: true } : {}) });
        } catch (err) {
          throw new Error(`Thread created at ${thread.path}, but opening post was not written: ${err instanceof Error ? err.message : String(err)}. Use threads post ${thread.slug} --message <opening-text> to complete it; do not rerun threads new.`);
        }
        // `threads new` commits nothing, but the posts after it are committed: say now when Git can't, where the person reads it.
        const blocker = commitBlocker(thread.path);
        if (blocker) output.log(blocker);
        if (opener?.note) output.log(opener.note);
        const signed = words === undefined ? {} : { ...(opening.post.frontmatter.author ? { author: opening.post.frontmatter.author } : {}),
          ...(opener?.writtenBy ? { written_by: opener.writtenBy } : {}), ...(opening.post.to?.length ? { to: opening.post.to } : {}) };
        const opensWith = !note && line ? { summary: line, summary_source: summaryFlag ? "flag" : derived!.source, ...(derived ? { summary_from: derived.from } : {}) } : {};
        const noteResult = note ? { note: { path: note.path, position: note.position, commit: note.commit, committed: note.committed, about: note.about },
          map: { roots: note.map.roots.length, members: note.map.members.length, defaulted_depths: note.defaultedDepths } } : {};
        output.result({ path: thread.path, slug: thread.slug, thread_id: opening.post.id, opening_post_id: opening.post.id, date: opening.post.date, ...signed,
          ...(attachedTo || about.length ? { ...(attachedTo ? { attached_to: attachedTo } : {}), ...relation } : {}), ...noteResult, ...opensWith,
          ...(blocker ? { warnings: [blocker] } : {}) },
          `Created local Thread: ${thread.path}` + (derived ? `\nOpens with what this place is for, from ${derived.source === "agreement" ? "its Agreement" : "its first agent's Agreement"} (${derived.from}): ${line}` : "") + (note ? `\nAbout the Note ${note.position}${note.committed ? `, committed at ${note.commit.slice(0, 12)}` : ""}; its Map has ${note.map.members.length} thing${note.map.members.length === 1 ? "" : "s"}${note.defaultedDepths ? `, ${note.defaultedDepths} read at summary because the Note named no depth` : ""}.` : "")); return 0;
      }
      if (sub === "open") {
        if (rest.length !== 1) throw new Error("Usage: threads open <path|x_id> [--depth name|summary|children|surface|full] [--post <id>] [--since <date|id>] [--limit <n>] [--order newer|older] [--new] [--ack | --ack-unread]");
        if (hostedTarget && flags.agreement !== undefined) throw new Error("--agreement applies to local Threads; a hosted Thread's terms are kept by the service.");

        const referenceSelection = agreementFlag(flags.agreement);
        if (referenceSelection.error) throw new Error(referenceSelection.error);
        // Every pinned read refuses --agreement the same way, before the Thread is resolved.
        if (flags.map !== undefined && flags.agreement !== undefined) throw new Error("--agreement reads the live reference frame; a selected pinned read carries none. Omit --agreement with --map.");
        const pinnedRead = flags.pin !== undefined || flags.position !== undefined;
        if (pinnedRead && flags.agreement !== undefined) throw new Error("--agreement reads the live reference frame; a pinned read carries none. Omit --agreement with --pin.");
        selectionFlags(flags);
        if (flags.map !== undefined && flags.member === undefined) throw new Error("Pinned open with --map requires --member <zero-based ordinal>; no live HEAD fallback.");
        if (flags.map !== undefined && flags.member !== undefined) {
          if (flags.limit !== undefined || flags.order !== undefined) throw new Error("Pinned selection opens one authored post; omit --limit and --order.");
          if (flags.since !== undefined || flags.post !== undefined) throw new Error("Selected pinned open cannot use --since or --post; select one authored post with --member.");
          if (flags.pin !== undefined || flags.position !== undefined) throw new Error("Use either --map with --member or --pin with --position, not both.");
          if (flags.new !== undefined || flags.ack !== undefined) throw new Error("Selected pinned reads cannot use live --new or --ack.");
          const { root, member } = selectPinnedThreadMember(loadLocalThreadMap(str(flags, "map") ?? ""), str(flags, "member") ?? "");
          const target = selectLocalThreadTarget(rest[0], root, member, str(flags, "checkout"));
          const rung = depth(flags, "summary");
          const post = displayPost(target.post);
          const targetName = singleLine(target.name, Number.MAX_SAFE_INTEGER), targetSummary = singleLine(target.summary, Number.MAX_SAFE_INTEGER), targetPosition = singleLine(target.position, Number.MAX_SAFE_INTEGER);
          const postName = post.frontmatter.name ?? post.id;
          const postSummary = post.frontmatter.summary ?? "";
          const posts = rung === "name" ? [] : rung === "summary" || rung === "children" ? [{ id: post.id, path: post.path, kind: post.kind,
            date: post.date ?? null, name: postName, ...(rung === "summary" ? { summary: post.frontmatter.summary ?? null } : {}), in_reply_to: post.inReplyTo }] : [post];
          if (post.warnings?.length) for (const warning of post.warnings) output.log(`Post ${targetPosition}: ${warning.field}: ${warning.warning}`);
          output.result({ thread: { path: target.thread.path, name: targetName, summary: rung === "name" ? undefined : targetSummary },
            posts, ...(post.warnings?.length ? { warnings: post.warnings.map((warning) => ({ post: targetPosition, ...warning })) } : {}),
            ...(rung === "full" ? { pinned: target.pinned } : {}), pin: target.pin, position: targetPosition, acknowledged: false },
            rung === "full" || rung === "surface" ? target.pinned : rung === "name" ? targetName : rung === "children" ? `${post.id} · ${post.kind} · ${post.date ?? "undated"} · ${postName} · in_reply_to ${post.inReplyTo.join(", ") || "—"}` : `${targetName}\n${post.id} · ${post.kind} · ${post.date ?? "undated"} · ${postName} · in_reply_to ${post.inReplyTo.join(", ") || "—"} — ${postSummary || "(no summary)"}`);
          return 0;
        }
        if (flags.checkout !== undefined) throw new Error("--checkout requires --map and --member.");
        // `stored` is the Thread as written: ids, the seen cursor and every match run on it. `thread` is the display copy, made once, for printing:
        // no print site below holds a raw writer-chosen field (local/display.ts).
        const stored = loadThread(resolveLocalThread(rest[0]));
        const thread = displayThread(stored);
        // The Thread's terms arrive with every read of it, as reference: a dispatched agent reading
        // one post learns the Thread's name and terms, and where to read them in full.
        const reference = pinnedRead ? null : await threadReference(thread.path, referenceSelection.agreement);
        const referenceDiagnostic = reference && reference.status !== "ok" ? renderContentFocus(reference) : undefined;
        if (referenceDiagnostic) output.log(`Thread ${thread.slug} reference frame unavailable: ${referenceDiagnostic}`);
        reportThreadWarnings(thread, output);
        const rung = depth(flags, "surface");
        const postId = str(flags, "post");
        if (flags.post !== undefined && !postId) throw new Error("--post requires a post id.");

        const limitStr = str(flags, "limit");
        let limit: number | undefined;
        if (flags.limit !== undefined) {
          if (!limitStr || !/^\d+$/.test(limitStr) || parseInt(limitStr, 10) <= 0) {
            throw new Error("--limit must be a positive integer.");
          }
          limit = parseInt(limitStr, 10);
        }
        const order = str(flags, "order");
        if (flags.order !== undefined && order !== "newer" && order !== "older") throw new Error("--order must be newer or older.");
        if (rung === "name" && (limit !== undefined || order)) throw new Error("Name reads one frame; omit --limit and --order.");

        const since = str(flags, "since");
        if (flags.since !== undefined && !since) throw new Error("--since requires an ISO date or post id.");
        const newOnly = yes(flags, "new");
        if (newOnly && since) throw new Error("Use either --new or --since, not both.");
        if (since && order === "newer") throw new Error("--since advances forward in time; use --order older to continue a page, or omit --since for the newest page.");
        if (postId && (newOnly || since || limit !== undefined || order)) throw new Error("--post selects one immutable post; omit --new, --since, --limit and --order, which select a range.");
        const reader = readerName(str(flags, "reader"));
        const seen = newOnly ? readCursor(stored, reader) : new Set<string>();
        // File names can tie within a millisecond. Keep causally reconstructed
        // post order on ties; fold same-timestamp marks after posts so a --since
        // post read never drops a newer mark behind its target.
        const postOrder = new Map(stored.posts.map((post, index) => [post.id, index]));
        const events = [...stored.allPosts].sort((a, b) =>
          (a.date ?? "").localeCompare(b.date ?? "") ||
          Number(a.kind === "mark") - Number(b.kind === "mark") ||
          (postOrder.get(a.id) ?? 0) - (postOrder.get(b.id) ?? 0));
        const activity = new Map(events.map((post, index) => [post.id, index]));
        const lastActivity = (post: LocalThread["posts"][number]) =>
          [post.id, ...(post.marks ?? []).map((mark) => mark.id)]
            .reduce((last, id) => (activity.get(id) ?? -1) > (activity.get(last) ?? -1) ? id : last, post.id);
        // A summary is an activity page: a folded mark brings its target into
        // the range even when that target predates --since. Page by that activity
        // (the mark id), not the older target, or the next page repeats forever.
        const timeline = rung === "summary"
          ? [...stored.posts].sort((a, b) => activity.get(lastActivity(a))! - activity.get(lastActivity(b))!)
          : stored.posts;
        let posts = timeline.filter((p) => !seen.has(p.id) || rung === "summary" && p.marks?.some((m) => !seen.has(m.id)));
        if (since) {
          const at = (rung === "summary" ? events : stored.posts).findIndex((p) => p.id === since);
          // --since post-id is exclusive in the Thread's deterministic post order.
          if (at !== -1) posts = rung === "summary"
            ? timeline.filter((p) => activity.get(lastActivity(p))! > at)
            : stored.posts.slice(at + 1);
          else if (/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(since) && !Number.isNaN(Date.parse(since))) {
            const undated = posts.filter((p) => !p.date).length;
            if (undated) output.log(`${undated} undated post(s) in Thread ${thread.slug} cannot be compared to --since ${since}; omitted.`);
            posts = posts.filter((p) => [p, ...(rung === "summary" ? p.marks ?? [] : [])]
              .some((event) => event.date && Date.parse(event.date) > Date.parse(since)));
          } else throw new Error(`--since needs a post id in this Thread or a valid ISO date: ${since}`);
        }
        // Count the entire selected range before the surface head moves it.
        // Unseen posts before the current Map must not be silently acknowledged.
        const rangeCount = posts.length;
        if (postId) {
          const exact = stored.allPosts.find((p) => p.id === postId);
          if (!exact) throw new Error(`Post ${postId} is not in Thread ${thread.slug}.`);
          posts = [stored.posts.find((p) => p.id === postId) ?? exact];
        } else if (rung === "surface") {
          const at = stored.currentMap.post ? posts.findIndex((p) => p.id === stored.currentMap.post?.id) : -1;
          if (at !== -1) posts = posts.slice(at);
        }
        // Cold summary is a coordinate, not the entire timeline. Full is paged;
        // surface keeps the head and a bounded tail, with --post for exact bodies.
        const filtered = Boolean(since || newOnly || limit !== undefined || order);
        const totalMatching = postId ? 1 : rangeCount;
        if (rung === "summary" && !filtered && !postId) posts = [];
        else if (!postId && rung !== "name" && rung !== "children") {
          if (rung === "surface") {
            // The head is the post the current Map came from, whatever its kind (protocol 0.33.0), never a kind check.
            const head = stored.currentMap.post ? posts.find((p) => p.id === stored.currentMap.post?.id) : undefined;
            const tailLimit = (limit ?? 5) - (head ? 1 : 0);
            const tail = tailLimit > 0 ? posts.slice(-tailLimit) : [];
            posts = head ? [head, ...tail.filter((p) => p.id !== head.id)] : tail;
            if (order === "newer") posts.reverse();
          } else {
            if (order === "newer") posts = [...posts].reverse();
            posts = posts.slice(0, limit ?? 10);
          }
        }

        const ack = yes(flags, "ack");
        // --ack-unread: what an app does when a person opens a Thread. The page is any page; what is marked seen is
        // the whole unread range, the page's posts and the rest, named in `unseen`. One run, where a page and an
        // ack took two. --ack keeps its meaning: what this read showed, and only a complete read.
        const ackUnread = yes(flags, "ack-unread");
        if (ackUnread && (ack || newOnly || since || postId || flags.pin !== undefined || flags.position !== undefined)) {
          throw new Error("--ack-unread marks the whole unread range seen beside any page; it can't go with --ack, --new, --since, --post or --pin. Use --ack alone to acknowledge only what a complete read shows.");
        }
        const bodyClipped = rung === "surface" && posts.some((p) => Buffer.byteLength(p.body) > SURFACE_BODY_BYTES);
        if (ack && (rung === "name" || rung === "children" || postId || since || posts.length < totalMatching || bodyClipped)) throw new Error("Cannot --ack an incomplete Thread read (name/children, --post, --since, bounded page or shortened body). Use: threads open <slug> --depth full --new --ack when the complete unread range fits one page.");
        const pin = str(flags, "pin");
        const position = str(flags, "position");
        if (flags.pin === true || flags.position === true) throw new Error("--pin and --position require values.");
        if (!!pin !== !!position) throw new Error("Pinned open requires both --pin <authored SHA> and --position <_threads/...md>.");
        if (pin && (flags.since !== undefined || flags.post !== undefined)) throw new Error("Pinned open already selects one authored position; omit --since and --post.");
        // The folder's real name, from `stored`: the display copy may have a different one.
        if (position && !position.startsWith(`_threads/${stored.slug}/`)) {
          throw new Error(`Pinned member ${position} belongs to another Thread; open its own local path instead.`);
        }
        const pinned = pin && position ? readPinnedThreadMember(threadBase(), pin, position) : undefined;
        if (pinned && parseThreadPost(pinned).status !== "valid" && !position?.endsWith("README.md")) throw new Error("Pinned post is invalid.");
        if (ack) acknowledge(stored, [...posts, ...posts.flatMap((p) => p.marks ?? [])], reader);
        // The range `--depth summary --new` selects, in its order: a post not yet seen, or one with a mark not yet seen.
        let unseen: string[] | undefined;
        if (ackUnread) {
          const before = readCursor(stored, reader);
          const range = [...stored.posts].sort((a, b) => activity.get(lastActivity(a))! - activity.get(lastActivity(b))!)
            .filter((p) => !before.has(p.id) || p.marks?.some((m) => !before.has(m.id)));
          if (range.length) acknowledge(stored, [...range, ...range.flatMap((p) => p.marks ?? [])], reader);
          unseen = range.map((p) => p.id);
        }
        // Selection and the cursor are done on what was written; from here the posts are only printed.
        posts = posts.map(displayPost);
        const effectiveRung = postId ? "full" : rung;
        let parent: ThreadParentInfo | null = null;
        let parentWarning: string | undefined;
        // The Thread is loaded already, and only its parent post is read: never the Space's other Threads.
        try { parent = deepLine(resolveThreadParent(thread.path, undefined, stored)); }
        catch (error) {
          parentWarning = `Thread ${thread.slug} parent cannot be read: ${error instanceof Error ? error.message : String(error)}`;
          output.log(parentWarning);
        }
        let childWarnings = 0;
        const warnChild = (message: string) => { output.log(message); childWarnings++; };
        let allChildThreads: ChildThreadInfo[] = [];
        if (postId || effectiveRung === "children") {
          try { allChildThreads = deepLine(findChildThreads(thread.path, postId, warnChild)); }
          catch (error) {
            warnChild(`Thread ${thread.slug} child lookup incomplete: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
        const allBranches = effectiveRung === "children" ? computeBranches(thread.posts).sort((a, b) => (b.tip_date ?? "").localeCompare(a.tip_date ?? "")) : [];
        if (effectiveRung === "children" && order === "older") { allChildThreads.reverse(); allBranches.reverse(); }
        const childThreads = allChildThreads.slice(0, limit ?? 10);
        const branches = allBranches.slice(0, limit ?? 10);
        const currentMapPost = thread.currentMap.post
          ? thread.allPosts.find((post) => post.id === thread.currentMap.post?.id) ?? null
          : null;
        // `thread.snapshot` is a compatibility field: it now names the post the current Map came from, whatever its kind.
        const snapshot = currentMapPost;

        // Surface keeps a bounded preview; full and --post retain exact bodies.
        // Where the posts are ("posted" is not "delivered"): at most six Git calls and eight seconds in all, never the network. A name read shows no posts.
        const share = effectiveRung === "name" ? undefined : readThreadShare(thread.path, thread.allPosts.map((post) => post.path));
        const stateField = (post: { path: string }) => { const state = share?.states.get(post.path); return state ? { state } : {}; };
        const boundedPosts = !postId && effectiveRung === "surface"
          ? posts.map((p) => ({ ...p, body_truncated: Buffer.byteLength(p.body) > SURFACE_BODY_BYTES, body: Buffer.byteLength(p.body) > SURFACE_BODY_BYTES
            ? clip(p.body, SURFACE_BODY_BYTES, `… [body truncated; use --post ${p.id} for the complete post]`) : p.body })) : posts;
        const projected = effectiveRung === "name" || effectiveRung === "children" ? [] : boundedPosts.map((p) => effectiveRung === "summary"
          ? { id: p.id, path: p.path, kind: p.kind, date: p.date ?? null, name: p.frontmatter.name ?? p.id,
            summary: p.frontmatter.summary ?? null, in_reply_to: p.inReplyTo, author: p.frontmatter.author ?? null,
            ...stateField(p), ...(p.marks?.length ? { marks: p.marks } : {}), ...(p.frontmatter.tags?.length ? { tags: p.frontmatter.tags } : {}), ...(p.to?.length ? { to: p.to } : {}) }
          : { ...p, ...stateField(p) });
        const frame = effectiveRung === "name" ? threadFrame(thread) : undefined;
        const rawPost = postId && posts.length ? readFileSync(join(thread.path, posts[0].path), "utf8") : undefined;

        let humanText: string;
        if (pinned && effectiveRung === "full") {
          humanText = pinned;
        } else if (rawPost) {
          const marks = posts[0]?.marks;
          const rawState = share?.states.get(posts[0].path);
          humanText = rawPost + (marks?.length ? `\nMarks: ${marks.map((m) => `${markText(m)}`).join(", ")}` : "")
            + (rawState ? `\nState: ${STATE_WORDS[rawState]}${share?.modified.has(posts[0].path) ? "; this file was changed after it was committed" : ""}` : "");
          if (childThreads.length > 0) {
            humanText += `\n\nChild Threads (${childThreads.length} of ${allChildThreads.length} known):\n` + childThreads.map((c) => `  ${c.slug}  ${clip(c.name, 200)}\n    summary: ${clip(c.summary || "(no summary)", 200)}`).join("\n");
          }
          if (childWarnings) humanText += `\nChild Thread lookup incomplete: ${childWarnings} unreadable sibling(s).`;
        } else {
          humanText = localText(thread, boundedPosts, effectiveRung, {
            frame, parent, currentMapPost, branches, childThreads, branchTotal: allBranches.length, childThreadTotal: allChildThreads.length, childWarnings, filtered, share,
          });
        }

        if (parentWarning) humanText += `\nParent lookup incomplete: ${parentWarning}`;
        // A name read orients: the Agreement line stays, the Space's skills do not, and the CLI has no session to show them once.
        const focus = reference?.status === "ok" && effectiveRung === "name" ? { ...reference, skills: [] } : reference;
        if (focus?.status === "ok") humanText = `${renderContentFocus(focus)}\n\n${humanText}`;
        if (!postId && ["summary", "surface", "full"].includes(effectiveRung) && posts.length < totalMatching) {
          const last = posts.at(-1);
          // A surface is a head plus tail, not a contiguous page. Restart an
          // oldest-first summary to avoid silently skipping its middle.
          const cursor = last && effectiveRung !== "surface" && order !== "newer"
            ? effectiveRung === "summary" ? lastActivity(last) : last.id : undefined;
          const next = cursor ? `Continue with --since ${cursor} --order older.`
            : "Read the complete range with --depth summary --order older --limit 50; then continue with --since <last activity id>.";
          humanText += `\n\nShowing ${posts.length} of ${totalMatching} matching posts. ${next}`;
        }
        if (unseen) humanText += `\n${unseen.length ? `Marked ${unseen.length} unread post${unseen.length === 1 ? "" : "s"} seen for ${reader}: ${unseen.join(", ")}.` : `Nothing unread for ${reader}.`}`;
        const nextActivity = effectiveRung === "summary" && posts.length ? lastActivity(posts.at(-1)!) : undefined;
        if (nextActivity && posts.at(-1)?.id !== nextActivity) humanText += `\nLast activity: ${nextActivity} (folded mark; use this id with --since).`;
        output.result({ schema: "ideaspaces.local-thread.open.v4", ...(focus?.status === "ok" ? { reference: focus } : {}), ...(referenceDiagnostic ? { reference_diagnostic: referenceDiagnostic } : {}), thread: { path: thread.path, thread_id: thread.thread_id, name: thread.name, name_source: thread.nameSource, summary: effectiveRung === "name" ? undefined : thread.summary,
          closed: thread.closed, parent, parent_source: thread.parentSource, about: thread.about.map(attachmentText), warnings: thread.warnings, unreadable_posts: thread.unreadablePosts,
          ...(effectiveRung === "name" ? {} : { current_map: currentMapJson(thread) }),
          ...(share ? { share: shareJson(share) } : {}), author_trust: "claimed", author_note: AUTHOR_CLAIM_NOTE,
          ...(parentWarning ? { parent_warning: parentWarning } : {}),
          ...(effectiveRung === "summary" && snapshot ? { snapshot: { id: snapshot.id, kind: snapshot.kind, date: snapshot.date ?? null, name: snapshot.frontmatter.name ?? snapshot.id, summary: snapshot.frontmatter.summary ?? null, author: snapshot.frontmatter.author ?? null } } : {}),
          ...(frame ? { frame } : {}) }, posts: projected,
          ...(effectiveRung === "children" || postId ? { child_threads: childThreads, child_threads_total: allChildThreads.length, child_threads_complete: childWarnings === 0 } : {}),
          ...(effectiveRung === "children" ? { branches, branches_total: allBranches.length } : {}),
          ...(rawPost ? { raw_post: rawPost } : {}),
          ...(pinned ? { pinned: effectiveRung === "full" ? pinned : undefined, pin, position } : {}), shown: posts.length, matching: totalMatching, ...(nextActivity ? { last_activity_id: nextActivity } : {}), acknowledged: ack || ackUnread,
          ...(unseen ? { unseen } : {}) },
          humanText); return 0;
      }
      if (sub === "attach") {
        const usage = "Usage: threads attach <slug|path> <post:msg_…|msg_…|_threads/<thread>/<post>.md> --message <why>";
        if (rest.length !== 2) throw new Error(usage);
        if (hostedTarget) {
          throw new Error("threads attach moves local Threads only; a hosted Thread's parent is kept by the service.");
        }
        for (const flag of ["message", "author"]) if (flags[flag] === true) throw new Error(`--${flag} requires a value.`);
        // A one-line reason, never stdin: a move without a stated reason is refused before anything is read.
        const message = str(flags, "message") ?? "";
        if (!message.trim()) throw new Error(`--message is required: say why the Thread moves. ${usage}`);
        const moved = resolveLocalThread(rest[0]);
        const mover = whoIsWriting(str(flags, "author"), moved);
        if (mover.note) output.log(mover.note);
        const result = attachThread(moved, rest[1], { message, ...(mover.author ? { author: mover.author } : {}), ...(mover.writtenBy ? { writtenBy: mover.writtenBy } : {}) });
        if (result.cycleCheckSkipped.length) {
          output.log(`Cycle check skipped ${result.cycleCheckSkipped.length} Thread(s) whose parent cannot be read: ${result.cycleCheckSkipped.join(", ")}. A cycle through them is not ruled out; once they read again, \`threads open <slug> --depth summary\` shows each parent.`);
        }
        const previous = result.previous ? `${result.previous.id ?? result.previous.attached_to}${result.previous.slug ? ` (${result.previous.slug})` : ""}` : "none";
        output.result({
          path: result.thread.path, slug: result.thread.slug,
          previous_parent: result.previous,
          parent: result.parent,
          origin: result.thread.origin === null ? null : result.thread.origin === "unknown" ? "unknown" : result.thread.origin.raw ?? result.thread.origin.value,
          agreement_path: result.agreementPath, agreement_created: result.agreementCreated,
          reframe: { id: result.post.id, path: result.postPath, in_reply_to: result.post.inReplyTo },
          cycle_check_skipped: result.cycleCheckSkipped,
        }, [
          `Attached ${result.thread.slug} under ${result.parent.id} · ${result.parent.name} (${result.parent.slug}).`,
          `  previous parent: ${previous}`,
          `  Agreement: ${result.agreementPath}${result.agreementCreated ? " (created: this Thread had none; it now carries the minimal Agreement threads new writes)" : " (attached_to only; every other line kept)"}`,
          `  reframe: ${result.postPath}`,
        ].join("\n"));
        return 0;
      }
      if (sub === "post" || sub === "close") {
        if (rest.length !== 1 || hostedTarget) throw new Error(`Usage: threads ${sub} <local-path> [--message <body>]`);
        for (const flag of ["map", "reply-to", "kind", "mark", "author", "name", "summary", "supersedes", "message", "tags", "to"]) {
          if (flags[flag] === true) throw new Error(`--${flag} requires a value.`);
        }
        if (sub === "close" && flags.kind !== undefined && flags.kind !== "closure") throw new Error("threads close always appends a closure post; omit --kind.");
        // _threads/ arrives by clone, so a folder may carry an id someone means on the service: a write says which it took.
        if (HOSTED_THREAD_ID.test(rest[0])) output.log(`${rest[0]} is a folder in this repo's _threads/, so this writes there. To reach a hosted Thread of that id, run it outside this repo.`);
        selectionFlags(flags);
        const kind = sub === "close" ? "closure" : str(flags, "kind") ?? (flags.supersedes !== undefined ? "correction" : "post");
        if (!KNOWN_POST_KINDS.has(kind)) {
          throw new Error(`--kind ${JSON.stringify(kind)} is not a kind: use ${KIND_HELP}. A label for a post goes in --tags.`);
        }
        if (kind === "snapshot") output.log("snapshot is a legacy kind: written as a post carrying the Map, which readers take as the Thread's current Map.");
        if (sub === "close" && (flags.member !== undefined || flags.checkout !== undefined)) throw new Error("Selected cross-repo close is not supported; use the local repo's close verb.");
        const map = str(flags, "map") ? loadLocalThreadMap(str(flags, "map")!) : undefined;
        const selected = flags.member !== undefined
          ? selectPinnedThreadMember(map, str(flags, "member") ?? "") : undefined;
        if (!selected && flags.checkout !== undefined) throw new Error("--checkout requires --map and --member.");
        if (selected && flags.author !== undefined) throw new Error("Selected Thread posts use the caller's Agreement name; omit --author.");
        if (selected && kind === "closure") throw new Error("Selected cross-repo closure is not supported; use the local repo's close verb.");
        const parents = str(flags, "reply-to")?.split(",").map((id) => id.trim());
        if (parents?.some((id) => !id)) throw new Error("--reply-to must name non-empty post ids, separated by commas.");
        validateMarkOptions(kind, str(flags, "mark"), parents);
        if (selected && !parents?.length) throw new Error("Selected post requires explicit --reply-to <post-id> at the authored pin.");
        const target = selected ? selectLocalThreadTarget(rest[0], selected.root, selected.member, str(flags, "checkout")) : undefined;
        const tags = typeof flags.tags === "string" ? flags.tags.split(",").map((t) => t.trim()) : undefined;
        const to = typeof flags.to === "string" ? flags.to.split(",").map((name) => name.trim()) : undefined;

        const body = str(flags, "message") ?? await stdin();
        const into = target?.thread.path ?? resolveLocalThread(rest[0]);
        // Who is writing is worked out, never guessed: stated, an agent from its folder's Agreement beside the
        // person, a person at a terminal, or nobody (who-is-writing.ts). A selected cross-Space post is always
        // its caller's own: an agent's beside the person of the caller's folder, else the caller's name.
        const caller = target ? selectedWriter() : undefined;
        // The app's press for this one post (person-witness.ts): the person, and nothing else names them.
        const person = witnessedPerson({ thread: into, replyTo: str(flags, "reply-to"), kind, body, supersedes: str(flags, "supersedes"), ...(to ? { to } : {}) });
        if (person !== undefined && (caller || flags.author !== undefined)) throw new Error("--person-fd names who is writing; omit --author. Nothing was written.");
        const writer = person !== undefined ? { author: person, how: "person" as const } : caller ? agentWriter(caller, process.cwd(), undefined, into) : whoIsWriting(str(flags, "author"), into);
        const { post, path, warnings } = appendPost(into, { body, checkLinks: flags["no-check-links"] !== true, name: str(flags, "name"),
          summary: str(flags, "summary"), ...(writer.author ? { author: writer.author } : {}), ...(writer.writtenBy ? { writtenBy: writer.writtenBy } : {}), replyTo: parents,
          kind: kind as ThreadKind, mark: str(flags, "mark"), supersedes: str(flags, "supersedes"), map, tags, ...(to ? { to } : {}),
          rejectEscapedNewlines: typeof flags.message === "string", verifyTarget: target?.verifyWrite,
          onDefaultReplyTo: (id) => output.log(`Replying to opening post ${id}. Pass --reply-to <id> to answer a specific post, or --reply-to latest for newest.`) });
        for (const warning of warnings) output.log(`Link warning: ${warning}`);
        if ("note" in writer && writer.note) output.log(writer.note);
        // The tool that writes a post commits it (the human, 2026-11-12): that one path, never pushed.
        // A commit that fails leaves the written post and says why; it is not a failed post.
        const outcome: PostCommit = flags["no-commit"] === true
          ? { committed: false, reason: "--no-commit" }
          : commitPost(path, `Thread ${basename(dirname(path))}: ${post.kind} ${post.id}${post.frontmatter.name ? `\n\n${post.frontmatter.name}` : ""}`);
        const postShare = readThreadShare(dirname(path), [basename(path)]);
        const posted = postShare.states.get(basename(path));
        const commitLine = outcome.committed ? `\nCommitted ${outcome.commit.slice(0, 12)}: only this post's file. Not pushed; push it for anyone else to read it.`
          : outcome.unsigned ? `\n${outcome.reason}`
          : flags["no-commit"] === true ? "\nState: local only. Written, not committed (--no-commit); commit and push it for anyone else to read it."
          : outcome.reason === NOT_IN_GIT_REPOSITORY ? "\nState: local only. This folder is not in a Git repository, so there is nothing to commit or push here; the file is on this disk only."
          : `\nState: local only. Written, not committed: ${outcome.reason}. The post is on this disk; commit that file when you can.`;
        output.result({ id: post.id, path, kind: post.kind, ...(post.mark ? { mark: post.mark } : {}), in_reply_to: post.inReplyTo, ...(post.to?.length ? { to: post.to } : {}), ...(posted ? { state: posted } : {}),
          committed: outcome.committed, ...(outcome.committed ? { commit: outcome.commit } : { reason: outcome.reason }), ...(warnings.length ? { warnings } : {}) },
          `Appended ${post.kind}: ${path}${commitLine}`); return 0;
      }
      if (sub === "check") {
        if (rest.length > 1) throw new Error("Usage: threads check [<slug|path>] [--strict]");
        // Posts are immutable by convention locally; this reads Git for the ones that were edited or deleted anyway.
        const target = rest[0] ? resolveLocalThread(rest[0]) : undefined;
        const threadsDir = target ? dirname(target) : threadsDirectory();
        if (!existsSync(threadsDir)) throw new Error(`No _threads/ folder at ${threadsDir}. Run from a repo that has Threads, or name a Thread.`);
        const result = checkThreads(threadsDir, target ? basename(target) : undefined);
        const scope = target ? basename(target) : "This repo";
        output.result({ schema: "ideaspaces.threads.check.v1", path: target ?? threadsDir, checked: result.checked, ...(result.note ? { note: result.note } : {}),
          clean: result.checked && result.modified.length === 0, modified: result.modified }, checkText(result, scope));
        return flags.strict === true && (!result.checked || result.modified.length > 0) ? 1 : 0;
      }
      if (sub === "render") {
        if (rest.length !== 1) throw new Error("Usage: threads render <local-path>");
        const thread = loadThread(resolveLocalThread(rest[0]));
        reportThreadWarnings(thread, output);
        const timeline = thread.posts.map((post) => ({ id: post.id, name: post.frontmatter.name ?? post.id, kind: post.kind,
          date: post.date ?? null, in_reply_to: post.inReplyTo, path: post.path }));
        output.result({ path: thread.path, readme: thread.readme, timeline },
          `${thread.readme.trim()}\n\nTimeline (derived; README not overwritten):\n${timeline.map((p) => `- ${p.name} (${p.kind}) ${p.path}${p.in_reply_to.length ? ` ← ${p.in_reply_to.join(", ")}` : ""}`).join("\n")}`); return 0;
      }
      if (sub === "init") {
        if (rest.length) throw new Error("Usage: threads init");
        const path = initWorktree(); output.result({ path }, `Created isolated threads worktree: ${path}`); return 0;
      }
      if (sub === "push") {
        if (rest.length) throw new Error("Usage: threads push --remote <team-remote>");
        const remote = pushWorktree(process.cwd(), str(flags, "remote"));
        output.result({ remote }, `Pushed threads branch to ${remote}.`); return 0;
      }
      throw new Error(`Usage: ${threadsCommand.usage}`);
    } catch (error) {
      const refused = reportHostedRefusal(error, output, global.json);
      if (refused !== undefined) return refused;
      output.error(error instanceof Error ? error.message : String(error));
      return 1;
    }
  },
};

/**
 * `threads new --link`: what a new Thread is about, comma-separated typed links (`note:@…//…`, `folder:@…//…`, `repo:n_…`,
 * `https://…`), kept as written in the opening post's `about`. A post reference is where a Thread hangs, never what it is
 * about, so it goes in --attached-to. Checked before anything is written.
 */
function threadLinks(value: string | boolean): string[] {
  if (typeof value !== "string" || !value.trim()) throw new Error("--link requires one or more <type>:<id> links or web addresses, comma-separated. No Thread created.");
  const links = value.split(",").map((link) => link.trim()).filter(Boolean);
  for (const link of links) {
    const parsed = parseThreadAttachment(link);
    if (parsed && isPostReference(parsed)) throw new Error(`--link names what the Thread is about; a post goes in --attached-to, where the Thread hangs: ${link}. No Thread created.`);
    // The app's own allowlist (Security's TA-A): an agent calling this directly writes no more than the window does.
    const problem = parsed ? aboutLinkProblem(link) : "it isn't a link";
    if (problem) throw new Error(`--link names what the Thread is about: a web address or a typed link (note:@<root>//<position>, file:, folder:, repo:n_…, thread:x_…). Not a link: ${JSON.stringify(link)}, because ${problem}. No Thread created.`);
  }
  return [...new Set(links)];
}

/**
 * The names `--as` typed, each one of this Space's agents with the address its Agreement gives beside it (AX's card,
 * awareness-assembly msg_2b15fb18, row 2): a reply that agent signed with its address (`written_by`) ends an ask, so `--as AX`
 * counts what `--readers 'AX|agent:n_…'` counts. Only the Space's own Agreements give an address; never a post. A name two
 * Agreements claim brings none, and says so (Security msg_2b285401): one of them could end the other's asks.
 */
export function withAgentAddresses(typed: readonly string[], space: string): { names: string[]; warnings: string[] } {
  const names = [...typed];
  const warnings: string[] = [];
  for (const name of typed) {
    if (/^[a-z][a-z0-9_-]*:\S+$/.test(name)) continue;
    const claimed = agentsNamed(space, name);
    if (claimed.length > 1) {
      warnings.push(`--as ${name}: ${claimed.length} Agreements in this Space name an agent ${name} (${claimed.map((agent) => agent.folder).join(", ")}), so no address is brought for it. Give the address with the name: --as ${name},agent:n_….`);
      continue;
    }
    const address = claimed[0]?.address;
    if (address && !names.includes(address)) names.push(address);
  }
  return { names, warnings };
}
