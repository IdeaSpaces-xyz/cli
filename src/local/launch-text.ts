import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { parseFrontmatter, type MapBlock, type MapPositionMember, type ThreadAttachment } from "@ideaspaces/protocol";
import { validateAgentPov } from "./agent-pov.js";
import { agreementSizeLine, aboutMember, type HeadPart, findLaunchMap, isThreadPostPosition, memberMatches, noteCandidates, postsSince, renderLaunchFrame, type LaunchFrame, type LaunchNote, type NoteChoice } from "./launch-point.js";
import { inspectLocalRootIdentity } from "../root-identity.js";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";
import { hereFiles, threadOwner, HERE_CAPS, type HereCaps, type HereFacts } from "./thread-here.js";
import { repliesTo } from "./inbox.js";
import { loadMapNote } from "./map-note.js";
import type { LaunchRoots } from "./launch-roots.js";
import {
  APP_READ_TOOLS,
  loadMapOrientation,
  NO_BUDGET,
  reachWithhold,
  MapBudgetError,
  type MapOrientationDropped,
  type MapOrientationLowered,
  type MapOrientationMerged,
  type MapOrientationResult,
  type MapReadTools,
  type MapOrientationWithheld,
} from "./map-orientation.js";
import { prepareThreadLaunch, selectedPostLines, type ThreadReadReceipt } from "./thread-launch.js";
import { loadThread, resolveLocalThread, threadBase } from "./threads.js";

/**
 * What a launch used to be held to, in bytes: the Map, the Agreement and the Thread frame together. Nothing is held to it any
 * more: it is the default `launchSizeError` measures against when a caller names no cap, and the size past which a launch is
 * said to be large.
 */
export const MAX_ORIENTATION_BYTES = 16 * 1024;
/**
 * What one command-line argument may carry on this system: Windows' whole command line is 32,767 characters, and Linux takes at
 * most 128 KiB in one argument (macOS more). It is no limit on a launch (the human, 2026-12-16): past it `agent run` hands the
 * runtime the text as a file (`--append-system-prompt-file` on Claude Code, a file path on Pi), and `over_runtime_bound` says
 * which launches that was. Each figure leaves room for the rest of the command line.
 */
export const MAX_LAUNCH_BYTES = process.platform === "win32" ? 28 * 1024 : 120 * 1024;

/**
 * The selected Agreement as `agent run` appends it, so the two routes cannot drift. It always comes whole; past the size an
 * Agreement aims for, one line on its header says so, and that only the human changes it (AX, msg_47c0d917 §2).
 */
export function renderPovOrientation(pov: { path: string; contractType: string }, contract: string): string {
  const size = agreementSizeLine(Buffer.byteLength(contract), { kind: "own" });
  return `[Selected ${pov.contractType} POV: ${pov.path}]\n${size ? `${size}\n` : ""}${contract}`;
}

/** The name an Agreement gives its agent: `name: Agreement — Integrator` is Integrator. */
export function agreementAgentName(contract: string): string | undefined {
  const name = parseFrontmatter(contract)?.name;
  if (typeof name !== "string") return undefined;
  return name.replace(/^Agreement\s*[—-]\s*/, "").trim() || undefined;
}

/** The parts of one launch, in the order `agent run` appends them, and what each costs. */
export interface LaunchSizes {
  map: number;
  pov: number;
  frame: number;
  total: number;
}

export function launchSizes(parts: { map?: string; pov?: string; frame?: string }): LaunchSizes {
  const bytes = (text?: string) => (text ? Buffer.byteLength(text) : 0);
  const joined = [parts.map, parts.pov, parts.frame].filter(Boolean).join("\n\n");
  return { map: bytes(parts.map), pov: bytes(parts.pov), frame: bytes(parts.frame), total: Buffer.byteLength(joined) };
}

/**
 * A launch whose parts leave no room for the Map. Told apart from other failures by type, so the
 * wording can change without a caller losing the distinction.
 */
export class LaunchSizeError extends Error {
  constructor(message: string, readonly sizes: LaunchSizes) {
    super(message);
    this.name = "LaunchSizeError";
  }
}

