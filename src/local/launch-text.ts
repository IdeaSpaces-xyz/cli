import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter, type MapBlock, type MapPositionMember, type ThreadAttachment } from "@ideaspaces/protocol";
import { validateAgentPov } from "./agent-pov.js";
import { agreementSizeLine, aboutMember, type HeadPart, findLaunchMap, isThreadPostPosition, memberMatches, noteCandidates, postsSince, renderLaunchFrame, type LaunchFrame, type LaunchNote, type NoteChoice } from "./launch-point.js";
import { inspectLocalRootIdentity } from "../root-identity.js";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";
import { hereFiles, threadOwner, HERE_CAPS, HERE_CAPS_SMALL, type HereCaps, type HereFacts } from "./thread-here.js";
import { TAIL_BYTES } from "./launch-parts.js";
import { repliesTo } from "./inbox.js";
import { loadMapNote } from "./map-note.js";
import {
  loadMapOrientation,
  MAP_ORIENTATION_BUDGET,
  MapBudgetError,
  type MapOrientationDropped,
  type MapOrientationLowered,
  type MapOrientationMerged,
  type MapOrientationResult,
} from "./map-orientation.js";
import { prepareThreadLaunch, selectedPostLines, type ThreadReadReceipt } from "./thread-launch.js";
import { loadThread, resolveLocalThread, threadBase } from "./threads.js";

/**
 * What a launch may add to a runtime's argv in bytes: the Map, the Agreement and the Thread frame
 * together. Both runtimes receive it through `--append-system-prompt`; the message is separate.
 */
export const MAX_ORIENTATION_BYTES = 16 * 1024;
/**
 * When the core alone (the Agreement of the one who launches, the Thread's Agreement, the Note) passes the cap, the cap
 * gives way instead of the core: the Map gets this much room past the core, as a pointer at least (v26 V3; the cap bounds
 * only what can give way).
 */
const MAP_ROOM_PAST_CORE = [4096, 8192] as const;
/**
 * The room past the core when the Map is the package (`package`, Continue from here). Then the Map is what
 * the session was handed, not context beside it, so it gets its own budget's worth (12,000 characters, up to 3 bytes each),
 * whole when it fits, before 4 KiB (v26, Continue from here: d-pm's 15 members all dropped at 4 KiB).
 */
const PACKAGE_ROOM_PAST_CORE = [3 * MAP_ORIENTATION_BUDGET, MAP_ORIENTATION_BUDGET + 4096, 8192, 4096] as const;

/**
 * The bound no launch passes: both runtimes take the orientation as one `--append-system-prompt` argument, whose room the OS
 * bounds: Windows' whole command line is 32,767 characters, and Linux takes at most 128 KiB in one argument (macOS more). Past it
 * a launch can't start at all, so it is refused with the sizes, before a spawn that would fail with E2BIG. It is a limit of the
 * runtime, never a cut of the core. Each figure leaves room for the rest of the command line.
 */
export const MAX_LAUNCH_BYTES = process.platform === "win32" ? 28 * 1024 : 120 * 1024;

/**
 * The cap a launch's Map is held to, for both routes (`threads launch-text`, `agent run`): 16 KiB, unless the core alone (the
 * Agreement of the one who launches, and the Thread frame with its Agreement and Note) passes it, when the cap gives way to the
 * core and `room` past it. The core is never cut (the human, 2026-12-04, v26 V3).
 */
export function capFor(core: { pov?: string; frame?: string }, room: number = MAP_ROOM_PAST_CORE[0]): number {
  return Math.max(MAX_ORIENTATION_BYTES, Buffer.byteLength([core.pov, core.frame].filter(Boolean).join("\n\n")) + 2 + room);
}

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
 * The launch Map, read so that the whole launch fits `MAX_ORIENTATION_BYTES`: the Map takes the room
 * the Agreement and the Thread frame leave, up to its own budget. When that is less than it needs,
 * members are lowered and then dropped, the last first, and the Map says which. A frame and Agreement
 * that do not fit alone throw `LaunchSizeError`, since no Map can help; a room too small for even a
 * pointer to the Map throws `MapBudgetError`.
 */
