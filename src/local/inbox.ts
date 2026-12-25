/**
 * `threads inbox`: one read of what waits for a reader in this Space's Threads.
 *
 * - **Asks:** posts whose `to` (protocol #96) names one of the reader's names, open by the protocol's one ask rule
 *   (`asksTo`, protocol 0.36.0; Inbox and listening, rule 2): an ask is open until the one asked answers it, a reply or
 *   a mark naming it, the asker withdraws it, or the Thread closes. Writing elsewhere in the Thread ends nothing. A person's agent ticks one of their asks off with a `done` mark
 *   on it, signed for them; nothing else an agent writes on its person's sign-in ends their asks. In a Thread the host
 *   names in `onlyReaderEnds`, only the reader ends asks, and a tick ends nothing. Reading an ask, opening its Thread or
 *   `threads ack` doesn't end it (the human, 2026-11-21, v23 msg_ef8b252e).
 *   The asker's correction keeps the ask and fixes what it says: its row shows the newest such correction's words and id
 *   (the post to reply under), with the ask's own id in `asks_since`.
 * - **Moved:** the Threads that moved since this reader's held position, as `threads recent --reader`
 *   reads them (a reader's first look stores a baseline), each with its newest post.
 * - **Replies:** of those new posts, the ones that reply (`in_reply_to`) to a post the reader wrote, by someone else
 *   (v26, AX msg_2970effd). One clears when the reader has seen its post, by the Thread's own seen set (`threads ack <thread>
 *   --post` or `--through`, `threads open --ack`), or when the reader's position passes it, as `moved` does; not when the reader
 *   writes (that is what ends an ask). Seeing one clears it and nothing else. Nothing here wakes anyone: it is a read.
 *
 * Who wrote a post is the agent its `written_by` names, when it names one, else its author: a post an
 * agent wrote beside its person is the agent's, never the person's, and a post nobody signed is nobody's.
 *
 * Names are claims, compared exactly and never resolved, as the protocol says. Nothing is written here
 * except the baseline `threads recent` stores on a reader's first look; no post is marked read.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { entryWriter, type Ask, type ThreadPost } from "@ideaspaces/protocol";
import { askStates, type AskOptions } from "./ask-rule.js";
export { askStates, ASK_RULE_CUTOVER, type AskOptions } from "./ask-rule.js";
import { attachmentText, loadThread, readCursor, type LocalThread } from "./threads.js";
import { recentForReader, type MovedThread } from "./thread-recent.js";
import type { WrittenBy } from "./writer-identity.js";
import { writtenBy } from "./who-is-writing.js";
import { writtenByRow } from "./claims.js";
import { HEAD_BYTES, sameFacts, scanThread, ThreadIndex, type IndexInfo, type ThreadRecord, type ThreadScan } from "./thread-index.js";
/** How much of an ask's body a row shows. */
export const EXCERPT_CHARS = 280;

export interface InboxAsk {
  thread: string; slug: string; thread_name: string;
  /** `written_by` is the parsed claim of the agent that wrote it, beside the person in `author`. */
  post: { id: string; date: string | null; author: string | null; written_by?: WrittenBy; name?: string; summary?: string; excerpt: string;
    /** Its place in the Thread's folder: the index of its file among the post files, by name. */
    seq?: number;
    /** Its tags as written, one line each, at most 20. */
    tags?: string[] };
  /** The ask's own id, when `post` is its asker's newest correction of it: the same ask, said better. */
  asks_since?: string;
  to: string[];
  /** The reader's names this post names, in the post's order. */
  matched: string[];
  /** Whole days since the ask's date, when it has one (`threads inbox` only). */
  age_days?: number;
  /** What happened in its Thread after it, as pointers (`threads inbox` only). */
  since?: AskSince;
}

/** One post a pointer names: its whole id, who wrote it (a claim), and its kind or mark when it isn't a plain post. */
export interface SincePost { id: string; writer: string | null; kind?: string; mark?: string }

/**
 * What happened in an ask's Thread after the ask, worked out from the Thread's files at each read; nothing is stored.
 * Each list is in the Thread's order. It ends nothing: what ends an ask is the protocol's rule (`asksTo`).
 */
export interface AskSince {
  /** Posts that name the ask in `in_reply_to`: replies and marks, by anyone. */
  replies: SincePost[];
  /** Posts the reader wrote after the ask that don't reply to it. */
  yours: SincePost[];
  /** Corrections that supersede the ask, by someone who can't withdraw it. */
  corrections: SincePost[];
  /** The rest of its branch: posts below its replies in the reply graph, by anyone. */
  below: SincePost[];
  /** The Thread was moved under another post after the ask: the newest reframe after it, and where the Thread is now. */
  moved?: { post: string; parent: string };
  /** Every readable post after the ask, marks included. */
  later: number;
}

/**
 * An ask to the reader that is no longer open, by the same rule and in the same read as the open ones (`--ended-days`):
 * the host's Ended shows these without reading the Threads again (Performance msg_c74db4f4).
 */