/** The one refusal for a launch that does not fit, naming each part so the person can see what to shorten. */
export function launchSizeError(sizes: LaunchSizes, max = MAX_ORIENTATION_BYTES): string | undefined {
  if (sizes.total <= max) return undefined;
  if (max > MAX_ORIENTATION_BYTES) return `The Agreement and the Thread orientation come to ${sizes.total} bytes, past the ${max} a runtime takes on its command line on this system; it can't start. Close what is settled in the Agreement to one line and a link, then launch again.`;
  const parts = [
    sizes.map ? `Map ${sizes.map}` : undefined,
    sizes.pov ? `Agreement ${sizes.pov}` : undefined,
    `Thread frame ${sizes.frame}`,
  ].filter(Boolean).join(", ");
  return `Combined ${sizes.map ? "Map, " : ""}Agreement and Thread orientation exceeds 16 KiB: ${sizes.total} bytes (${parts}). ` +
    `Shorten the Agreement or the post summary${sizes.map ? ", or lower the Map's declared depths" : ""}, then launch again.`;
}

/**
 * The launch Map, read at the depths its author wrote. No limit by default (the human, 2026-12-16: "We should allow for context
 * closing and reload to have no limit"): the agent shapes what it carries, so nothing is lowered or dropped for size. An explicit
 * `budget` (a character count, from an agent that wants it smaller) or `max` (a byte cap, from a caller whose runtime has one)
 * brings the old behaviour back for that call: members are lowered, then dropped, the last first, and the Map says which; a
 * frame and Agreement that do not fit a `max` alone throw `LaunchSizeError`; a room too small for even a pointer throws
 * `MapBudgetError`.
 */
export async function loadLaunchMap(
  reference: string,
  context: string,
  parts: { pov?: string; frame: string; loadedAsNote?: MapBlock; budget?: number; max?: number; tools?: MapReadTools; withhold?: (realPath: string) => string | undefined; roots?: LaunchRoots },
): Promise<MapOrientationResult> {
  const cap = parts.max ?? Number.POSITIVE_INFINITY;
  const alone = launchSizes({ pov: parts.pov, frame: parts.frame });
  const refusal = launchSizeError(alone, cap);
  if (refusal) throw new LaunchSizeError(refusal, alone);
  const room = cap - Buffer.byteLength([parts.pov, parts.frame].filter(Boolean).join("\n\n")) - 2;
  let limit = Math.min(parts.budget ?? NO_BUDGET, room);
  // The budget counts characters and the cap counts bytes. A read that comes out over the room by `over`
  // bytes is read again with its character limit lowered by `over`: every byte over is at least one
  // character over, so the second read lands inside the room unless the Map's multi-byte share moved
  // between reads, which a different cut can do. Six is a bound that cannot be reached with real text.
  for (let attempt = 0; attempt < 6 && limit > 0; attempt++) {
    let loaded: MapOrientationResult;
    try {
      loaded = await loadMapOrientation(reference, context, { budget: limit, loadedAsNote: parts.loadedAsNote, ...(parts.tools ? { tools: parts.tools } : {}), ...(parts.withhold ? { withhold: parts.withhold } : {}), ...(parts.roots ? { roots: parts.roots } : {}) });
    } catch (error) {
      // Only a size failure is about the room; a Map that cannot be read says what it says.
      if (!(error instanceof MapBudgetError)) throw error;
      throw new MapBudgetError(`${error.message} The Agreement and the Thread frame leave ${room} of ${cap} bytes for the Map.`);
    }
    const over = Buffer.byteLength(loaded.text) - room;
    if (over <= 0) return loaded;
    limit = Math.min(limit, loaded.text.length) - over;
  }
  throw new MapBudgetError(`The Map does not fit in the ${room} of ${cap} bytes the Agreement and the Thread frame leave, not even as a pointer to it.`);
}

/** A Map member read at a lower depth than declared. */
export interface CutMember extends MapOrientationLowered {
  kind: "depth";
  reason: string;
}

/** A Map member left out because it did not fit even at name. */
export interface CutDropped extends MapOrientationDropped {
  kind: "dropped";
  reason: string;
}

export interface CutLegend {
  kind: "legend";
  reason: string;
}

/** A Map member the launched session may not read (`--session-reach`): one line in the text saying why, none of its content. */
export interface CutWithheld extends MapOrientationWithheld {
  kind: "withheld";
}