export async function loadLaunchMap(
  reference: string,
  context: string,
  parts: { pov?: string; frame: string; loadedAsNote?: MapBlock; budget?: number; max?: number },
): Promise<MapOrientationResult> {
  const cap = parts.max ?? MAX_ORIENTATION_BYTES;
  const alone = launchSizes({ pov: parts.pov, frame: parts.frame });
  const refusal = launchSizeError(alone, cap);
  if (refusal) throw new LaunchSizeError(refusal, alone);
  const room = cap - Buffer.byteLength([parts.pov, parts.frame].filter(Boolean).join("\n\n")) - 2;
  let limit = Math.min(parts.budget ?? MAP_ORIENTATION_BUDGET, room);
  // The budget counts characters and the cap counts bytes. A read that comes out over the room by `over`
  // bytes is read again with its character limit lowered by `over`: every byte over is at least one
  // character over, so the second read lands inside the room unless the Map's multi-byte share moved
  // between reads, which a different cut can do. Six is a bound that cannot be reached with real text.
  for (let attempt = 0; attempt < 6 && limit > 0; attempt++) {
    let loaded: MapOrientationResult;
    try {
      loaded = await loadMapOrientation(reference, context, { budget: limit, loadedAsNote: parts.loadedAsNote });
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
  max_bytes: number;
  /** The Thread the session is launched from: its Agreement, Map and later posts frame the launch. */
  thread: { slug: string; path: string };
  /** The post the session starts from. */
  post: { id: string; path: string };
  /** The post whose Map was read: the post launched from when it carries one (`started`); else the Thread's newest post that carries one, of any kind (`post`), else its opening post (`opening`). */
  map_post: { id: string; path: string; kind: string; origin: "started" | "post" | "opening" };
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
  /** How the launch Thread's own Agreement went in: always `whole` (it is never cut, v26 V3), or `none` when it has none. */
  agreement: "whole" | "none";
  /**
   * The head, parts 1 and 2, in bytes, and each file it carries whole: the Agreement, the Notes it links for its terms, the
   * skills. It never gives way; this is what it costs.
   */
  head: { bytes: number; parts: HeadPart[] };
  /**
   * True when the core alone (both Agreements and the Note) passed `MAX_ORIENTATION_BYTES`. The cap gave way, not the core, and
   * `max_bytes` says to what. `max_bytes` can also pass the cap with the core under it, when what the core left wasn't room for
   * even a pointer to the Map; then this is absent.
   */
  core_over_cap?: true;
  /** True when the text passes `MAX_LAUNCH_BYTES`, what a runtime takes on its command line here: `agent run` can't start it. */
  over_runtime_bound?: true;
  map: { budget: number; chars: number };
  /** The Map's own record of members read at a lower depth than declared. `cut` carries the same members, each with the reason and where to read it. */
  lowered: MapOrientationLowered[];
  /** Members the Map dropped to fit, the last first. */
  dropped: MapOrientationDropped[];
  /** Everything that did not arrive whole, so a reader can reach it: lowered and dropped members with their addresses and paths, a dropped legend, posts not listed. Never an Agreement. */
  cut: Array<CutMember | CutDropped | CutLegend | CutPosts>;
  /** Members the Map left out because the same post is the Note. */
  merged: MapOrientationMerged[];
  receipt: ThreadReadReceipt;
}

export interface LaunchTextInput {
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
}

const POST_ID = /^msg_[0-9a-f-]+$/;

/** The repository's HEAD, when the file at `position` is committed there exactly as `text`; else null. Read-only Git. */
function committedAt(repo: string, position: string, text: string): string | null {
  const run = (args: string[]) => spawnSync(gitBinary(), ["-C", repo, ...args], { encoding: "utf8", env: sanitizedGitEnvironment({ GIT_OPTIONAL_LOCKS: "0" }), maxBuffer: 16 * 1024 * 1024, timeout: 5_000 });
  const head = run(["rev-parse", "--verify", "HEAD"]);
  const sha = head.status === 0 ? head.stdout.trim() : "";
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

  const source = findLaunchMap(holder, directory, started);
  const note = loadMapNote(source.file, cwd);
  const base = threadBase(dirname(dirname(directory)));
  const about = { links: holder.about, localRoot: inspectLocalRootIdentity(base).root_node_id ?? undefined };
  const choice = selectNote(note.map, noteCandidates(holder, started, source.post), input.member, about);
  const chosen = "started" in choice ? undefined : choice;
  const ordinal = chosen?.index;
  const selected = ordinal === undefined ? undefined : note.map.members[ordinal] as MapPositionMember;
  if (selected && typeof selected.position !== "string") throw new Error(`Map member ${ordinal} is an address, not a Note at a position; choose a position member with --member.`);
  const pin = selected ? note.map.roots[selected.root]?.sha : undefined;
  if (selected && !pin) throw new Error(`Map member ${ordinal} is in root ${selected.root}, which has no pin; a launch reads its Note at a pin.`);
  // A post is loaded whole in its pinned Thread; any other Note (the one a Thread was opened on, one in a
  // Thread's notes/) is read by the Map at its declared depth, and the frame names it.
  const home = selected && isThreadPostPosition(selected.position) ? /^_threads\/([^/]+)\//.exec(selected.position)![1] : undefined;

  let pov: { path: string; text: string; name?: string } | undefined;
  if (input.pov !== undefined) {
    const valid = validateAgentPov(input.pov, { cwd });
    if (!valid.valid) throw new Error(valid.message);
    const contract = readFileSync(valid.contractPath, "utf8");
    pov = { path: valid.path, text: renderPovOrientation(valid, contract), name: agreementAgentName(contract) };
  }

  // A post Note is read the way `agent run` reads it: pinned, in its own Thread. Its frame is laid out here.
  const noteDirectory = home ? join(dirname(directory), home) : undefined;
  const pinned = noteDirectory
    ? prepareThreadLaunch(pov?.path ?? base, noteDirectory, source.file, String(ordinal), { requireAuthor: false, readOnly: true, frameLimit: false })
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
  const noteAt = launchNote.kind === "started" ? { thread: directory, post: started.id }
    : launchNote.kind === "post" && pinned ? { thread: launchNote.directory, post: pinned.parentId } : undefined;
  const you = input.facts?.you ?? pov?.name;
  const facts: HereFacts = { ...(input.facts ?? {}), ...(you ? { you } : {}) };
  const byId = new Map(holder.allPosts.map((post) => [post.id, post]));
  const forYou = you ? {
    asks: (hereOf.who.find((row) => row.name === you)?.asked ?? []).map((ask) => ({ ...ask, ...(byId.get(ask.id)?.frontmatter.name ? { name: String(byId.get(ask.id)!.frontmatter.name) } : {}) })),
    replies: repliesTo(holder, since.length, new Set([you])),
  } : undefined;
  const mapPointer = { members: note.map.members.length, file: source.file };
  // A card that is a Note in the Map, no post, is read there at its declared depth: that member alone.
  const noteMap = launchNote.kind === "note"
    ? await loadMapOrientation(source.file, pov?.path ?? cwd, { only: [launchNote.parts.ordinal] })
    : undefined;
  const frameOf = (sinceMax: number | undefined, caps: HereCaps, mapText?: string) => renderLaunchFrame({ holder, directory, started, map: source, since, note: launchNote, sinceMax,
    here: { files: hereOf, facts, caps }, forYou, mapPointer, ...(input.package ? { package: true } : {}), ...(mapText !== undefined ? { mapText } : noteMap ? { mapText: noteMap.text } : {}),
    you, holderName: owner.owner, ...(input.noteDepth ? { noteDepth: input.noteDepth, ...(noteAt ? { noteAt } : {}) } : {}) });
  const listable = frameOf(undefined, HERE_CAPS).listed;
  // The tail gives way in this order: the lines of posts since the snapshot, then its lists. The head (both Agreements, the
  // skills, who's here) and the card never do (the human, 2026-12-04, v26 V3).
  const steps: Array<{ sinceMax: number; caps: HereCaps }> = [
    ...Array.from({ length: listable + 1 }, (_, i) => ({ sinceMax: listable - i, caps: HERE_CAPS })),
    { sinceMax: 0, caps: HERE_CAPS_SMALL },
  ];
  let frame: LaunchFrame | undefined;
  let map: MapOrientationResult | undefined = noteMap;
  let max = MAX_ORIENTATION_BYTES;
  let coreBytes = 0;
  if (!input.package) {
    for (const step of steps) { frame = frameOf(step.sinceMax, step.caps); if (frame.tailBytes <= TAIL_BYTES) break; }
    const total = Buffer.byteLength([pov?.text, frame!.text].filter(Boolean).join("\n\n"));
    if (total > MAX_ORIENTATION_BYTES) { max = total; coreBytes = total; }
  } else {
    // A package is what the session was handed: its Map goes under the card, with its own budget past the core at every step.
    let failure: unknown;
    const attempt = async (step: { sinceMax: number; caps: HereCaps }, cap: number) => {
      const bare = frameOf(step.sinceMax, step.caps, "");
      try {
        map = await loadLaunchMap(source.file, pov?.path ?? cwd, { pov: pov?.text, frame: bare.text, loadedAsNote: pinned?.citation, budget: input.budget, max: cap });
        frame = frameOf(step.sinceMax, step.caps, map.text);
        max = cap;
        return true;
      } catch (error) {
        if (!(error instanceof LaunchSizeError) && !(error instanceof MapBudgetError)) throw error;
        failure = error;
        return false;
      }
    };
    let fitted = false;
    const stepCap = (step: { sinceMax: number; caps: HereCaps }) => capFor({ pov: pov?.text, frame: frameOf(step.sinceMax, step.caps, "").text }, PACKAGE_ROOM_PAST_CORE[0]);
    // The tail keeps its budget here too: the steps whose tail passes it are skipped, the smallest always tried.
    const within = steps.filter((step, i) => i === steps.length - 1 || frameOf(step.sinceMax, step.caps, "").tailBytes <= TAIL_BYTES);
    for (const step of within) if ((fitted = await attempt(step, stepCap(step)))) break;
    if (!fitted) {
      const smallest = steps.at(-1)!;
      const core = { pov: pov?.text, frame: frameOf(smallest.sinceMax, smallest.caps, "").text };
      coreBytes = Buffer.byteLength([core.pov, core.frame].filter(Boolean).join("\n\n"));
      for (const room of PACKAGE_ROOM_PAST_CORE) if (await attempt(smallest, capFor(core, room))) break;
    }
    if (!map || !frame) {
      const sizes = launchSizes({ pov: pov?.text, frame: frame?.text });
      throw new LaunchSizeError(
        `The Agreement of the one who launches (${sizes.pov} bytes) and the Thread's four parts (${sizes.frame} bytes) leave no room for even a pointer to the package's Map. ` +
        `${failure instanceof Error ? failure.message : ""} Launch with a shorter Agreement, or from a Thread whose Note is shorter.`.trim(),
        sizes,
      );
    }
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
      reason: `over the Map's ${budget}-character budget; read it whole at ${readAt(entry)}`,
    })),
    ...(map?.dropped ?? []).map((entry) => ({
      kind: "dropped" as const,
      ...entry,
      reason: `over the Map's ${budget}-character budget even at name; read it at ${readAt(entry)}`,
    })),
    ...(map?.legendOmitted ? [{ kind: "legend" as const, reason: `over the Map's ${budget}-character budget; the legend is in ${basename(source.file)}` }] : []),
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
    max_bytes: max,
    ...(coreBytes > MAX_ORIENTATION_BYTES ? { core_over_cap: true as const } : {}),
    ...(sizes.total > MAX_LAUNCH_BYTES ? { over_runtime_bound: true as const } : {}),
    thread: { slug: holder.slug, path: directory },
    post: { id: started.id, path: startedFile },
    map_post: { id: source.post.id, path: source.file, kind: source.post.kind, origin: source.origin },
    since: { total: since.length, listed: since.length - frame.omittedSince },
    note: !chosen
      ? { kind: "post", thread: holder.slug, post: started.id, member: null, by: "started-from", position: startedPosition, pin: launchNote.kind === "started" ? launchNote.parts.pin : null, closed: holder.closed }
      : pinned
        ? { kind: "post", thread: pinned.receipt.thread, post: pinned.parentId, member: ordinal!, by: chosen.by, position: selected!.position, pin: pin!, closed: pinned.closed }
        : { kind: "note", member: ordinal!, by: chosen.by, position: selected!.position, pin: pin! },
    agreement: frame.agreement,
    head: frame.head,
    map: { budget, chars: map?.text.length ?? 0 },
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