export interface InboxEnded extends InboxAsk {
  /** Where the protocol's rule left it: answered (the reader wrote, or a tick), withdrawn by its asker, or its Thread closed. */
  state: "answered" | "withdrawn" | "closed";
  /** The firefly that ticked it off, as `written_by.agent`, when a tick ended it. */
  agent?: string;
  /** When it ended: the ending's date, else the ask's. */
  at: string | null;
  /** The entry that ended it, read from its own file: the answer, the withdrawing correction, or the closing. */
  ending?: { id: string; date: string | null; author: string | null; written_by?: WrittenBy; kind: string; mark?: string; in_reply_to: string[];
    body: string; cut?: true };
}
/** The most of an ending's body a row carries, as the Inbox's panel shows it. */
export const ENDING_BODY_BYTES = 32 * 1024;

export interface InboxMoved extends MovedThread {
  path: string; name: string;
  newest?: { id: string; date: string | null; author: string | null; written_by?: WrittenBy; name?: string };
}

/**
 * A new post, by someone else, that replies to a post the reader wrote: "replied to you". A mark replies too; its `kind` and
 * `mark` are said, so a host can read a `done` mark as "marked your post done". Read from the post's own file.
 */
export interface InboxReply {
  thread: string; slug: string; thread_name: string;
  post: { id: string; date: string | null; author: string | null; written_by?: WrittenBy; name?: string; summary?: string; kind?: string; mark?: string; excerpt: string };
  /** Who wrote it, by the protocol's rule (`entryWriter`): the agent `written_by` names, else its author; null when nobody signed it. */
  writer: string | null;
  /** The reader's post it replies to; the first, in the reply's own order, when it names several. */
  replying_to: string;
  reason: "replied";
}

/** One Thread's open asks, for a reader working through them by Thread (the human, 2026-12-04, via d-pm's walk). */
export interface InboxGroup { thread: string; slug: string; thread_name: string; asks: string[] }

export interface InboxResult {
  asks: InboxAsk[];
  /** The same asks grouped by Thread: Threads in the order of their oldest ask, each ask's id in order. */
  by_thread: InboxGroup[];
  /** With `endedSince`: the reader's asks that ended at or after it, newest first. */
  ended?: InboxEnded[];
  /** New posts by others that reply to the reader's posts, in the Threads that moved and not yet seen by the reader: oldest first. */
  replies: InboxReply[];
  /** `yours`: Threads that moved only by the reader's own posts, left out of `threads` and `moved`. */
  moved: { baseline: boolean; threads: InboxMoved[]; moved: number; yours?: number; cursor: string };
  /** Threads that couldn't be read: they may hold an ask that isn't listed. */
  warnings: string[];
  /** How it was read: the index or the files (`--json` only). */
  index: IndexInfo;
}

/** Whether any post file of this Thread has a `to:` line in its frontmatter: only those are loaded whole. */
function mayAsk(dir: string): boolean {
  const buffer = Buffer.alloc(HEAD_BYTES);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name === "README.md") continue;
    let fd: number | undefined;
    try {
      fd = openSync(join(dir, entry.name), "r");
      const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
      const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(buffer.toString("utf8", 0, read))?.[1];
      if (head === undefined || /^to:/m.test(head)) return true; // a header past the bytes read: load it to be sure
    } catch { return true; } finally { if (fd !== undefined) closeSync(fd); }
  }
  return false;
}

const plain = (body: string) => {
  const text = body.replace(/\s+/g, " ").trim();
  return [...text].length > EXCERPT_CHARS ? `${[...text].slice(0, EXCERPT_CHARS - 1).join("").trimEnd()}…` : text;
};

/** The asks one Thread holds open for these names, in the Thread's order. */
export function threadAsks(thread: LocalThread, names: ReadonlySet<string>, options: AskOptions = {}): InboxAsk[] {
  return toRows(thread, askStates(thread, names, options), new Map(thread.allPosts.map((post) => [post.id, post])));
}

/** A post's tags as written: one line each, at most 20 of at most 100 characters. */
function tagsOf(value: unknown): string[] | undefined {
  const list = (Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : []).filter((tag): tag is string => typeof tag === "string")
    .map((tag) => tag.trim()).filter((tag) => tag && tag.length <= 100 && !/[\r\n]/.test(tag));
  return list.length ? list.slice(0, 20) : undefined;
}

/** Each post file's place in its Thread's folder, by name, as a host lists the folder: every `.md` file but the README. */
function folderPlaces(dir: string): Map<string, number> {
  let names: string[] = [];
  try { names = readdirSync(dir).filter((name) => name.endsWith(".md") && name !== "README.md").sort(); } catch { /* none */ }
  return new Map(names.map((name, at) => [name, at]));
}

/**
 * One ask as a row. Who asks and whom are the ask's (`post`); its words, date, tags, place and the id to reply under are
 * `said`'s: the ask itself, or its asker's newest correction of it.
 */