/** A Map member the launched session gets as a pointer (`--session-reach`'s `roots`): one line in the text saying why, none of its content. */
export interface CutPointer extends MapOrientationWithheld {
  kind: "pointer";
}

/** Lines of "posts since the Map" the launch left out, the oldest first. */
export interface CutPosts {
  kind: "posts";
  omitted: number;
  reason: string;
}

export interface LaunchText {
  schema: "ideaspaces.threads.launch-text.v1";
  /** The assembled launch text: the Map, then the Agreement of the one who launches when one was given, then the Thread frame. */
  text: string;
  chars: number;
  bytes: number;
  /** Always null: no launch is held to a byte cap any more. Kept so a reader of the old schema finds the field. */
  max_bytes: null;
  /** The Thread the session is launched from: its Agreement, Map and later posts frame the launch. */
  thread: { slug: string; path: string };
  /** The post the session starts from. */
  post: { id: string; path: string };
  /** The post whose Map was read: the post launched from when it carries one (`started`); else the Thread's newest post that carries one, of any kind (`post`), else its opening post (`opening`); `none` when no post carries a Map: the opening post then, and `path` is its file. */
  map_post: { id: string; path: string; kind: string; origin: "started" | "post" | "opening" | "none" };
  /** Posts written after the Map's post: how many, and how many the frame lists. */
  since: { total: number; listed: number };
  /**
   * The Note, a member of the Map. `post`: a post, loaded whole with its Thread pinned. `note`: a Note that is
   * no post (the Note a Thread was opened on), read in the Map at its declared depth.
   */
  note:
    | ({ member: number; by: NoteChoice; position: string; pin: string } & (
      | { kind: "post"; thread: string; post: string; closed: boolean | "unknown" }
      | { kind: "note" }))
    /** The post launched from, when nothing ties the Map to a member: no member, and `pin` null when it isn't committed as it is on disk. */
    | { kind: "post"; member: null; by: "started-from"; position: string; pin: string | null; thread: string; post: string; closed: boolean | "unknown" };
  /**
   * How the launch Thread's own Agreement went in: `whole`, `children` past the protocol's limit (its summary and headings;
   * never cut, v26 V3), or `none` when it has none.
   */
  agreement: "whole" | "children" | "none";
  /**
   * The head, parts 1 and 2, in bytes, and each file it carries whole: the Agreement, the Notes it links for its terms, the
   * skills. It never gives way; this is what it costs.
   */
  head: { bytes: number; parts: HeadPart[] };
  /** True when the text passes `MAX_LAUNCH_BYTES`, what a runtime takes on its command line here: `agent run` can't start it. */
  over_runtime_bound?: true;
  /** The Map's character budget when the agent chose one; null for no limit. */
  map: { budget: number | null; chars: number };
  /** The Map's own record of members read at a lower depth than declared. `cut` carries the same members, each with the reason and where to read it. */
  lowered: MapOrientationLowered[];
  /** Members the Map dropped to fit, the last first. */
  dropped: MapOrientationDropped[];
  /** Everything that did not arrive whole, so a reader can reach it: lowered and dropped members with their addresses and paths, a dropped legend, posts not listed. Never an Agreement. */
  cut: Array<CutMember | CutDropped | CutLegend | CutPosts | CutWithheld | CutPointer>;
  /** Members the Map left out because the same post is the Note. */
  merged: MapOrientationMerged[];
  receipt: ThreadReadReceipt;
}

