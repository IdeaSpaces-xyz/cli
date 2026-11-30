/**
 * `threads inbox`: one read of what waits for a reader in this Space's Threads.
 *
 * - **Asks:** posts whose `to` (protocol #96) names one of the reader's names, open by the protocol's one ask rule
 *   (`asksTo`, protocol 0.35.0; Inbox and listening, rule 2): an ask is open until the one asked next writes in that
 *   Thread, the asker withdraws it, or the Thread closes. A person's agent ticks one of their asks off with a `done` mark
 *   on it, signed for them; nothing else an agent writes on its person's sign-in ends their asks. In a Thread the host
 *   names in `onlyReaderEnds`, only the reader ends asks, and a tick ends nothing. Reading an ask, opening its Thread or
 *   `threads ack` doesn't end it (the human, 2026-11-21, v23 msg_ef8b252e).
 * - **Moved:** the Threads that moved since this reader's held position, as `threads recent --reader`
 *   reads them (a reader's first look stores a baseline), each with its newest post.
 *
 * Who wrote a post is the agent its `written_by` names, when it names one, else its author: a post an
 * agent wrote beside its person is the agent's, never the person's, and a post nobody signed is nobody's.
 *
 * Names are claims, compared exactly and never resolved, as the protocol says. Nothing is written here
 * except the baseline `threads recent` stores on a reader's first look; no post is marked read.
 */
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { type Ask, type ThreadPost } from "@ideaspaces/protocol";
import { askStates, type AskOptions } from "./ask-rule.js";
export { askStates, type AskOptions } from "./ask-rule.js";
import { loadThread, type LocalThread } from "./threads.js";
import { recentForReader, type MovedThread } from "./thread-recent.js";
import type { WrittenBy } from "./writer-identity.js";
import { writtenBy } from "./who-is-writing.js";
import { HEAD_BYTES, sameFacts, scanThread, ThreadIndex, type IndexInfo, type ThreadRecord, type ThreadScan } from "./thread-index.js";
/** How much of an ask's body a row shows. */
export const EXCERPT_CHARS = 280;

export interface InboxAsk {
  thread: string; slug: string; thread_name: string;
  /** `written_by` is the parsed claim of the agent that wrote it, beside the person in `author`. */
  post: { id: string; date: string | null; author: string | null; written_by?: WrittenBy; name?: string; summary?: string; excerpt: string };
  to: string[];
  /** The reader's names this post names, in the post's order. */
  matched: string[];
}

export interface InboxMoved extends MovedThread {
  path: string; name: string;
  newest?: { id: string; date: string | null; author: string | null; name?: string };
}