function askRow(thread: LocalThread, ask: Ask, post: ThreadPost, said: ThreadPost, places: () => Map<string, number>): InboxAsk {
  const seq = places().get(basename(said.path));
  const tags = tagsOf((said.frontmatter as Record<string, unknown>).tags);
  return { thread: thread.path, slug: thread.slug, thread_name: thread.name,
    post: { id: said.id, date: said.date ?? null, author: post.frontmatter.author ?? null,
      ...(writtenBy(post.frontmatter) ? { written_by: writtenBy(post.frontmatter)! } : {}),
      ...(said.frontmatter.name ? { name: said.frontmatter.name } : {}), ...(said.frontmatter.summary ? { summary: said.frontmatter.summary } : {}),
      excerpt: plain(said.body), ...(seq !== undefined ? { seq } : {}), ...(tags ? { tags } : {}) },
    ...(said.id !== post.id ? { asks_since: post.id } : {}),
    to: post.to!, matched: ask.matched };
}

const lazy = <T>(make: () => T) => { let value: T | undefined; return () => (value ??= make()); };

/** The open ones of these asks, as the inbox lists them. */
function toRows(thread: LocalThread, asks: readonly Ask[], byId: ReadonlyMap<string, ThreadPost>): InboxAsk[] {
  const places = lazy(() => folderPlaces(thread.path));
  const sorted = lazy(() => [...byId.values()].sort(fileOrder));
  return asks.flatMap((ask) => {
    const post = byId.get(ask.id);
    if (ask.state !== "open" || !post) return [];
    return [askRow(thread, ask, post, correctionsOf(post, sorted()).at(-1) ?? post, places)];
  });
}

/** Whose sign-in a post is on: its `author`, else a legacy `actor_ref` (the protocol's signer). */
const signerOf = (post: ThreadPost): string | undefined => {
  const fm = post.frontmatter as Record<string, unknown>;
  return (typeof fm.author === "string" && fm.author) || (typeof fm.actor_ref === "string" && fm.actor_ref) || undefined;
};

/** The protocol's own test of the asker: on the ask's sign-in, written by the ask's writer or by the person who signed it. */
function askerOf(ask: ThreadPost): (other: ThreadPost) => boolean {
  const signer = signerOf(ask);
  return (other) => { const by = entryWriter(other); return signer !== undefined && signerOf(other) === signer && (by === entryWriter(ask) || by === signer); };
}

/** The asker's own corrections of an ask, in the order given. */
const correctionsOf = (ask: ThreadPost, sorted: readonly ThreadPost[]): ThreadPost[] => {
  const asker = askerOf(ask);
  return sorted.filter((other) => other.kind === "correction" && other.supersedes === ask.id && asker(other));
};

/**
 * What withdrew an ask, by the protocol's own test of the asker (on the ask's sign-in, written by the ask's writer or by
 * the person who signed it): since 0.36.0 the asker's `withdrawn` mark on the ask or on the asker's correction of it; before
 * the cut-over, the asker's correction. The mark first, then the correction, each the first in the folder's order.
 */
function withdrawing(ask: ThreadPost, sorted: readonly ThreadPost[]): ThreadPost | undefined {
  const asker = askerOf(ask);
  const corrections = correctionsOf(ask, sorted);
  const targets = new Set([ask.id, ...corrections.map((other) => other.id)]);
  const mark = sorted.find((other) => other.kind === "mark" && other.mark === "withdrawn" && other.inReplyTo.length === 1 && targets.has(other.inReplyTo[0]!) && asker(other));
  return mark ?? corrections[0];
}

/**
 * The ones that aren't open and ended at or after `since` (ms), each with the entry that ended it. `byId` holds every post
 * the rule read; `whole` the asks' and endings' posts read whole from their files, whose words are shown.
 */
function toEnded(thread: LocalThread, asks: readonly Ask[], byId: ReadonlyMap<string, ThreadPost>, whole: ReadonlyMap<string, ThreadPost>, since: number): InboxEnded[] {
  const places = lazy(() => folderPlaces(thread.path));
  const sorted = lazy(() => [...byId.values()].sort(fileOrder));
  return asks.flatMap((ask): InboxEnded[] => {
    if (ask.state === "open") return [];
    const post = whole.get(ask.id) ?? byId.get(ask.id);
    if (!post) return [];
    const endingId = ask.state === "answered" ? ask.answer : ask.state === "closed" ? ask.closed : withdrawing(post, sorted())?.id;
    const ending = endingId ? whole.get(endingId) ?? byId.get(endingId) : undefined;
    const authored = (entry: ThreadPost) => typeof entry.frontmatter.date === "string" && entry.frontmatter.date ? entry.frontmatter.date : entry.date ?? null;
    const at = (ending && authored(ending)) ?? authored(post);
    if (!at || !(Date.parse(at) >= since)) return [];
    let body: string | undefined, cut = false;
    if (ending) {
      const bytes = Buffer.from(ending.body ?? "", "utf8");
      cut = bytes.length > ENDING_BODY_BYTES;
      body = (cut ? bytes.subarray(0, ENDING_BODY_BYTES).toString("utf8").replace(/\uFFFD+$/u, "") : bytes.toString("utf8")).trim();
    }
    // A correction that is itself the ending (before the cut-over it withdrew the ask) is not the ask said better.
    const last = correctionsOf(post, sorted()).at(-1);
    const said = last && !(ask.state === "withdrawn" && ending?.kind === "correction") ? whole.get(last.id) ?? last : post;
    return [{ ...askRow(thread, ask, post, said, places), state: ask.state, ...(ask.agent ? { agent: ask.agent } : {}), at,
      ...(ending ? { ending: { id: ending.id, date: authored(ending), author: ending.frontmatter.author ?? null,
        ...(writtenBy(ending.frontmatter) ? { written_by: writtenBy(ending.frontmatter)! } : {}), kind: ending.kind ?? "post",
        ...(ending.mark !== undefined ? { mark: ending.mark } : {}), in_reply_to: [...ending.inReplyTo], body: body!, ...(cut ? { cut: true as const } : {}) } } : {}) }];
  });
}