export interface LaunchTextInput {
  /** How many of the Thread's newest posts are loaded whole besides the card (default `DEFAULT_NEWEST`); the rest are counted. */
  history?: number;
  /** The Thread the session starts from: a slug or a path. Its Agreement, newest Map and later posts frame the launch. */
  thread: string;
  /** The post the session starts from: any post of that Thread. The Map is the Thread's newest, not this post's. */
  post: string;
  /**
   * Which member of the Map is the Note. Without it: this post, the Map's post, or the post either is attached to,
   * when that is a member; else the Note the Thread is about; else the post launched from itself, loaded whole
   * (`note.by` says which).
   */
  member?: string;
  /** An agent folder whose Agreement goes in, as `agent run` does. */
  pov?: string;
  cwd?: string;
  /** The Map's own budget in characters. It can only lower the Map; the launch's cap is in bytes and still applies. */
  budget?: number;
  /** The app's own facts for the Here block: its conversations here, who works or listens, who "you" are. */
  facts?: HereFacts;
  /** `summary`: a post Note without its body, and where to read it whole. */
  noteDepth?: "summary";
  /**
   * The Map is a package, handed over to this session (v26, Continue from here): it gets its own budget past the core at
   * every step, where a Map beside the core gets what 16 KiB leaves, then 4 KiB.
   */
  package?: boolean;
  /**
   * Whoever launches named this post (not the host by default): its own Map is read at its authors' depths even when it is
   * the Thread's newest Map (Security msg_199ed75a, (a) 1; the human, 2026-12-22 10:06).
   */
  chosen?: boolean;
  /**
   * The launched session's reach, as the host holds it: every Map member read into the text must be inside a folder of each
   * layer and outside the app's own data, by its real path in the checkout read; one that isn't is a line saying why.
   */
  reach?: LaunchReach;
}

/** A launched session's reach, as `--session-reach` carries it: real paths, compared as the app's engine compares them. */
export interface LaunchReach {
  folders?: string[][];
  appData?: string[];
  agent?: string;
  /**
   * The folders the Map's roots are in, for a session that continues from a package it wrote. With them every member is read from
   * those folders alone, and one that can't be read is `withheld`, so the host can refuse the package before it changes anything.
   */
  roots?: LaunchRoots;
}