export interface InboxResult {
  asks: InboxAsk[];
  moved: { baseline: boolean; threads: InboxMoved[]; moved: number; cursor: string };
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

/** The open ones of these asks, as the inbox lists them. */
function toRows(thread: LocalThread, asks: readonly Ask[], byId: ReadonlyMap<string, ThreadPost>): InboxAsk[] {
  return asks.flatMap((ask) => {
    const post = byId.get(ask.id);
    if (ask.state !== "open" || !post) return [];
    return [{ thread: thread.path, slug: thread.slug, thread_name: thread.name,
      post: { id: post.id, date: post.date ?? null, author: post.frontmatter.author ?? null,
        ...(writtenBy(post.frontmatter) ? { written_by: writtenBy(post.frontmatter)! } : {}),
        ...(post.frontmatter.name ? { name: post.frontmatter.name } : {}), ...(post.frontmatter.summary ? { summary: post.frontmatter.summary } : {}),
        excerpt: plain(post.body) },
      to: post.to!, matched: ask.matched }];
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

interface AsksRead { asks: InboxAsk[][]; warnings: string[]; index: IndexInfo; scans?: Map<string, ThreadScan>; start?: bigint; handle?: ThreadIndex }

/** What the host passes for a read: the Threads, by folder name, where only the reader ends asks (`onlyReaderEnds`). */
export interface InboxOptions { onlyReaderEnds?: ReadonlySet<string> }
const askOptions = (options: InboxOptions, slug: string): AskOptions => options.onlyReaderEnds?.has(slug) ? { onlyReaderEnds: true } : {};

/** The asks of each reader (a set of names each), from the files: each Thread that may ask is loaded once for all. */
function asksFromFiles(threadsDir: string, slugs: readonly string[], readers: ReadonlyArray<ReadonlySet<string>>, index: IndexInfo, options: InboxOptions): AsksRead {
  const warnings: string[] = [];
  const asks: InboxAsk[][] = readers.map(() => []);
  for (const slug of slugs) {
    const dir = join(threadsDir, slug);
    try {
      if (!mayAsk(dir)) continue;
      const thread = loadThread(dir);
      index.parsed++;
      // A post that can't be read may be an ask, or its answer: say so, so the inbox is never complete by mistake.
      if (thread.unreadablePosts.length) warnings.push(unreadableWarning(slug, thread.unreadablePosts.length));
      readers.forEach((names, n) => asks[n]!.push(...threadAsks(thread, names, askOptions(options, slug))));
    } catch (error) {
      warnings.push(`Thread ${slug} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { asks, warnings, index };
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
function asksFromIndex(index: ThreadIndex, scan: ThreadScan, start: bigint, readers: ReadonlyArray<ReadonlySet<string>>, union: readonly string[], options: AskOptions): { asks: InboxAsk[][]; unreadable: number } | { warning: string } | { thread: LocalThread } {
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
  if (!asking.size) return { asks: readers.map(() => []), unreadable: state.unreadablePosts.length };
  // The rows' facts, with each ask's own post read whole from its file (its words are shown).
  const lite = { ...state, allPosts: state.allPosts.map((post) => asking.get(post.path) ?? post) } as LocalThread;
  const states = readers.map((names) => askStates(lite, names, options));
  // Each post the rule says ended an ask must be its file's: a planted row must not end one.
  const byId = new Map(lite.allPosts.map((post) => [post.id, post]));
  const ending = new Set<string>();
  for (const ask of states.flat()) {
    if (ask.state === "open") continue;
    for (const id of [ask.answer, ask.closed]) if (id && byId.has(id)) ending.add(byId.get(id)!.path);
    if (ask.state === "withdrawn") for (const post of lite.allPosts) if (post.kind === "correction" && post.supersedes === ask.id) ending.add(post.path);
  }
  // And every row that claims a reader as its writer, by `written_by`'s name or address (AR-A): such a claim decides whose
  // writing a post is, so its row must be its file's, whether or not the rule took it as an ending.
  for (const post of lite.allPosts) {
    const raw = (post.frontmatter as Record<string, unknown>).written_by as { agent?: unknown; name?: unknown } | undefined;
    const claims = [post.writtenBy?.agent, post.writtenBy?.name, raw && typeof raw === "object" ? raw.agent : undefined, raw && typeof raw === "object" ? raw.name : undefined];
    if (claims.some((name) => typeof name === "string" && wanted.has(name.trim()))) ending.add(post.path);
  }
  for (const file of [...ending].sort()) {
    if (asking.has(file)) continue;
    const row = index.post(scan.slug, file);
    const post = index.readPost(scan.slug, file);
    if (post === "missing") return disagree("ending without a file", file);
    if (post === "invalid") return disagree("ending that doesn't parse", file);
    if (!row || !sameFacts(row.post, post)) return disagree("ending facts", file);
  }
  const shown = new Map(lite.allPosts.map((post) => [post.id, post]));
  return { asks: states.map((list) => toRows(lite, list, shown)), unreadable: state.unreadablePosts.length };
}

function readAsks(threadsDir: string, root: string, readers: ReadonlyArray<ReadonlySet<string>>, keep = false, options: InboxOptions = {}): AsksRead {
  const slugs = existsSync(threadsDir) ? readdirSync(threadsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name) : [];
  const opened = ThreadIndex.open(root, threadsDir);
  if (!(opened instanceof ThreadIndex)) return asksFromFiles(threadsDir, slugs, readers, opened, options);
  const index = opened;
  const union = [...new Set(readers.flatMap((names) => [...names]))];
  const warnings: string[] = [];
  const asks: InboxAsk[][] = readers.map(() => []);
  const scans = new Map<string, ThreadScan>();
  const start = ThreadIndex.now();
  try {
    for (const slug of slugs) {
      const scan = scanThread(join(threadsDir, slug), slug, start, true);
      scans.set(slug, scan);
      if (scan.error) { warnings.push(`Thread ${slug} cannot be read: ${scan.error}`); continue; }
      if (!scan.entries.some((entry) => entry.head !== undefined && headMayAsk(entry.head))) continue;
      const found = asksFromIndex(index, scan, start, readers, union, askOptions(options, slug));
      if ("warning" in found) { warnings.push(found.warning); continue; }
      const unreadable = "thread" in found ? found.thread.unreadablePosts.length : found.unreadable;
      if (unreadable) warnings.push(unreadableWarning(slug, unreadable));
      readers.forEach((names, n) => asks[n]!.push(...("thread" in found ? threadAsks(found.thread, names, askOptions(options, slug)) : found.asks[n]!)));
    }
  } catch (error) {
    index.close();
    throw error;
  }
  if (!keep) index.close();
  return { asks, warnings, index: index.info, scans, start, ...(keep ? { handle: index } : {}) };
}

const byDate = (a: InboxAsk, b: InboxAsk) => (a.post.date ?? "").localeCompare(b.post.date ?? "") || a.post.id.localeCompare(b.post.id);

export function readInbox(root: string, threadsDir: string, names: readonly string[], reader: string, limit = 50, options: InboxOptions = {}): InboxResult {
  const read = readAsks(threadsDir, root, [new Set(names)], true, options);
  const asks = read.asks[0]!.sort(byDate);
  const warnings = read.warnings;
  const recent = recentForReader(root, threadsDir, reader, limit);
  const threads = recent.threads.map((row): InboxMoved => {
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
      return { ...row, path: thread.path, name: thread.name, ...(newest ? { newest: newestOf(newest) } : {}) };
    } catch (error) {
      warnings.push(`Thread ${row.slug} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      return { ...row, path, name: row.slug };
    }
  });
  read.handle?.close();
  return { asks, moved: { baseline: recent.baseline, threads, moved: recent.moved, cursor: recent.cursor }, warnings, index: read.index };
}

function newestOf(post: ThreadPost): NonNullable<InboxMoved["newest"]> {
  return { id: post.id, date: post.date ?? null, author: post.frontmatter.author ?? null, ...(post.frontmatter.name ? { name: post.frontmatter.name } : {}) };
}

/** What asks each of several readers in one read: each reader's list kept apart (AX, msg_409f891d). */
export interface InboxReadersResult { readers: Array<{ reader: string; as: string[]; asks: InboxAsk[] }>; warnings: string[]; index: IndexInfo }

/** Each reader is every name it goes by, its first the one it is listed by: an agent's name and the address its host passes. */
export function readInboxReaders(root: string, threadsDir: string, readers: ReadonlyArray<readonly string[]>): InboxReadersResult {
  const read = readAsks(threadsDir, root, readers.map((names) => new Set(names)));
  return { readers: readers.map((names, n) => ({ reader: names[0]!, as: [...names], asks: read.asks[n]!.sort(byDate) })), warnings: read.warnings, index: read.index };
}