/** `mayAsk`'s rule on one head the sweep already read: no frontmatter in the bytes read, or a `to:` line in it. */
function headMayAsk(head: string | null | undefined): boolean {
  if (head === null || head === undefined) return true;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
  return fm === undefined || /^to:/m.test(fm);
}

/**
 * Whether this head's `to` may name one of these, read from the file's own bytes, never from a row: a superset of the
 * posts that ask them, so a row that dropped a `to` can't hide an ask (Security I1, `forged_to_drops_no_ask`). Anything
 * the line scan can't read plainly (a header past the bytes read, an escape, an anchor, an alias, a tag, a quote
 * doubled, a flow list left open) counts as may.
 */
function headMayName(head: string | null | undefined, names: readonly string[]): boolean {
  if (head === null || head === undefined) return true;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
  if (fm === undefined) return true;
  const block = /^(?:to|"to"|'to')[ \t]*:(.*(?:\r?\n(?:[ \t]|-).*)*)/m.exec(fm)?.[1];
  if (block === undefined) return false;
  if (/[\\&*!]|''/.test(block) || (block.includes("[") && !block.includes("]"))) return true;
  return names.some((name) => block.includes(name));
}

const unreadableWarning = (slug: string, count: number) =>
  `Thread ${slug} has ${count} post${count === 1 ? "" : "s"} that can't be read; an ask there may be missing or shown as unanswered.`;

/**
 * `facts`: each Thread the read parsed for its asks, by folder, as the ask rule read it (the files, or the index's checked rows):
 * what happened since an ask is worked out from these, with no second read (Desktop Bugs msg_3e3ebcf8).
 */
interface AsksRead { asks: InboxAsk[][]; ended: InboxEnded[][]; warnings: string[]; index: IndexInfo; scans?: Map<string, ThreadScan>; start?: bigint; handle?: ThreadIndex; facts: Map<string, LocalThread> }

/**
 * What the host passes for a read: the Threads, by folder name, where only the reader ends asks (`onlyReaderEnds`), the
 * instant before which asks read by the earlier rule (`cutover`, default `ASK_RULE_CUTOVER`; `null` for none), and, for
 * Ended, the moment (ms) from which asks that ended are listed too (`endedSince`).
 */
export interface InboxOptions { onlyReaderEnds?: ReadonlySet<string>; cutover?: string | null; endedSince?: number }
const askOptions = (options: InboxOptions, slug: string): AskOptions => ({
  ...(options.onlyReaderEnds?.has(slug) ? { onlyReaderEnds: true } : {}), ...(options.cutover !== undefined ? { cutover: options.cutover } : {}) });