/** `--session-reach`'s JSON, checked: what isn't this shape is refused before anything is read. */
export function parseLaunchReach(raw: string): LaunchReach {
  const bad = (why: string): never => { throw new Error(`--session-reach takes {"folders": [[absolute paths], …], "appData": [absolute paths], "agent": name, "roots": {"space": absolute path, "home": absolute path, "own": [absolute paths]}}: ${why}.`); };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return bad("it isn't JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) return bad("it isn't an object");
  const { folders, appData, agent, roots, ...rest } = value as Record<string, unknown>;
  if (Object.keys(rest).length) bad(`it has ${Object.keys(rest).map((key) => JSON.stringify(key)).join(", ")}`);
  const paths = (list: unknown, what: string): string[] => {
    if (!Array.isArray(list) || !list.every((path) => typeof path === "string" && isAbsolute(path))) return bad(`${what} must be a list of absolute paths`);
    return list as string[];
  };
  if (agent !== undefined && (typeof agent !== "string" || !agent.trim() || /[\r\n]/.test(agent))) bad("agent must be one line");
  const placed = (): LaunchRoots => {
    if (!roots || typeof roots !== "object" || Array.isArray(roots)) return bad("roots must be an object");
    const { space, home, own, ...others } = roots as Record<string, unknown>;
    if (Object.keys(others).length) bad(`roots has ${Object.keys(others).map((key) => JSON.stringify(key)).join(", ")}`);
    const folder = (path: unknown, what: string): string => (typeof path === "string" && isAbsolute(path) ? path : bad(`${what} must be an absolute path`));
    return { space: folder(space, "roots.space"), ...(home !== undefined ? { home: folder(home, "roots.home") } : {}), ...(own !== undefined ? { own: paths(own, "roots.own") } : {}) };
  };
  return {
    ...(folders !== undefined ? { folders: (Array.isArray(folders) ? folders : bad("folders must be a list of layers")).map((layer, i) => paths(layer, `folders[${i}]`)) } : {}),
    ...(appData !== undefined ? { appData: paths(appData, "appData") } : {}),
    ...(typeof agent === "string" ? { agent: agent.trim() } : {}),
    ...(roots !== undefined ? { roots: placed() } : {}),
  };
}

const POST_ID = /^msg_[0-9a-f-]+$/;

/** A path's real path, or the path as given when it isn't there. */
function realOrSelf(path: string): string {
  try { return realpathSync.native(path); } catch { return path; }
}

/**
 * How many of a Thread's newest posts a launch loads whole, besides the card (layer 3, progressive: the human, 2026-12-16 15:53). The rest
 * are one counted line with how to pull more (look, threads open, search); no post is a line of its own. `--history <n>` sets it for one launch.
 */
export const DEFAULT_NEWEST = 3;

/** The repository's HEAD at launch, which fixes what the post meant; null outside Git. Read-only. */
function headOf(repo: string): string | null {
  const head = spawnSync(gitBinary(), ["-C", repo, "rev-parse", "--verify", "HEAD"], { encoding: "utf8", env: sanitizedGitEnvironment({ GIT_OPTIONAL_LOCKS: "0" }), timeout: 5_000 });
  const sha = head.status === 0 ? head.stdout.trim() : "";
  return /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * The commit that last wrote the file at `position`, when it holds exactly `text` there (as it does at HEAD, since no later
 * commit touched it); else null. Not HEAD: a post is never edited, so the commit that wrote it fixes what it meant and does
 * not move with every commit, which kept the card's pin line, above any Map, changing (the human, 2026-12-22 09:47). Read-only Git.
 */
function committedAt(repo: string, position: string, text: string): string | null {
  const run = (args: string[]) => spawnSync(gitBinary(), ["-C", repo, ...args], { encoding: "utf8", env: sanitizedGitEnvironment({ GIT_OPTIONAL_LOCKS: "0" }), maxBuffer: 16 * 1024 * 1024, timeout: 5_000 });
  const last = run(["log", "-1", "--format=%H", "HEAD", "--", `./${position}`]);
  const sha = last.status === 0 ? last.stdout.trim() : "";
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  const shown = run(["show", `${sha}:./${position}`]);
  return shown.status === 0 && shown.stdout === text ? sha : null;
}

/**
 * The Note's ordinal: the one asked for, else the first member that is one of the candidate posts, else the
 * Note the Thread is about; else `started`: the post launched from is the Note. `by` says which.
 */
function selectNote(
  map: MapBlock,
  candidates: Array<{ id: string; by: NoteChoice }>,
  member: string | undefined,
  about: { links: ThreadAttachment[]; localRoot?: string },
): { index: number; by: NoteChoice } | { started: true } {
  if (member !== undefined) {
    if (!/^(0|[1-9][0-9]*)$/.test(member) || Number(member) >= map.members.length) {
      throw new Error(`--member must be a zero-based ordinal of the Thread's Map (0 to ${map.members.length - 1}); got ${JSON.stringify(member)}.`);
    }
    return { index: Number(member), by: "asked" };
  }
  const found = memberMatches(map, candidates);
  if (found) return found;
  // A Thread opened on a Note is about it (its opening post's `about`): that Note is the Thread's Note.
  const subject = aboutMember(map, about.links, about.localRoot);
  if (subject !== undefined) return { index: subject, by: "about" };
  // Nothing ties the Map to a member: the post launched from is the Note (the human, 2026-11-29), not the Map's
  // first member, which in AX's read was another Thread's snapshot the launch had nothing to do with.
  return { started: true };
}

/**
 * The text a session launched from a point in a Thread starts with, in `agent run`'s order: the
 * Thread's newest Map read at its depths, the Agreement of the one who launches (when given), then
 * the frame: the Thread launched from as it is now (its Agreement whole, a line per post since the
 * Map) and the Note, pinned in its own Thread, whole. Any other Agreement is one line and where to
 * read it. Never refused for size: Map members drop from the last up, then the posts-since lines and the Here lists,
 * and `cut` names everything that did, with where to read it. Both Agreements and the Note never give way. Throws a sentence that says what to do.
 */
export async function assembleLaunchText(input: LaunchTextInput): Promise<LaunchText> {
  const cwd = input.cwd ?? process.cwd();
  if (!POST_ID.test(input.post)) throw new Error(`--post needs a post id (msg_…); got ${JSON.stringify(input.post)}.`);
  const directory = resolveLocalThread(input.thread, cwd);
  const holder = loadThread(directory);
  const started = holder.allPosts.find((entry) => entry.id === input.post);
  if (!started) throw new Error(`Thread ${holder.slug} has no post ${input.post}. Run \`ideaspaces threads open ${holder.slug}\` to see its posts.`);
  const startedFile = join(directory, started.path);

  // A package is a Map handed over, so it needs one; any other launch from a post starts without (the human, 2026-12-16).
  const source = findLaunchMap(holder, directory, started, { allowNone: !input.package, ...(input.chosen ? { chosen: true } : {}) });
  const withhold = input.reach ? reachWithhold(input.reach) : undefined;
  const noMap = source.origin === "none";
  if (noMap && input.member !== undefined) throw new Error(`--member names a member of the Thread's Map, and ${holder.slug} has none: launch without it, from the post.`);
  const note = noMap ? undefined : loadMapNote(source.file, cwd);
  const base = threadBase(dirname(dirname(directory)));
  const about = { links: holder.about, localRoot: inspectLocalRootIdentity(base).root_node_id ?? undefined };
  // A session that continues has its own post as the card. A member that is the post its Thread is attached to stays in the Map, at the
  // depth its author wrote: it may be in another root, and the card is read from this one.
  const roots = input.reach?.roots;
  const choice = note && !(roots && input.member === undefined) ? selectNote(note.map, noteCandidates(holder, started, source.post), input.member, about) : { started: true as const };
  const chosen = "started" in choice ? undefined : choice;
  const ordinal = chosen?.index;
  const selected = ordinal === undefined || !note ? undefined : note.map.members[ordinal] as MapPositionMember;
  if (selected && typeof selected.position !== "string") throw new Error(`Map member ${ordinal} is an address, not a Note at a position; choose a position member with --member.`);
  const pin = selected && note ? note.map.roots[selected.root]?.sha : undefined;
  if (selected && !pin) throw new Error(`Map member ${ordinal} is in root ${selected.root}, which has no pin; a launch reads its Note at a pin.`);
  // A post is loaded whole in its pinned Thread; any other Note (the one a Thread was opened on, one in a
  // Thread's notes/) is read by the Map at its declared depth, and the frame names it.
  const home = selected && isThreadPostPosition(selected.position) ? /^_threads\/([^/]+)\//.exec(selected.position)![1] : undefined;

  let pov: { path: string; text: string; name?: string; agreement: string } | undefined;
  if (input.pov !== undefined) {
    const valid = validateAgentPov(input.pov, { cwd });
    if (!valid.valid) throw new Error(valid.message);
    const contract = readFileSync(valid.contractPath, "utf8");
    pov = { path: valid.path, text: renderPovOrientation(valid, contract), name: agreementAgentName(contract), agreement: realOrSelf(valid.contractPath) };
  }

  // A post Note is read the way `agent run` reads it: pinned, in its own Thread. Its frame is laid out here.
  const noteDirectory = home ? join(dirname(directory), home) : undefined;
  // A card that is a post in another Thread is read whole: the session must be able to read it, as a Map member must.
  const cardRefused = noteDirectory && withhold ? withhold(realOrSelf(join(noteDirectory, basename(selected!.position)))) : undefined;
  if (cardRefused) throw new Error(`Map member ${ordinal} (${selected!.position}) can't be this launch's card: ${cardRefused}. Launch from a post the session can read, or name another member.`);
  const pinned = noteDirectory
    ? prepareThreadLaunch(pov?.path ?? base, noteDirectory, source.file, String(ordinal), { requireAuthor: false, readOnly: true })
    : undefined;
  const startedPosition = `_threads/${holder.slug}/${started.path}`;
  const launchNote: LaunchNote = !chosen
    ? { kind: "started", parts: { position: startedPosition, pin: committedAt(base, startedPosition, readFileSync(startedFile, "utf8")), threadName: holder.name,
      post: selectedPostLines(started), summaryFromBody: started.frontmatter.summary === undefined } }
    : pinned && noteDirectory
      ? { kind: "post", parts: pinned.parts, directory: noteDirectory, inLaunchThread: noteDirectory === directory }
      : { kind: "note", parts: { map: basename(source.file), ordinal: ordinal!, pin: pin!, position: selected!.position, depth: selected!.depth ?? "summary", by: chosen.by } };
  // The four parts' material: the Thread's files, the app's facts, and who "you" are.
  const owner = threadOwner(holder);
  const hereOf = hereFiles(holder, { holder: owner.owner_source === "readme" ? owner.owner : null });
  const since = postsSince(holder, source.post);
  // One builder (the human, 2026-12-16 14:29): a post that carries a Map of its own is launched with it, at the depths its author
  // wrote, whether or not the caller said package; every post is a line, the newest whole; the launch says what commit it is pinned at.
  const asPackage = !!input.package || source.origin === "started";
  // Layer 3 is progressive (the human, 2026-12-16 15:53): the newest few posts whole (never the card), and a line for the rest.
  // The card is what the launch loads whole as the Note: the post launched from, or a Map member. When it is not the post launched from, that
  // post still comes whole (it is what the agent chose to carry), then the newest few; the card is never repeated.
  const cardId = launchNote.kind === "started" ? started.id : launchNote.kind === "post" && pinned ? pinned.parentId : undefined;
  const wanted = input.history ?? DEFAULT_NEWEST;
  const wholePart = (post: (typeof holder.posts)[number], fromCard = false) => ({ id: post.id, ...(fromCard ? { started: true as const } : {}), position: `_threads/${holder.slug}/${post.path}`,
    pin: committedAt(base, `_threads/${holder.slug}/${post.path}`, readFileSync(join(directory, post.path), "utf8")), threadName: holder.name, post: selectedPostLines(post), summaryFromBody: post.frontmatter.summary === undefined });
  const shown = new Set([cardId, started.id, ...(noMap ? [source.post.id] : [])]);
  const newestPosts = wanted <= 0 ? [] : holder.posts.filter((post) => !shown.has(post.id)).slice(-wanted);
  const newest = [...(cardId !== started.id ? [wholePart(started, true)] : []), ...newestPosts.map((post) => wholePart(post))];
  const launchPin = headOf(base);
  const noteAt = launchNote.kind === "started" ? { thread: directory, post: started.id }
    : launchNote.kind === "post" && pinned ? { thread: launchNote.directory, post: pinned.parentId } : undefined;
  const you = input.facts?.you ?? pov?.name;
  const facts: HereFacts = { ...(input.facts ?? {}), ...(you ? { you } : {}) };
  const byId = new Map(holder.allPosts.map((post) => [post.id, post]));
  const forYou = you ? {
    asks: (hereOf.who.find((row) => row.name === you)?.asked ?? []).map((ask) => ({ ...ask, ...(byId.get(ask.id)?.frontmatter.name ? { name: String(byId.get(ask.id)!.frontmatter.name) } : {}) })),
    replies: repliesTo(holder, since.length, new Set([you])),
  } : undefined;
  const mapPointer = { members: note?.map.members.length ?? 0, file: source.file };
  const openingPost = noMap && source.post.id !== started.id
    ? { position: `_threads/${holder.slug}/${source.post.path}`, pin: committedAt(base, `_threads/${holder.slug}/${source.post.path}`, readFileSync(join(directory, source.post.path), "utf8")), threadName: holder.name,
      post: selectedPostLines(source.post), summaryFromBody: source.post.frontmatter.summary === undefined }
    : undefined;
  // A card that is a Note in the Map, no post, is read there at its declared depth: that member alone.
  const noteMap = launchNote.kind === "note"
    ? await loadMapOrientation(source.file, pov?.path ?? cwd, { only: [launchNote.parts.ordinal], budget: NO_BUDGET, tools: APP_READ_TOOLS, ...(withhold ? { withhold } : {}), ...(roots ? { roots } : {}) })
    : undefined;
  const frameOf = (sinceMax: number | undefined, caps: HereCaps, mapText?: string) => renderLaunchFrame({ holder, directory, started, map: source, since, note: launchNote, sinceMax,
    here: { files: hereOf, facts, caps }, sinceBudget: Number.POSITIVE_INFINITY, forYou, mapPointer, ...(openingPost ? { opening: openingPost } : {}), newest, launchPin, ...(asPackage ? { package: true } : {}), ...(mapText !== undefined ? { mapText } : noteMap ? { mapText: noteMap.text } : {}),
    you, holderName: owner.owner, ...(pov ? { povAgreement: pov.agreement } : {}), ...(input.noteDepth ? { noteDepth: input.noteDepth, ...(noteAt ? { noteAt } : {}) } : {}) });
  // Nothing gives way for size (the human, 2026-12-16: "We should allow for context closing and reload to have no limit"): every
  // post since the snapshot is a line, the Here lists keep their own counts, and a package's Map is read at the depths its author
  // wrote. An agent that wants less names a `--budget`, which still lowers the Map.
  let frame: LaunchFrame | undefined;
  let map: MapOrientationResult | undefined = noteMap;
  if (!asPackage) frame = frameOf(undefined, HERE_CAPS);
  else {
    const bare = frameOf(undefined, HERE_CAPS, "");
    // The app reads this text (CONTRACT §8.4): its agents have `look`, not `agent run`'s is_look.
    map = await loadLaunchMap(source.file, pov?.path ?? cwd, { pov: pov?.text, frame: bare.text, loadedAsNote: pinned?.citation, budget: input.budget, tools: APP_READ_TOOLS, ...(withhold ? { withhold } : {}), ...(roots ? { roots } : {}) });
    frame = frameOf(undefined, HERE_CAPS, map.text);
  }
  if (!frame) throw new Error("The launch's four parts could not be laid out.");

  const budget = map?.budget ?? 0;
  // The Map is inside the frame now (a package's, or the card's own member), or one pointer line in the rest.
  const text = [pov?.text, frame.text].filter(Boolean).join("\n\n");
  const sizes = launchSizes({ pov: pov?.text, frame: frame.text });
  const readAt = (entry: { path?: string; address: string }) => entry.path ?? entry.address;

  const cut: LaunchText["cut"] = [
    ...(map?.lowered ?? []).map((entry) => ({
      kind: "depth" as const,
      ...entry,
      reason: `over the Map's ${budget}-character budget (the agent chose it); read it whole at ${readAt(entry)}`,
    })),
    ...(map?.dropped ?? []).map((entry) => ({
      kind: "dropped" as const,
      ...entry,
      reason: `over the Map's ${budget}-character budget (the agent chose it) even at name; read it at ${readAt(entry)}`,
    })),
    ...(map?.withheld ?? []).map((entry) => ({
      kind: "withheld" as const,
      ...entry,
      reason: `not read for this session: ${entry.reason}`,
    })),
    ...(map?.pointers ?? []).map((entry) => ({
      kind: "pointer" as const,
      ...entry,
      reason: `a pointer only, not read here: ${entry.reason}`,
    })),
    ...(map?.legendOmitted ? [{ kind: "legend" as const, reason: `over the Map's ${budget}-character budget (the agent chose it); the legend is in ${basename(source.file)}` }] : []),
    ...(frame.omittedSince ? [{
      kind: "posts" as const,
      omitted: frame.omittedSince,
      reason: `the lines of posts since the snapshot are over the tail's budget; the oldest ${frame.omittedSince} are not listed; \`ideaspaces threads open ${holder.slug}\` lists every post`,
    }] : []),
  ];

  return {
    schema: "ideaspaces.threads.launch-text.v1",
    text,
    chars: text.length,
    bytes: sizes.total,
    max_bytes: null,
    ...(sizes.total > MAX_LAUNCH_BYTES ? { over_runtime_bound: true as const } : {}),
    thread: { slug: holder.slug, path: directory },
    post: { id: started.id, path: startedFile },
    map_post: { id: source.post.id, path: source.file, kind: source.post.kind, origin: source.origin },
    since: { total: since.length, listed: 0 },
    note: !chosen
      ? { kind: "post", thread: holder.slug, post: started.id, member: null, by: "started-from", position: startedPosition, pin: launchNote.kind === "started" ? launchNote.parts.pin : null, closed: holder.closed }
      : pinned
        ? { kind: "post", thread: pinned.receipt.thread, post: pinned.parentId, member: ordinal!, by: chosen.by, position: selected!.position, pin: pin!, closed: pinned.closed }
        : { kind: "note", member: ordinal!, by: chosen.by, position: selected!.position, pin: pin! },
    agreement: frame.agreement,
    head: frame.head,
    map: { budget: Number.isFinite(budget) ? budget : null, chars: map?.text.length ?? 0 },
    lowered: map?.lowered ?? [],
    dropped: map?.dropped ?? [],
    cut,
    merged: map?.merged ?? [],
    // A Note that is no post supplies no post: the receipt names the launch Thread and the Map member.
    receipt: pinned?.receipt ?? (!chosen
      ? { thread: holder.slug, name: holder.name, post_count: 1, people: started.frontmatter.author ? [started.frontmatter.author] : [], map: null }
      : { thread: holder.slug, name: holder.name, post_count: 0, people: [], map: `${basename(source.file)}#${ordinal}` }),
  };
}
