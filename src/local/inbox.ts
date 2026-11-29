/**
 * `threads inbox`: one read of what waits for a reader in this Space's Threads.
 *
 * - **Asks:** posts whose `to` (protocol #96) names one of the reader's names, not written by one of them,
 *   with no later post of theirs that replies to it. An ask stays until it is answered: reading it, opening its
 *   Thread or `threads ack` doesn't clear it (the human, 2026-11-21, v23 msg_ef8b252e).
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
import { parseThreadPost, type ThreadPost } from "@ideaspaces/protocol";
import { loadThread, type LocalThread } from "./threads.js";
import { recentForReader, type MovedThread } from "./thread-recent.js";
import { nameTheySet, spaceOf } from "./who-can-be-asked.js";
import type { WrittenBy } from "./writer-identity.js";
import { writerNames, writtenBy } from "./who-is-writing.js";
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

/** The asks one Thread holds for these names, oldest first: each until one of them replies to it. */
export function threadAsks(thread: LocalThread, names: ReadonlySet<string>, person = nameTheySet(spaceOf(thread.path))): InboxAsk[] {
  const mine = (post: { frontmatter: Record<string, unknown> }) => writerNames(post.frontmatter, person).some((name) => names.has(name));
  const answered = new Set(thread.posts.filter(mine).flatMap((post) => post.inReplyTo));
  return thread.posts.flatMap((post) => {
    const matched = (post.to ?? []).filter((name) => names.has(name));
    if (!matched.length || mine(post) || answered.has(post.id)) return [];
    return [{ thread: thread.path, slug: thread.slug, thread_name: thread.name,
      post: { id: post.id, date: post.date ?? null, author: post.frontmatter.author ?? null,
        ...(writtenBy(post.frontmatter) ? { written_by: writtenBy(post.frontmatter)! } : {}),
        ...(post.frontmatter.name ? { name: post.frontmatter.name } : {}), ...(post.frontmatter.summary ? { summary: post.frontmatter.summary } : {}),
        excerpt: plain(post.body) },
      to: post.to!, matched }];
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

/** The asks of each reader (a set of names each), from the files: each Thread that may ask is loaded once for all. */
function asksFromFiles(threadsDir: string, slugs: readonly string[], readers: ReadonlyArray<ReadonlySet<string>>, index: IndexInfo, person: string | undefined): AsksRead {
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
      readers.forEach((names, n) => asks[n]!.push(...threadAsks(thread, names, person)));
    } catch (error) {
      warnings.push(`Thread ${slug} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { asks, warnings, index };
}

/**
 * One Thread's asks for each reader, from the index, with every fact that could hide an ask checked against its file
 * first (Security I1): each post whose `to` may name a reader, by its bytes or by its row, is parsed from its file and
 * must agree with its row; each reply that would answer one is parsed from its file too. A row with no file, or one
 * that disagrees, is a control failure (I2): the Thread is re-derived from its files and the answer is theirs.
 */
function asksFromIndex(index: ThreadIndex, scan: ThreadScan, start: bigint, readers: ReadonlyArray<ReadonlySet<string>>, union: readonly string[], person: string | undefined): { asks: InboxAsk[][]; unreadable: number } | { warning: string } | { thread: LocalThread } {
  // What the read prints of the Thread (its name, its unreadable posts) comes from its files, never a row (IX1-A).
  const checked = index.checked(scan, start);
  const answer = (rec: ThreadRecord) => "error" in rec.state ? { warning: `Thread ${scan.slug} cannot be read: ${rec.state.error}` } : { thread: rec.thread! };
  if ("error" in checked.record.state) return answer(checked.record);
  if (checked.record.thread || !checked.thread) return answer(checked.record.thread ? checked.record : index.ensure(scan, start, true));
  const state = checked.thread;
  const disagree = (detail: string, file: string) => answer(index.disagreed(scan, start, { detail, file }));
  const full = () => answer(index.ensure(scan, start, true));
  const fresh = (file: string): ThreadPost | "missing" | "invalid" => {
    let content: string;
    try { content = readFileSync(join(scan.dir, file), "utf8"); } catch { return "missing"; }
    const parsed = parseThreadPost(content, `_threads/${scan.slug}/${file}`);
    return parsed.status === "valid" ? parsed.post : "invalid";
  };
  const wanted = new Set(union);
  const candidates = new Set(index.addressed(scan.slug, union));
  for (const entry of scan.entries) if (entry.head !== undefined && headMayName(entry.head, union)) candidates.add(entry.name);
  const kept = new Map<string, { ord: number; post: ThreadPost }>();
  for (const file of [...candidates].sort()) {
    const row = index.post(scan.slug, file);
    const post = fresh(file);
    if (post === "missing") { if (row) return disagree("row without a file", file); continue; }
    if (post === "invalid") { if (row) return disagree("row for a file that doesn't parse", file); continue; }
    const asks = (post.to ?? []).some((name) => wanted.has(name));
    if (!row) { if (asks) return disagree("ask without a row", file); continue; }
    if (!sameFacts(row.post, post)) return disagree("facts", file);
    if (post.kind === "mark") return full(); // a mark's place in the timeline needs its Thread: read it from the files
    if (row.ord < 0) return disagree("ask out of the timeline", file);
    kept.set(file, { ord: row.ord, post: { ...row.post, body: post.body } });
  }
  const askIds = [...kept.values()].filter(({ post }) => (post.to ?? []).some((name) => wanted.has(name))).map(({ post }) => post.id);
  for (const file of index.repliesTo(scan.slug, askIds)) {
    if (kept.has(file)) continue;
    const row = index.post(scan.slug, file);
    if (!row) return disagree("reply row without a post", file);
    // Who wrote it is its writer, as threadAsks reads it (who-is-writing): the agent its written_by names, else its author.
    if (row.ord < 0 || !writerNames(row.post.frontmatter as Record<string, unknown>, person).some((name) => wanted.has(name))) continue; // it answers no reader here
    const post = fresh(file);
    if (post === "missing") return disagree("reply without a file", file);
    if (post === "invalid") return disagree("reply that doesn't parse", file);
    if (!sameFacts(row.post, post)) return disagree("reply facts", file);
    if (post.kind === "mark") return full();
    kept.set(file, { ord: row.ord, post: row.post });
  }
  const lite = { ...state, posts: [...kept.values()].sort((a, b) => a.ord - b.ord).map(({ post }) => post) } as unknown as LocalThread;
  return { asks: readers.map((names) => threadAsks(lite, names, person)), unreadable: state.unreadablePosts.length };
}

function readAsks(threadsDir: string, root: string, readers: ReadonlyArray<ReadonlySet<string>>, keep = false): AsksRead {
  const slugs = existsSync(threadsDir) ? readdirSync(threadsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name) : [];
  const opened = ThreadIndex.open(root, threadsDir);
  // The name the Space's person set, once a read: who wrote a post is worked out with it (who-is-writing), and each
  // ask of each reader of each Thread would ask Git for it again.
  const person = slugs.length ? nameTheySet(spaceOf(join(threadsDir, slugs[0]!))) : undefined;
  if (!(opened instanceof ThreadIndex)) return asksFromFiles(threadsDir, slugs, readers, opened, person);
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
      const found = asksFromIndex(index, scan, start, readers, union, person);
      if ("warning" in found) { warnings.push(found.warning); continue; }
      const unreadable = "thread" in found ? found.thread.unreadablePosts.length : found.unreadable;
      if (unreadable) warnings.push(unreadableWarning(slug, unreadable));
      readers.forEach((names, n) => asks[n]!.push(...("thread" in found ? threadAsks(found.thread, names, person) : found.asks[n]!)));
    }
  } catch (error) {
    index.close();
    throw error;
  }
  if (!keep) index.close();
  return { asks, warnings, index: index.info, scans, start, ...(keep ? { handle: index } : {}) };
}

const byDate = (a: InboxAsk, b: InboxAsk) => (a.post.date ?? "").localeCompare(b.post.date ?? "") || a.post.id.localeCompare(b.post.id);

export function readInbox(root: string, threadsDir: string, names: readonly string[], reader: string, limit = 50): InboxResult {
  const read = readAsks(threadsDir, root, [new Set(names)], true);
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

/** What asks each of several readers, one name each, in one read: each reader's list kept apart (AX, msg_409f891d). */
export interface InboxReadersResult { readers: Array<{ reader: string; as: string[]; asks: InboxAsk[] }>; warnings: string[]; index: IndexInfo }

export function readInboxReaders(root: string, threadsDir: string, readers: readonly string[]): InboxReadersResult {
  const read = readAsks(threadsDir, root, readers.map((name) => new Set([name])));
  return { readers: readers.map((reader, n) => ({ reader, as: [reader], asks: read.asks[n]!.sort(byDate) })), warnings: read.warnings, index: read.index };
}