/** The asks of each reader (a set of names each), from the files: each Thread that may ask is loaded once for all. */
function asksFromFiles(threadsDir: string, slugs: readonly string[], readers: ReadonlyArray<ReadonlySet<string>>, index: IndexInfo, options: InboxOptions): AsksRead {
  const warnings: string[] = [];
  const asks: InboxAsk[][] = readers.map(() => []);
  const facts = new Map<string, LocalThread>();
  const ended: InboxEnded[][] = readers.map(() => []);
  for (const slug of slugs) {
    const dir = join(threadsDir, slug);
    try {
      if (!mayAsk(dir)) continue;
      const thread = loadThread(dir);
      facts.set(thread.path, thread);
      index.parsed++;
      // A post that can't be read may be an ask, or its answer: say so, so the inbox is never complete by mistake.
      if (thread.unreadablePosts.length) warnings.push(unreadableWarning(slug, thread.unreadablePosts.length));
      readers.forEach((names, n) => {
        const states = askStates(thread, names, askOptions(options, slug));
        const byId = new Map(thread.allPosts.map((post) => [post.id, post]));
        asks[n]!.push(...toRows(thread, states, byId));
        if (options.endedSince !== undefined) ended[n]!.push(...toEnded(thread, states, byId, byId, options.endedSince));
      });
    } catch (error) {
      warnings.push(`Thread ${slug} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { asks, ended, warnings, index, facts };
}

/**
 * One Thread's asks for each reader, from the index, with every fact that could hide an ask checked against its file
 * (Security I1). Each post whose `to` may name a reader, by its bytes or by its row, is parsed from its file and must agree
 * with its row. The one rule (protocol 0.35.0) then reads the rows' facts, which hold all it reads (who wrote each post,
 * its kind, mark, `in_reply_to`, `supersedes`, `closed`), and each post it says ended an ask is parsed from its file too:
 * the reader's writing or the tick that answered it, the correction that withdrew it, the post that closed the Thread.
 * A row with no file, or one that disagrees, is a control failure (I2): the Thread is re-derived from its files and the
 * answer is theirs.
 */
function asksFromIndex(index: ThreadIndex, scan: ThreadScan, start: bigint, readers: ReadonlyArray<ReadonlySet<string>>, union: readonly string[], options: AskOptions, endedSince?: number): { asks: InboxAsk[][]; ended: InboxEnded[][]; unreadable: number; facts: LocalThread } | { warning: string } | { thread: LocalThread } {
  // What the read prints of the Thread (its name, its unreadable posts) comes from its files, never a row (IX1-A).
  const checked = index.checked(scan, start);
  const answer = (rec: ThreadRecord) => "error" in rec.state ? { warning: `Thread ${scan.slug} cannot be read: ${rec.state.error}` } : { thread: rec.thread! };
  if ("error" in checked.record.state) return answer(checked.record);
  if (checked.record.thread || !checked.thread) return answer(checked.record.thread ? checked.record : index.ensure(scan, start, true));
  const state = checked.thread;
  const disagree = (detail: string, file: string) => answer(index.disagreed(scan, start, { detail, file }));
  const full = () => answer(index.ensure(scan, start, true));
  const wanted = new Set(union);
  const candidates = new Set(index.addressed(scan.slug, union));
  for (const entry of scan.entries) if (entry.head !== undefined && headMayName(entry.head, union)) candidates.add(entry.name);
  const asking = new Map<string, ThreadPost>();
  for (const file of [...candidates].sort()) {
    const row = index.post(scan.slug, file);
    const post = index.readPost(scan.slug, file);
    if (post === "missing") { if (row) return disagree("row without a file", file); continue; }
    if (post === "invalid") { if (row) return disagree("row for a file that doesn't parse", file); continue; }
    const asks = (post.to ?? []).some((name) => wanted.has(name));
    if (!row) { if (asks) return disagree("ask without a row", file); continue; }
    if (!sameFacts(row.post, post)) return disagree("facts", file);
    if (post.kind === "mark") return full(); // a mark's place in the timeline needs its Thread: read it from the files
    if (row.ord < 0) return disagree("ask out of the timeline", file);
    if (asks) asking.set(file, { ...post, path: file });
  }
  if (!asking.size) return { asks: readers.map(() => []), ended: readers.map(() => []), unreadable: state.unreadablePosts.length, facts: state as LocalThread };
  // The rows' facts, with each ask's own post read whole from its file (its words are shown).
  const lite = { ...state, allPosts: state.allPosts.map((post) => asking.get(post.path) ?? post) } as LocalThread;
  const states = readers.map((names) => askStates(lite, names, options));
  // Each post the rule says ended an ask must be its file's: a planted row must not end one.
  const byId = new Map(lite.allPosts.map((post) => [post.id, post]));
  const ending = new Set<string>();
  for (const ask of states.flat()) {
    // An asker's correction gives the row its words and id, so its row must be its file's.
    for (const correction of correctionsOf(byId.get(ask.id)!, lite.allPosts)) ending.add(correction.path);
    if (ask.state === "open") continue;
    for (const id of [ask.answer, ask.closed]) if (id && byId.has(id)) ending.add(byId.get(id)!.path);
    // What withdrew it: the asker's withdrawn mark on it, or, before the cut-over, the asker's correction of it.
    if (ask.state === "withdrawn") for (const post of lite.allPosts) {
      if ((post.kind === "correction" && post.supersedes === ask.id) || (post.kind === "mark" && post.mark === "withdrawn")) ending.add(post.path);
    }
  }
  // And every row that claims a reader as its writer, by `written_by`'s name or address (AR-A): such a claim decides whose
  // writing a post is, so its row must be its file's, whether or not the rule took it as an ending.
  for (const post of lite.allPosts) {
    const raw = (post.frontmatter as Record<string, unknown>).written_by as { agent?: unknown; name?: unknown } | undefined;
    const claims = [post.writtenBy?.agent, post.writtenBy?.name, raw && typeof raw === "object" ? raw.agent : undefined, raw && typeof raw === "object" ? raw.name : undefined];
    if (claims.some((name) => typeof name === "string" && wanted.has(name.trim()))) ending.add(post.path);
  }
  // Each ending's file, read here to check it, is kept whole: Ended shows its words.
  const whole = new Map([...asking.values()].map((post) => [post.id, post]));
  for (const file of [...ending].sort()) {
    if (asking.has(file)) continue;
    const row = index.post(scan.slug, file);
    const post = index.readPost(scan.slug, file);
    if (post === "missing") return disagree("ending without a file", file);
    if (post === "invalid") return disagree("ending that doesn't parse", file);
    if (!row || !sameFacts(row.post, post)) return disagree("ending facts", file);
    whole.set(post.id, { ...post, path: file });
  }
  const shown = new Map(lite.allPosts.map((post) => [post.id, whole.get(post.id) ?? post]));
  return { asks: states.map((list) => toRows(lite, list, shown)),
    ended: states.map((list) => endedSince === undefined ? [] : toEnded(lite, list, shown, whole, endedSince)), unreadable: state.unreadablePosts.length, facts: lite };
}

function readAsks(threadsDir: string, root: string, readers: ReadonlyArray<ReadonlySet<string>>, keep = false, options: InboxOptions = {}): AsksRead {
  const slugs = existsSync(threadsDir) ? readdirSync(threadsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name) : [];
  const opened = ThreadIndex.open(root, threadsDir);
  if (!(opened instanceof ThreadIndex)) return asksFromFiles(threadsDir, slugs, readers, opened, options);
  const index = opened;
  const union = [...new Set(readers.flatMap((names) => [...names]))];
  const warnings: string[] = [];
  const asks: InboxAsk[][] = readers.map(() => []);
  const ended: InboxEnded[][] = readers.map(() => []);
  const scans = new Map<string, ThreadScan>();
  const facts = new Map<string, LocalThread>();
  const start = ThreadIndex.now();
  try {
    for (const slug of slugs) {
      const scan = scanThread(join(threadsDir, slug), slug, start, true);
      scans.set(slug, scan);
      if (scan.error) { warnings.push(`Thread ${slug} cannot be read: ${scan.error}`); continue; }
      if (!scan.entries.some((entry) => entry.head !== undefined && headMayAsk(entry.head))) continue;
      const found = asksFromIndex(index, scan, start, readers, union, askOptions(options, slug), options.endedSince);
      if ("warning" in found) { warnings.push(found.warning); continue; }
      const read = "thread" in found ? found.thread : found.facts;
      facts.set(read.path, read);
      const unreadable = "thread" in found ? found.thread.unreadablePosts.length : found.unreadable;
      if (unreadable) warnings.push(unreadableWarning(slug, unreadable));
      readers.forEach((names, n) => {
        if (!("thread" in found)) { asks[n]!.push(...found.asks[n]!); ended[n]!.push(...found.ended[n]!); return; }
        // Read from its files: every post whole.
        const states = askStates(found.thread, names, askOptions(options, slug));
        const byId = new Map(found.thread.allPosts.map((post) => [post.id, post]));
        asks[n]!.push(...toRows(found.thread, states, byId));
        if (options.endedSince !== undefined) ended[n]!.push(...toEnded(found.thread, states, byId, byId, options.endedSince));
      });
    }
  } catch (error) {
    index.close();
    throw error;
  }
  if (!keep) index.close();
  return { asks, ended, warnings, index: index.info, scans, start, facts, ...(keep ? { handle: index } : {}) };
}

const byDate = (a: InboxAsk, b: InboxAsk) => (a.post.date ?? "").localeCompare(b.post.date ?? "") || a.post.id.localeCompare(b.post.id);

const DAY_MS = 86_400_000;
const fileOrder = (a: ThreadPost, b: ThreadPost) => {
  const x = basename(a.path), y = basename(b.path);
  return x < y ? -1 : x > y ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};
const sincePost = (post: ThreadPost): SincePost => ({ id: post.id, writer: entryWriter(post) ?? null,
  ...(post.kind !== "post" ? { kind: post.kind } : {}), ...(post.mark !== undefined ? { mark: post.mark } : {}) });

/**
 * What happened after one ask in its Thread, by the Thread's order (file names, then ids), the order the protocol's ask
 * rule reads. A post that names the ask in `in_reply_to` is after it wherever its file sorts, as the rule says.
 */
export function askSince(thread: LocalThread, askId: string, names: ReadonlySet<string>, shownId = askId): AskSince {
  const posts = [...thread.allPosts].sort(fileOrder);
  const at = posts.findIndex((post) => post.id === askId);
  const since: AskSince = { replies: [], yours: [], corrections: [], below: [], later: 0 };
  if (at < 0) return since;
  const ask = posts[at]!;
  const asker = entryWriter(ask);
  // Its branch: every post that replies, at any depth, to the ask (read from in_reply_to, which the index rows hold).
  const targets = new Set([askId, shownId]);
  const branch = new Set(targets);
  for (let grew = true; grew;) {
    grew = false;
    for (const post of posts) if (!branch.has(post.id) && post.inReplyTo.some((id) => branch.has(id))) { branch.add(post.id); grew = true; }
  }
  let reframe: ThreadPost | undefined;
  for (const [n, post] of posts.entries()) {
    if (n === at) continue;
    const reply = post.inReplyTo.some((id) => targets.has(id));
    if (n < at && !branch.has(post.id)) continue;
    since.later++;
    const writer = entryWriter(post);
    if (reply) since.replies.push(sincePost(post));
    else if (post.id === shownId) { /* the row itself */ }
    else if (post.kind === "correction" && post.supersedes === askId) { if (writer !== asker) since.corrections.push(sincePost(post)); }
    else if (writer !== undefined && names.has(writer)) since.yours.push(sincePost(post));
    else if (branch.has(post.id)) since.below.push(sincePost(post));
    if (post.kind === "reframe" && n > at) reframe = post;
  }
  // Moved: its parent now was set by a post, and a reframe came after the ask (the post that moves a Thread is a reframe).
  if (reframe && thread.parentSource === "post" && thread.attachment && thread.attachment !== "unknown") {
    since.moved = { post: reframe.id, parent: attachmentText(thread.attachment) };
  }
  return since;
}

/** Each ask's age and what happened since, from the facts its read already holds; a Thread it doesn't hold is read once. */
function withSince(asks: InboxAsk[], names: ReadonlySet<string>, warnings: string[], now: number, facts: ReadonlyMap<string, LocalThread>): InboxAsk[] {
  const threads = new Map<string, LocalThread | null>(facts);
  return asks.map((ask) => {
    if (!threads.has(ask.thread)) {
      try { threads.set(ask.thread, loadThread(ask.thread)); } catch (error) {
        threads.set(ask.thread, null);
        warnings.push(`Thread ${ask.slug} cannot be read for what happened since: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const thread = threads.get(ask.thread);
    const time = ask.post.date ? Date.parse(ask.post.date) : NaN;
    const id = ask.asks_since ?? ask.post.id;
    return { ...ask, ...(Number.isFinite(time) ? { age_days: Math.max(0, Math.floor((now - time) / DAY_MS)) } : {}),
      ...(thread ? { since: askSince(thread, id, names, ask.post.id) } : {}) };
  });
}

/** Asks grouped by Thread, the Threads in the order of their oldest ask. */
export function groupByThread(asks: readonly InboxAsk[]): InboxGroup[] {
  const groups = new Map<string, InboxGroup>();
  for (const ask of asks) {
    const group = groups.get(ask.thread) ?? { thread: ask.thread, slug: ask.slug, thread_name: ask.thread_name, asks: [] };
    group.asks.push(ask.post.id);
    groups.set(ask.thread, group);
  }
  return [...groups.values()];
}

/**
 * The posts a moved row counts, by the Thread's file order: the newest `count`. A merge can bring in a post whose file
 * sorts before an older one, so this is the best the position (a count and a fingerprint, never a list) can say.
 */
function onlyYours(thread: LocalThread, count: number, names: ReadonlySet<string>): boolean {
  if (count <= 0) return false;
  const newest = [...thread.allPosts].sort(fileOrder).slice(-count);
  return newest.length === count && newest.every((post) => { const writer = entryWriter(post); return writer !== undefined && names.has(writer); });
}

/**
 * "Replied to you": of the Thread's newest `count` posts (the ones its position counts as new, as `onlyYours` takes them),
 * those that name in `in_reply_to` a post the reader wrote, written by someone who is not the reader. Who wrote a post is
 * `entryWriter`'s: an agent's post on the person's sign-in is the agent's, so a reply to it is not a reply to the person.
 * Names are claims, compared exactly. A reply to a post nobody signed is no one's.
 */
export function repliesTo(thread: LocalThread, count: number, names: ReadonlySet<string>): InboxReply[] {
  if (count <= 0) return [];
  const byId = new Map(thread.allPosts.map((post) => [post.id, post]));
  const places = lazy(() => folderPlaces(thread.path));
  return [...thread.allPosts].sort(fileOrder).slice(-count).flatMap((post): InboxReply[] => {
    const writer = entryWriter(post);
    if (writer !== undefined && names.has(writer)) return [];
    const mine = post.inReplyTo.find((id) => { const parent = byId.get(id); const by = parent && entryWriter(parent); return by !== undefined && names.has(by); });
    if (mine === undefined) return [];
    const written = writtenBy(post.frontmatter);
    return [{ thread: thread.path, slug: thread.slug, thread_name: thread.name,
      post: { id: post.id, date: post.date ?? null, author: post.frontmatter.author ?? null, ...(written ? { written_by: written } : {}),
        ...(post.frontmatter.name ? { name: post.frontmatter.name } : {}), ...(post.frontmatter.summary ? { summary: post.frontmatter.summary } : {}),
        ...(post.kind !== "post" ? { kind: post.kind } : {}), ...(post.mark !== undefined ? { mark: post.mark } : {}), excerpt: plain(post.body) },
      writer: writer ?? null, replying_to: mine, reason: "replied" }];
  });
}

/**
 * The replies whose post the reader hasn't seen, by the Thread's own seen set (the one `threads open --ack` and `threads ack`
 * move). A seen set that can't be read hides nothing: the replies are listed, and a warning says why.
 */
function unseen(thread: LocalThread, replies: InboxReply[], reader: string, warnings: string[]): InboxReply[] {
  if (!replies.length) return replies;
  try {
    const seen = readCursor(thread, reader);
    return replies.filter((reply) => !seen.has(reply.post.id));
  } catch (error) {
    warnings.push(`Thread ${thread.slug}: what you have seen can't be read, so replies you saw may be listed: ${error instanceof Error ? error.message : String(error)}`);
    return replies;
  }
}

export function readInbox(root: string, threadsDir: string, names: readonly string[], reader: string, limit = 50, options: InboxOptions & { now?: number } = {}): InboxResult {
  const read = readAsks(threadsDir, root, [new Set(names)], true, options);
  const ended = options.endedSince === undefined ? undefined
    // By the instant, not the string: a date with an offset sorts with one in Z (SLC on #365).
    : read.ended[0]!.sort((a, b) => (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0) || a.post.id.localeCompare(b.post.id));
  const warnings = read.warnings;
  const asks = withSince(read.asks[0]!.sort(byDate), new Set(names), warnings, options.now ?? Date.now(), read.facts);
  const recent = recentForReader(root, threadsDir, reader, limit);
  const readerNames = new Set(names);
  let yours = 0;
  const replies: InboxReply[] = [];
  const threads = recent.threads.flatMap((row): InboxMoved[] => {
    const path = join(threadsDir, row.slug);
    try {
      let thread: LocalThread | undefined;
      let newest: ThreadPost | undefined;
      if (read.handle) {
        const handle = read.handle;
        const scan = read.scans?.get(row.slug) ?? scanThread(path, row.slug, read.start!, true);
        // Its name from its files, and its newest post's words from that post's file (IX1-A).
        let { record, thread: checked } = handle.checked(scan, read.start!);
        if ("error" in record.state) throw new Error(record.state.error);
        thread = checked;
        newest = thread?.posts.at(-1);
        if (thread && newest && !record.thread) {
          const fresh = handle.readPost(row.slug, newest.path);
          if (typeof fresh === "string" || !sameFacts(newest, fresh)) {
            record = handle.disagreed(scan, read.start!, { detail: "newest post", file: newest.path });
            if ("error" in record.state) throw new Error(record.state.error);
            thread = record.thread;
            newest = thread?.posts.at(-1);
          }
        }
        if (!thread) throw new Error("cannot be derived");
      } else {
        thread = loadThread(path);
        newest = thread.posts.at(-1);
      }
      // Replies to the reader's posts. A row from the index may only be asked for candidates: each is read again from the
      // files, whole, before it is shown, so a planted row can't make one (and the words shown are the file's).
      let found = repliesTo(thread, row.new_posts, readerNames);
      if (found.length && read.handle) found = repliesTo(loadThread(path), row.new_posts, readerNames);
      replies.push(...unseen(thread, found, reader, warnings));
      // A Thread where only the reader wrote since its position isn't news to them (d-pm's walk, item 4). The cursor still
      // covers it, so acknowledging what was shown moves past it too.
      // A row from the index is read again from the files before it hides a Thread: a planted row must not hide one (I1).
      if (!row.new_thread && !row.changed && onlyYours(thread, row.new_posts, readerNames)
        && (!read.handle || onlyYours(loadThread(path), row.new_posts, readerNames))) { yours++; return []; }
      return [{ ...row, path: thread.path, name: thread.name, ...(newest ? { newest: newestOf(newest) } : {}) }];
    } catch (error) {
      warnings.push(`Thread ${row.slug} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      return [{ ...row, path, name: row.slug }];
    }
  });
  read.handle?.close();
  replies.sort((a, b) => (a.post.date ?? "").localeCompare(b.post.date ?? "") || a.post.id.localeCompare(b.post.id));
  return { asks, by_thread: groupByThread(asks), ...(ended ? { ended } : {}), replies,
    moved: { baseline: recent.baseline, threads, moved: recent.moved - yours, ...(yours ? { yours } : {}), cursor: recent.cursor }, warnings, index: read.index };
}

function newestOf(post: ThreadPost): NonNullable<InboxMoved["newest"]> {
  return { id: post.id, date: post.date ?? null, author: post.frontmatter.author ?? null, ...writtenByRow(post.frontmatter), ...(post.frontmatter.name ? { name: post.frontmatter.name } : {}) };
}

/** What asks each of several readers in one read: each reader's list kept apart (AX, msg_409f891d). */
export interface InboxReadersResult { readers: Array<{ reader: string; as: string[]; asks: InboxAsk[] }>; warnings: string[]; index: IndexInfo }

/** Each reader is every name it goes by, its first the one it is listed by: an agent's name and the address its host passes. */
export function readInboxReaders(root: string, threadsDir: string, readers: ReadonlyArray<readonly string[]>, options: Pick<InboxOptions, "cutover"> = {}): InboxReadersResult {
  const read = readAsks(threadsDir, root, readers.map((names) => new Set(names)), false, options);
  return { readers: readers.map((names, n) => ({ reader: names[0]!, as: [...names], asks: read.asks[n]!.sort(byDate) })), warnings: read.warnings, index: read.index };
}
