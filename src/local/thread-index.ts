/**
 * The Thread index: one throwaway SQLite file per Space, derived from the post files, that makes a read faster and
 * never different (v24 4.7 and 4.8; Integrator's card msg_5d2e56b6; Security's terms msg_3614170b; AX's read
 * msg_409f891d; Scout's rules msg_e08f2228).
 *
 * - **What it holds:** for each Thread, what `loadThread` derives from its files (its name, summary, parent, warnings,
 *   unreadable posts), and for each post its facts without its body (id, author, `to`, `in_reply_to`, kind, date, name,
 *   summary, place in the timeline), beside every file's fingerprint (inode, size, mtime and ctime in nanoseconds).
 *   Never an inbox row, a reader, a position, a hosted post or a result per reader (the Inbox page's rule 3).
 * - **Where:** `~/.ideaspaces/index/<sha256 of the Space's real path>/v<schema>-<build>.sqlite`, folders 0700 and this
 *   user's, outside every repo. Another build never opens this file; it keeps its own.
 * - **How it stays true:** every read lstats the files in its scope and re-derives a Thread whose fingerprints moved,
 *   by equality, never "newer than". A file whose mtime or ctime is not before the start of the sweep that indexed it
 *   is not trusted (Git's racy rule), nor is a post whose frontmatter doesn't close. A Thread is stat'ed, read, then
 *   stat'ed again; if it moved meanwhile nothing is stored. A writer takes `BEGIN IMMEDIATE`, so a reader waits for the
 *   build already running, and rechecks inside it, so thirty readers on a stale Thread parse it once.
 * - **Opened as untrusted:** defensive mode, `trusted_schema` off, no extensions; `sqlite_master` must be exactly this
 *   build's schema; the Space's real path and root id are checked inside; a symlinked file or folder is refused. A file
 *   that fails any of that, or is corrupt, is rebuilt and logged in `events.jsonl` beside it, never on stdout or stderr;
 *   past `REBUILD_CAP` rebuilds an hour, reads come from the files.
 * - **Nothing decides from it.** Reach, wakes, listeners, the host's record, a witness or a share never read it; a
 *   test checks who imports this module.
 */
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeSync, type BigIntStats } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseFrontmatter, parseThreadPost, type ThreadPost } from "@ideaspaces/protocol";
import { loadThread, THREAD_NOTES_FOLDER, threadsFolder, type LocalThread } from "./threads.js";

export const INDEX_SCHEMA = 1;
/** How much of each post file is read for a `to:` line, as `threads inbox` always read it. */
export const HEAD_BYTES = 8192;
/** Rebuilds of one index in an hour before reads come from the files (Security I2). */
export const REBUILD_CAP = 10;
const BUSY_MS_DEFAULT = 5000;

/** How a read was answered, for `--json` only (AX: nothing new in the text). */
export interface IndexInfo {
  source: "index" | "files";
  /** Why the files answered: off, platform, no_sqlite, busy, rebuild_cap, refused, error. */
  reason?: string;
  /** Threads this run derived from their files. */
  parsed: number;
  /** Rows that disagreed with their files and were re-derived (Security I2). */
  disagreed: number;
  /** Why the index file was rebuilt in this run. */
  rebuilt?: string;
  /** What was refused, when `reason` is refused: said on stderr under `--json` only. */
  detail?: string;
}

interface Statement { run(...params: unknown[]): unknown; get(...params: unknown[]): any; all(...params: unknown[]): any[] }
interface Database { exec(sql: string): void; prepare(sql: string): Statement; close(): void; enableDefensive?(on: boolean): void }
interface SqliteModule { DatabaseSync: new (path: string, options?: Record<string, unknown>) => Database }

const DDL = [
  "CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL) STRICT",
  "CREATE TABLE threads (slug TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL) STRICT",
  "CREATE TABLE files (slug TEXT NOT NULL, name TEXT NOT NULL, stat TEXT NOT NULL, trusted INTEGER NOT NULL, PRIMARY KEY (slug, name)) STRICT",
  "CREATE TABLE posts (slug TEXT NOT NULL, file TEXT NOT NULL, seq INTEGER NOT NULL, ord INTEGER NOT NULL, id TEXT NOT NULL, author TEXT, post TEXT NOT NULL, PRIMARY KEY (slug, file)) STRICT",
  "CREATE TABLE post_to (slug TEXT NOT NULL, file TEXT NOT NULL, addressee TEXT NOT NULL) STRICT",
  "CREATE TABLE replies (slug TEXT NOT NULL, file TEXT NOT NULL, reply_to TEXT NOT NULL) STRICT",
  "CREATE INDEX posts_id ON posts (id)",
  "CREATE INDEX post_to_addressee ON post_to (addressee)",
  "CREATE INDEX replies_reply_to ON replies (reply_to)",
];

let sqliteModule: SqliteModule | null | undefined;
/** `node:sqlite` when this Node has it, with its experimental notice kept off stderr (AX); else null. */
function sqlite(): SqliteModule | null {
  if (sqliteModule !== undefined) return sqliteModule;
  const get = (process as unknown as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule;
  if (typeof get !== "function") return sqliteModule = null;
  const emit = process.emitWarning;
  process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
    const text = typeof warning === "string" ? warning : warning?.message;
    if (/SQLite/i.test(String(text))) return;
    return (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  } as typeof process.emitWarning;
  try {
    const found = get("node:sqlite") as SqliteModule | undefined;
    return sqliteModule = found && typeof found.DatabaseSync === "function" ? found : null;
  } catch {
    return sqliteModule = null;
  } finally {
    process.emitWarning = emit;
  }
}

let expected: string | undefined;
/** `sqlite_master` exactly as this build makes it: a planted table, view, trigger or index differs. */
function expectedMaster(module: SqliteModule): string {
  if (expected) return expected;
  const db = new module.DatabaseSync(":memory:");
  try {
    for (const statement of DDL) db.exec(statement);
    return expected = JSON.stringify(master(db));
  } finally { db.close(); }
}
function master(db: Database): unknown[] {
  return db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all().map((row) => ({ ...row }));
}

let buildKey: string | undefined;
/** This build's own file, by its stat: a new bundle (or a new source in a test) is a new index, never an old one reread. */
function build(): string {
  if (buildKey) return buildKey;
  let own = "unknown";
  try {
    const st = statSync(fileURLToPath(import.meta.url), { bigint: true });
    own = `${st.ino}:${st.size}:${st.mtimeNs}`;
  } catch { /* no file to stat: the schema alone keys it */ }
  return buildKey = createHash("sha256").update(`${INDEX_SCHEMA}\0${own}`).digest("hex").slice(0, 16);
}

const uid = () => (typeof process.getuid === "function" ? process.getuid() : undefined);
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A folder this user owns, never a symlink; made 0700 when absent, and the index's own folders kept 0700. */
function privateFolder(path: string, tighten: boolean): boolean {
  let st;
  try { st = lstatSync(path); } catch (error) {
    if (code(error) !== "ENOENT") return false;
    // Several CLIs start at once on a new index: another may make the folder first, and that one is checked as any.
    try { mkdirSync(path, { mode: 0o700 }); } catch (made) { if (code(made) !== "EEXIST") return false; }
    try { st = lstatSync(path); } catch { return false; }
  }
  if (st.isSymbolicLink() || !st.isDirectory()) return false;
  if (uid() !== undefined && st.uid !== uid()) return false;
  if (tighten && (st.mode & 0o077) !== 0) { try { chmodSync(path, 0o700); } catch { return false; } }
  return true;
}

/** Append one line to the index's own log, never through a symlink. Reads never print it (AX). */
function logEvent(dir: string, record: Record<string, unknown>): void {
  const path = join(dir, "events.jsonl");
  try {
    try { if (lstatSync(path).size > 256 * 1024) renameSync(path, `${path}.1`); } catch { /* none yet */ }
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try { writeSync(fd, `${JSON.stringify({ at: new Date().toISOString(), ...record })}\n`); } finally { closeSync(fd); }
  } catch { /* the log is best effort; the read goes on */ }
}

/** Whether one more rebuild fits in this hour (Security I2: a shell can't make a rebuild loop). */
function allowRebuild(dir: string): boolean {
  const path = join(dir, "rebuilds.json");
  const now = Date.now();
  let times: number[] = [];
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { const parsed = JSON.parse(readFileSync(fd, "utf8")); if (Array.isArray(parsed)) times = parsed.filter((t) => typeof t === "number"); } finally { closeSync(fd); }
  } catch { /* none yet, or unreadable: start again */ }
  times = times.filter((t) => now - t < 3_600_000);
  if (times.length >= REBUILD_CAP) return false;
  times.push(now);
  try {
    const tmp = `${path}.${process.pid}.tmp`;
    const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try { writeSync(fd, JSON.stringify(times)); } finally { closeSync(fd); }
    renameSync(tmp, path);
  } catch { /* best effort */ }
  return true;
}

/** "absent", "file", or why this path can't be opened: a symlink, not a regular file, someone else's. */
function fileState(path: string): "absent" | "file" | "symlink" | "other" {
  let st;
  try { st = lstatSync(path); } catch (error) { return code(error) === "ENOENT" ? "absent" : "other"; }
  if (st.isSymbolicLink()) return "symlink";
  if (!st.isFile() || (uid() !== undefined && st.uid !== uid())) return "other";
  return "file";
}

function rootNodeId(root: string): string {
  try {
    const fm = parseFrontmatter(readFileSync(join(root, "_agent", "agreement.md"), "utf8"));
    return typeof fm?.root_node_id === "string" ? fm.root_node_id : "";
  } catch { return ""; }
}

/** One post file, or another entry of a Thread folder, as the sweep saw it. */
interface ScanEntry { name: string; stat: string; trusted: boolean; head?: string | null }
export interface ThreadScan { slug: string; dir: string; entries: ScanEntry[]; error?: string }

function statText(kind: string, st: BigIntStats): string { return `${kind}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`; }

/**
 * Every entry `loadThread` reads or refuses, with its fingerprint: the post files, README.md, `_agent/agreement.md`,
 * and anything else in the folder (which `loadThread` refuses), but not `notes/`. With `heads`, each post file's first
 * bytes come with it, from the same open: the stat is the descriptor's, so the head and the stat agree.
 */
export function scanThread(dir: string, slug: string, startNs: bigint, heads: boolean): ThreadScan {
  const entries: ScanEntry[] = [];
  const trusted = (st: BigIntStats) => st.mtimeNs < startNs && st.ctimeNs < startNs;
  let listing;
  try { listing = readdirSync(dir, { withFileTypes: true }); } catch (error) { return { slug, dir, entries, error: message(error) }; }
  for (const entry of listing) {
    const path = join(dir, entry.name);
    if (entry.name === THREAD_NOTES_FOLDER && entry.isDirectory()) continue;
    if (entry.name === "_agent" && entry.isDirectory()) {
      entries.push({ name: "_agent", stat: "d", trusted: true });
      try {
        const st = lstatSync(join(path, "agreement.md"), { bigint: true });
        entries.push({ name: "_agent/agreement.md", stat: statText(st.isSymbolicLink() ? "l" : st.isFile() ? "f" : "o", st), trusted: st.isFile() && trusted(st) });
      } catch (error) {
        entries.push({ name: "_agent/agreement.md", stat: code(error) === "ENOENT" ? "absent" : "error", trusted: code(error) === "ENOENT" });
      }
      continue;
    }
    if (!entry.isFile()) {
      // `loadThread` refuses these; re-derive every time, so what it says about them is never stale.
      entries.push({ name: entry.name, stat: entry.isDirectory() ? "d" : entry.isSymbolicLink() ? "l" : "o", trusted: false });
      continue;
    }
    const post = entry.name.endsWith(".md") && entry.name !== "README.md";
    if (heads && post) {
      let fd: number | undefined;
      try {
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        const st = fstatSync(fd, { bigint: true });
        const buffer = Buffer.alloc(HEAD_BYTES);
        const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
        entries.push({ name: entry.name, stat: statText("f", st), trusted: trusted(st), head: buffer.toString("utf8", 0, read) });
      } catch {
        entries.push({ name: entry.name, stat: "error", trusted: false, head: null });
      } finally { if (fd !== undefined) closeSync(fd); }
      continue;
    }
    try {
      const st = lstatSync(path, { bigint: true });
      entries.push({ name: entry.name, stat: statText(st.isFile() ? "f" : "o", st), trusted: trusted(st) });
    } catch {
      entries.push({ name: entry.name, stat: "error", trusted: false });
    }
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { slug, dir, entries };
}

/** The folder's post files, in the protocol's code-unit order: every `.md` file but the README. */
function postFiles(scan: ThreadScan): string[] {
  return scan.entries.filter((entry) => entry.stat.startsWith("f:") && entry.name.endsWith(".md") && entry.name !== "README.md").map((entry) => entry.name);
}

/**
 * Whether a post may set what a read prints of its Thread (its name, summary, `closed`, parent or about), by its own
 * bytes, never by a row (IX1-A): a reframe or a closure, or a `parent`, `attached_to`, `about` or `closed` field.
 * Anything the line scan can't read plainly (no closing `---` in the bytes read, a flow mapping, a merge key) may.
 */
function setsState(head: string | null | undefined): boolean {
  if (head === null || head === undefined) return true;
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
  if (fm === undefined || /^\s*[{[]/.test(fm) || fm.includes("<<")) return true;
  return /^["']?(?:parent|attached_to|about|closed)["']?[ \t]*:/m.test(fm) || /^["']?kind["']?[ \t]*:[ \t]*["']?(?:reframe|closure)\b/m.test(fm);
}

const sameStats = (a: ThreadScan, b: ThreadScan) => a.entries.length === b.entries.length && a.entries.every((entry, n) => entry.name === b.entries[n]!.name && entry.stat === b.entries[n]!.stat);

/** What a Thread's row holds: `loadThread`'s result without bodies, or the error it threw. */
export type ThreadState = (Omit<LocalThread, "posts" | "allPosts" | "currentMap" | "readme"> & { indexNotes?: string[] }) | { error: string };
export interface IndexedPost { file: string; seq: number; ord: number; post: ThreadPost }
export interface ThreadRecord { slug: string; state: ThreadState; stored: boolean; thread?: LocalThread }

/**
 * A post's facts without its body, its Map or the rest of its frontmatter: only what this slice's reads show (the
 * list's dates, owner and parent title; the inbox's ask rule and rows). A read that needs more reads the file.
 */
// The one ask rule (protocol 0.35.0) reads `supersedes`, `closed` and the parsed `writtenBy` too: a row holds them.
const POST_FACTS = ["id", "path", "date", "fileDate", "dateWarning", "kind", "mark", "to", "inReplyTo", "supersedes", "closed", "writtenBy"] as const;
function factsOf(post: ThreadPost): ThreadPost {
  const fm = post.frontmatter as Record<string, unknown>;
  const frontmatter: Record<string, unknown> = {};
  for (const key of ["author", "name", "summary", "mark", "written_by"]) if (fm[key] !== undefined) frontmatter[key] = fm[key];
  const facts: Record<string, unknown> = { frontmatter, body: "" };
  for (const key of POST_FACTS) if ((post as unknown as Record<string, unknown>)[key] !== undefined) facts[key] = (post as unknown as Record<string, unknown>)[key];
  return facts as unknown as ThreadPost;
}
function stateOf(thread: LocalThread): ThreadState {
  const { posts: _posts, allPosts: _all, currentMap: _map, readme: _readme, ...state } = thread;
  return state;
}
/** Same facts, compared field by field, for Security's I1. */
export function sameFacts(row: ThreadPost, fresh: ThreadPost): boolean {
  const list = (value: unknown) => JSON.stringify(Array.isArray(value) ? value : []);
  const field = (post: ThreadPost, key: string) => (post.frontmatter as Record<string, unknown>)[key] ?? null;
  return row.id === fresh.id && row.kind === fresh.kind && list(row.to) === list(fresh.to) && list(row.inReplyTo) === list(fresh.inReplyTo) &&
    field(row, "author") === field(fresh, "author") && field(row, "name") === field(fresh, "name") && field(row, "summary") === field(fresh, "summary") &&
    // Who wrote a post decides whose ask it answers (who-is-writing): a row's written_by must be its file's.
    JSON.stringify(field(row, "written_by")) === JSON.stringify(field(fresh, "written_by")) &&
    // What the one ask rule reads besides (protocol 0.35.0): a planted mark, withdrawal, closing or writer must not end an ask.
    (row.mark ?? null) === (fresh.mark ?? null) && (row.supersedes ?? null) === (fresh.supersedes ?? null) &&
    (row.closed ?? null) === (fresh.closed ?? null) && JSON.stringify(row.writtenBy ?? null) === JSON.stringify(fresh.writtenBy ?? null) &&
    (row.date ?? null) === (fresh.date ?? null);
}

/** A post file whose frontmatter starts and never closes: being written now (Scout's trap 3). */
function halfWritten(path: string): boolean {
  try {
    const head = readFileSync(path, "utf8").slice(0, HEAD_BYTES * 8);
    return head.startsWith("---") && !/\r?\n---/.test(head.slice(3));
  } catch { return true; }
}

export class ThreadIndex {
  readonly info: IndexInfo;
  private constructor(readonly db: Database, readonly root: string, readonly threadsDir: string, readonly dir: string, info: IndexInfo) { this.info = info; }

  /**
   * The Space's index, opened as untrusted (Security I3), or why the files answer instead. Never throws for a broken
   * index: the read goes on from the files.
   */
  static open(root: string, threadsDir: string): ThreadIndex | IndexInfo {
    const files = (reason: string, detail?: string): IndexInfo => ({ source: "files", reason, parsed: 0, disagreed: 0, ...(detail ? { detail } : {}) });
    if (process.env.IDEASPACES_THREAD_INDEX === "off") return files("off");
    // Proven on macOS and Linux only: on Windows the files answer, as before the index (CLI 0.12.0).
    if (process.platform === "win32") return files("platform");
    const module = sqlite();
    if (!module) return files("no_sqlite");
    const home = join(homedir(), ".ideaspaces");
    const base = join(home, "index");
    const dir = join(base, createHash("sha256").update(root).digest("hex").slice(0, 32));
    for (const [folder, tighten] of [[home, false], [base, true], [dir, true]] as const) {
      if (!privateFolder(folder, tighten)) return files("refused", `${folder} is a symlink, not a folder, or not this user's`);
    }
    const path = join(dir, `v${INDEX_SCHEMA}-${build()}.sqlite`);
    const busy = Number(process.env.IDEASPACES_THREAD_INDEX_BUSY_MS) || BUSY_MS_DEFAULT;
    let rebuilt: string | undefined;
    const reset = (reason: string, aside = false): boolean => {
      if (!allowRebuild(dir)) { logEvent(dir, { event: "rebuild_cap", reason }); return false; }
      if (aside) { try { if (fileState(path) === "file") renameSync(path, `${path}.corrupt`); } catch { /* removed below */ } }
      for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true });
      logEvent(dir, { event: "rebuilt", reason, file: path });
      rebuilt = reason;
      return true;
    };
    let waits = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      // Security I3: never through a symlink, and only this user's regular files.
      let refused: string | undefined;
      for (const suffix of ["", "-wal", "-shm"]) {
        const state = fileState(`${path}${suffix}`);
        if (state === "symlink") { try { unlinkSync(`${path}${suffix}`); } catch { /* refused below */ } logEvent(dir, { event: "symlink_removed", file: `${path}${suffix}` }); refused = "symlink"; }
        else if (state === "other") return files("refused", `${path}${suffix} is not a regular file of this user's`);
      }
      if (refused) { if (!reset(refused)) return files("rebuild_cap"); continue; }
      let before: number | undefined;
      try { before = Number(lstatSync(path).ino); } catch { before = undefined; }
      let db: Database | undefined;
      try {
        db = new module.DatabaseSync(path, { allowExtension: false, enableForeignKeyConstraints: false });
        if (before === undefined) { try { chmodSync(path, 0o600); } catch { /* the folder is 0700 either way */ } }
        db.enableDefensive?.(true);
        db.exec("PRAGMA trusted_schema = OFF");
        db.exec(`PRAGMA busy_timeout = ${busy}`);
        const after = lstatSync(path);
        if (after.isSymbolicLink() || (before !== undefined && Number(after.ino) !== before)) { db.close(); db = undefined; if (!reset("swapped")) return files("rebuild_cap"); continue; }
        db.exec("PRAGMA journal_mode = WAL");
        db.exec("PRAGMA synchronous = NORMAL");
        let problem = ThreadIndex.check(db, module, root);
        if (problem === "empty") {
          db.exec("BEGIN IMMEDIATE");
          try {
            if (!master(db).length) {
              for (const statement of DDL) db.exec(statement);
              const meta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
              meta.run("schema", String(INDEX_SCHEMA)); meta.run("space", root); meta.run("root_node_id", rootNodeId(root)); meta.run("build", build());
              db.exec(`PRAGMA user_version = ${INDEX_SCHEMA}`);
            }
            db.exec("COMMIT");
          } catch (error) { try { db.exec("ROLLBACK"); } catch { /* none open */ } throw error; }
          problem = ThreadIndex.check(db, module, root);
        }
        if (problem) { db.close(); db = undefined; if (!reset(problem)) return files("rebuild_cap"); continue; }
        return new ThreadIndex(db, root, threadsDir, dir, { source: "index", parsed: 0, disagreed: 0, ...(rebuilt ? { rebuilt } : {}) });
      } catch (error) {
        try { db?.close(); } catch { /* closed */ }
        const errcode = (error as { errcode?: number }).errcode;
        const text = message(error);
        if (errcode === 5 || errcode === 6 || /locked|busy/i.test(text)) {
          // Opening a new index while another CLI makes it: SQLite answers a journal-mode change with busy at once, not
          // after the busy timeout. Wait a little and open again, so a reader waits for the build already running
          // (Scout's trap 4) instead of reading every file itself; after about the busy timeout, the files answer.
          if (waits * 50 < busy) { waits++; attempt--; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 + Math.floor(Math.random() * 50)); continue; }
          return files("busy");
        }
        if (errcode === 11 || errcode === 26 || /malformed|not a database|corrupt/i.test(text)) {
          logEvent(dir, { event: "corrupt", error: text });
          if (!reset("corrupt", true)) return files("rebuild_cap");
          continue;
        }
        logEvent(dir, { event: "error", error: text });
        return files("error");
      }
    }
    return files("error");
  }

  /** null when this file is this build's index of this Space; else why not. */
  private static check(db: Database, module: SqliteModule, root: string): string | null {
    const rows = master(db);
    if (!rows.length) return "empty";
    if (JSON.stringify(rows) !== expectedMaster(module)) return "schema";
    if (db.prepare("PRAGMA user_version").get()?.user_version !== INDEX_SCHEMA) return "version";
    const meta = new Map(db.prepare("SELECT key, value FROM meta").all().map((row) => [row.key as string, row.value as string]));
    if (meta.size !== 4 || meta.get("schema") !== String(INDEX_SCHEMA) || meta.get("build") !== build()) return "version";
    if (meta.get("space") !== root || meta.get("root_node_id") !== rootNodeId(root)) return "space";
    return null;
  }

  close(): void { try { this.db.close(); } catch { /* closed */ } }

  /** The sweep's start, as a wall-clock nanosecond floor: a file stamped at or after it isn't trusted yet. */
  static now(): bigint { return BigInt(Date.now()) * 1_000_000n; }

  private storedFiles(slug: string): Map<string, { stat: string; trusted: boolean }> {
    return new Map(this.db.prepare("SELECT name, stat, trusted FROM files WHERE slug = ?").all(slug).map((row) => [row.name as string, { stat: row.stat as string, trusted: row.trusted === 1 }]));
  }
  private fresh(scan: ThreadScan): boolean {
    const stored = this.storedFiles(scan.slug);
    if (stored.size !== scan.entries.length) return false;
    for (const entry of scan.entries) {
      const row = stored.get(entry.name);
      if (!row || row.stat !== entry.stat || !row.trusted) return false;
    }
    return this.db.prepare("SELECT 1 AS ok FROM threads WHERE slug = ?").get(scan.slug) !== undefined;
  }
  private readState(slug: string): ThreadState | undefined {
    const row = this.db.prepare("SELECT state FROM threads WHERE slug = ?").get(slug);
    return row ? JSON.parse(row.state as string) as ThreadState : undefined;
  }

  /** The Thread's facts, fresh: from its row when every fingerprint is equal, else derived from its files. */
  ensure(scan: ThreadScan, startNs: bigint, force = false): ThreadRecord {
    if (!force && this.fresh(scan)) {
      const state = this.readState(scan.slug);
      if (state && !("error" in state)) return { slug: scan.slug, state, stored: true };
      // An error's words are never served from a row (IX1-A): the files say it again, and nothing is written. A row
      // whose error isn't the one the files give, or whose Thread loads, is a disagreement (I2, IX1-D).
      if (state) {
        let error: string | undefined;
        try { loadThread(scan.dir); } catch (thrown) { error = message(thrown); }
        if (error !== undefined && error === state.error) { this.info.parsed++; return { slug: scan.slug, state: { error }, stored: false }; }
        return this.disagreed(scan, startNs, { detail: "error state" });
      }
    }
    return this.derive(scan, startNs, force);
  }

  /** Every slug in the Space that has rows and is no longer a folder: removed, one write. */
  prune(slugs: readonly string[]): void {
    const present = new Set(slugs);
    const gone = this.db.prepare("SELECT slug FROM threads").all().map((row) => row.slug as string).filter((slug) => !present.has(slug));
    if (!gone.length) return;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      for (const slug of gone) for (const table of ["threads", "files", "posts", "post_to", "replies"]) this.db.prepare(`DELETE FROM ${table} WHERE slug = ?`).run(slug);
      this.db.exec("COMMIT");
    } catch { try { this.db.exec("ROLLBACK"); } catch { /* none open */ } }
  }

  /**
   * Derive one Thread from its files and store it, under the write lock: a reader waits here for the writer already
   * deriving it, then finds it fresh and parses nothing (Scout's trap 4). Stat, read, stat again (trap 3): a Thread
   * that moved while it was read is answered as read and not stored.
   */
  private derive(scan: ThreadScan, startNs: bigint, force: boolean): ThreadRecord {
    let locked = false;
    try { this.db.exec("BEGIN IMMEDIATE"); locked = true; } catch { /* busy past the timeout: answer from the files, store nothing */ }
    try {
      if (locked && !force && this.fresh(scan)) {
        const state = this.readState(scan.slug);
        if (state && !("error" in state)) { this.db.exec("COMMIT"); locked = false; return { slug: scan.slug, state, stored: true }; }
      }
      this.info.parsed++;
      let thread: LocalThread | undefined;
      let state: ThreadState;
      try { thread = loadThread(scan.dir); state = stateOf(thread); } catch (error) { state = { error: message(error) }; }
      if (!locked) return { slug: scan.slug, state, stored: false, ...(thread ? { thread } : {}) };
      const again = scanThread(scan.dir, scan.slug, startNs, false);
      if (scan.error || again.error || !sameStats(scan, again)) {
        this.db.exec("ROLLBACK"); locked = false;
        return { slug: scan.slug, state, stored: false, ...(thread ? { thread } : {}) };
      }
      const unreadable = new Set(thread?.unreadablePosts.map((path) => path.split("/").pop()!) ?? []);
      if (thread && !("error" in state)) {
        const posts = new Set(thread.allPosts.map((post) => post.path));
        state.indexNotes = postFiles(again).filter((name) => !posts.has(name) && !unreadable.has(name));
      }
      for (const table of ["threads", "files", "posts", "post_to", "replies"]) this.db.prepare(`DELETE FROM ${table} WHERE slug = ?`).run(scan.slug);
      const file = this.db.prepare("INSERT INTO files (slug, name, stat, trusted) VALUES (?, ?, ?, ?)");
      for (const entry of again.entries) {
        const trusted = entry.trusted && !(unreadable.has(entry.name) && halfWritten(join(scan.dir, entry.name)));
        file.run(scan.slug, entry.name, entry.stat, trusted ? 1 : 0);
      }
      if (thread) {
        const ord = new Map(thread.posts.map((post, n) => [post.id, n]));
        const post = this.db.prepare("INSERT INTO posts (slug, file, seq, ord, id, author, post) VALUES (?, ?, ?, ?, ?, ?, ?)");
        const to = this.db.prepare("INSERT INTO post_to (slug, file, addressee) VALUES (?, ?, ?)");
        const reply = this.db.prepare("INSERT INTO replies (slug, file, reply_to) VALUES (?, ?, ?)");
        thread.allPosts.forEach((entry, seq) => {
          const facts = factsOf(entry);
          const author = typeof entry.frontmatter.author === "string" ? entry.frontmatter.author : null;
          post.run(scan.slug, entry.path, seq, ord.get(entry.id) ?? -1, entry.id, author, JSON.stringify(facts));
          for (const name of entry.to ?? []) to.run(scan.slug, entry.path, name);
          for (const id of entry.inReplyTo ?? []) reply.run(scan.slug, entry.path, id);
        });
      }
      this.db.prepare("INSERT INTO threads (slug, state) VALUES (?, ?)").run(scan.slug, JSON.stringify(state));
      this.db.exec("COMMIT"); locked = false;
      return { slug: scan.slug, state, stored: true, ...(thread ? { thread } : {}) };
    } catch (error) {
      if (locked) { try { this.db.exec("ROLLBACK"); } catch { /* none open */ } }
      throw error;
    }
  }

  /** The Thread's posts, by their place among all posts (`allPosts`). */
  posts(slug: string): IndexedPost[] {
    return this.db.prepare("SELECT file, seq, ord, post FROM posts WHERE slug = ? ORDER BY seq").all(slug)
      .map((row) => ({ file: row.file as string, seq: row.seq as number, ord: row.ord as number, post: JSON.parse(row.post as string) as ThreadPost }));
  }
  post(slug: string, file: string): IndexedPost | undefined {
    const row = this.db.prepare("SELECT file, seq, ord, post FROM posts WHERE slug = ? AND file = ?").get(slug, file);
    return row ? { file: row.file as string, seq: row.seq as number, ord: row.ord as number, post: JSON.parse(row.post as string) as ThreadPost } : undefined;
  }
  /** Files of this Thread whose `to` names one of these, by the rows. */
  addressed(slug: string, names: readonly string[]): string[] {
    if (!names.length) return [];
    return this.db.prepare(`SELECT DISTINCT file FROM post_to WHERE slug = ? AND addressee IN (${names.map(() => "?").join(", ")})`).all(slug, ...names).map((row) => row.file as string);
  }
  /** Files of this Thread whose `in_reply_to` names one of these ids, by the rows. */
  repliesTo(slug: string, ids: readonly string[]): string[] {
    if (!ids.length) return [];
    return this.db.prepare(`SELECT DISTINCT file FROM replies WHERE slug = ? AND reply_to IN (${ids.map(() => "?").join(", ")})`).all(slug, ...ids).map((row) => row.file as string);
  }

  /** A mismatch is a control failure, never a clean result (Security I2): counted, logged, and the Thread re-derived. */
  disagreed(scan: ThreadScan, startNs: bigint, detail: Record<string, unknown>): ThreadRecord {
    this.info.disagreed++;
    logEvent(this.dir, { event: "disagreed", message: "index disagreed with files", thread: scan.slug, ...detail });
    return this.derive(scan, startNs, true);
  }

  /**
   * A Thread as a read prints it, with nothing a row says put into its words (Security IX1-A). Its posts' places and
   * dates come from the rows. Its name, summary, `closed`, parent, about, warnings and unreadable posts come from the
   * files that set them: the opening post, every post whose own bytes may set Thread state, every post a stored
   * warning or the unreadable list names, and the targets of marks among them, all read now with `loadThread`. Every
   * post file must be exactly one of a row, an unreadable post or a Note, and each one read must agree with its row;
   * else the Thread is re-derived from all its files (I2).
   */
  checked(scan: ThreadScan, start: bigint): { record: ThreadRecord; thread?: LocalThread } {
    const record = this.ensure(scan, start);
    if ("error" in record.state) return { record };
    if (record.thread) return { record, thread: record.thread };
    const thread = this.fromFiles(scan, record);
    if (typeof thread === "string") {
      const again = this.disagreed(scan, start, { detail: thread });
      return { record: again, ...(again.thread ? { thread: again.thread } : {}) };
    }
    return { record, thread };
  }

  private fromFiles(scan: ThreadScan, record: ThreadRecord): LocalThread | string {
    const state = record.state as Exclude<ThreadState, { error: string }>;
    const rows = this.posts(scan.slug);
    const byFile = new Map(rows.map((row) => [row.file, row]));
    const files = postFiles(scan);
    const base = (path: string) => path.split("/").pop()!;
    const unreadable = new Set(state.unreadablePosts.map(base));
    const notes = new Set(state.indexNotes ?? []);
    if (byFile.size !== rows.length || byFile.size + unreadable.size + notes.size !== files.length) return "post files and rows differ";
    for (const file of files) if ([byFile.has(file), unreadable.has(file), notes.has(file)].filter(Boolean).length !== 1) return "post files and rows differ";
    const heads = new Map(scan.entries.map((entry) => [entry.name, entry.head]));
    const only = new Set<string>();
    for (const file of files) { only.add(file); if (!notes.has(file)) break; } // the opening: the first file that isn't a Note
    for (const file of files) {
      let head = heads.get(file);
      if (head === undefined) {
        try {
          const fd = openSync(join(scan.dir, file), constants.O_RDONLY | constants.O_NOFOLLOW);
          try { const buffer = Buffer.alloc(HEAD_BYTES); head = buffer.toString("utf8", 0, readSync(fd, buffer, 0, HEAD_BYTES, 0)); } finally { closeSync(fd); }
        } catch { head = null; }
      }
      if (setsState(head)) only.add(file);
    }
    for (const file of [...unreadable, ...notes]) only.add(file);
    for (const warning of state.warnings) {
      const named = /^_threads\/[^/]+\/([^/:]+\.md): /.exec(warning)?.[1];
      if (named && byFile.has(named)) only.add(named);
    }
    let sub: LocalThread | undefined;
    for (let pass = 0; pass < 3; pass++) {
      try { sub = loadThread(scan.dir, { only }); } catch { return "a file read again doesn't load"; }
      const ids = new Set(sub.allPosts.map((post) => post.id));
      let more = false;
      for (const post of sub.allPosts) {
        if (post.kind !== "mark" || post.inReplyTo.length !== 1 || ids.has(post.inReplyTo[0]!)) continue;
        const target = rows.find((row) => row.post.id === post.inReplyTo[0]);
        if (target && !only.has(target.file)) { only.add(target.file); more = true; }
      }
      if (!more) break;
    }
    const read = new Map(sub!.allPosts.map((post) => [post.path, post]));
    const readUnreadable = new Set(sub!.unreadablePosts.map(base));
    for (const file of only) {
      if (unreadable.has(file) !== readUnreadable.has(file)) return "unreadable posts differ";
      if (byFile.has(file) !== read.has(file)) return "a row for a post that isn't one";
      const post = read.get(file);
      if (post && !sameFacts(byFile.get(file)!.post, post)) return "facts";
    }
    const pick = (row: IndexedPost) => (read.has(row.file) ? factsOf(read.get(row.file)!) : row.post);
    let readme: string;
    try { readme = readFileSync(join(this.threadsDir, scan.slug, "README.md"), "utf8"); } catch { return "README unreadable"; }
    const { indexNotes: _notes, writeRefusal: _refusal, ...kept } = state;
    const display = { ...sub! } as Partial<LocalThread>;
    for (const key of ["posts", "allPosts", "currentMap", "readme"] as const) delete display[key];
    // The row's own words must be the files' (I2): a planted name, summary, state or warning is a disagreement.
    const shown = (thread: Partial<LocalThread>) => JSON.stringify(["thread_id", "name", "summary", "nameSource", "summarySource", "closed", "writeRefusal",
      "attachment", "parentSource", "origin", "about", "warnings", "unreadablePosts"].map((key) => (thread as Record<string, unknown>)[key] ?? null));
    if (shown(state) !== shown(display)) return "display state";
    return {
      ...kept, ...display,
      posts: rows.filter((row) => row.ord >= 0).sort((a, b) => a.ord - b.ord).map(pick),
      allPosts: rows.map(pick),
      currentMap: undefined as unknown as LocalThread["currentMap"], readme,
    } as LocalThread;
  }

  /** The post files of this Space whose row has this id: (slug, file) pairs. */
  filesWithId(id: string): Array<[string, string]> {
    return this.db.prepare("SELECT slug, file FROM posts WHERE id = ?").all(id).map((row) => [row.slug as string, row.file as string]);
  }

  /** A post's facts as its file holds them now, or why not: the row must agree (I2). */
  readPost(slug: string, file: string): ThreadPost | "missing" | "invalid" {
    let content: string;
    try { content = readFileSync(join(this.threadsDir, slug, file), "utf8"); } catch { return "missing"; }
    const parsed = parseThreadPost(content, `_threads/${slug}/${file}`);
    return parsed.status === "valid" ? parsed.post : "invalid";
  }

  /** A Thread as `loadThread` gives it, without bodies, from its row; the README is read from its file now. */
  liteThread(record: ThreadRecord): LocalThread | undefined {
    if ("error" in record.state) return undefined;
    if (record.thread) return record.thread;
    const rows = this.posts(record.slug);
    let readme: string;
    try { readme = readFileSync(join(this.threadsDir, record.slug, "README.md"), "utf8"); } catch { return undefined; }
    const allPosts = rows.map((row) => row.post);
    const posts = rows.filter((row) => row.ord >= 0).sort((a, b) => a.ord - b.ord).map((row) => row.post);
    return { ...record.state, posts, allPosts, currentMap: undefined as unknown as LocalThread["currentMap"], readme } as LocalThread;
  }
}

/**
 * A Space's Threads as `listLocal` gives them, for reads that show no body: from the index when it can answer, else
 * from the files, with how it was answered. `onError` hears each Thread that can't be read, in folder order, as
 * `listLocal` says it.
 */
export function listIndexed(base: string, root: string, onError?: (message: string) => void): { threads: LocalThread[]; index: IndexInfo } {
  threadsFolder(base);
  const opened = ThreadIndex.open(root, base);
  const fromFiles = (info: IndexInfo) => {
    const rows: LocalThread[] = [];
    for (const entry of readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      try { rows.push(loadThread(join(base, entry.name))); info.parsed++; }
      catch (error) {
        if (!onError) throw error;
        onError(`Thread ${entry.name} cannot be read: ${message(error)}`);
      }
    }
    return { threads: rows.sort((a, b) => a.slug.localeCompare(b.slug)), index: info };
  };
  if (!(opened instanceof ThreadIndex)) return fromFiles(opened);
  const index = opened;
  try {
    const start = ThreadIndex.now();
    const slugs = readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    index.prune(slugs);
    const rows: LocalThread[] = [];
    const scans = new Map<string, ThreadScan>();
    for (const slug of slugs) {
      const scan = scanThread(join(base, slug), slug, start, true);
      scans.set(slug, scan);
      const { record, thread } = index.checked(scan, start);
      if ("error" in record.state) {
        if (!onError) throw new Error(record.state.error);
        onError(`Thread ${slug} cannot be read: ${record.state.error}`);
        continue;
      }
      if (thread) rows.push(thread);
    }
    // A parent's title is its post's own words: each post a Thread names as its parent is read from its file (IX1-A).
    const bySlug = new Map(rows.map((thread, n) => [thread.slug, n]));
    const named = new Map<string, Set<string>>();
    for (const thread of rows) {
      const attachment = thread.attachment;
      if (!attachment || attachment === "unknown" || !["post", "id", "path"].includes(attachment.kind)) continue;
      const target = attachment.value;
      const path = /^_threads\/([^/.][^/]*)\/([^/]+\.md)$/.exec(target);
      for (const [slug, file] of path ? [[path[1]!, path[2]!]] : index.filesWithId(target)) {
        if (!named.has(slug!)) named.set(slug!, new Set());
        named.get(slug!)!.add(file!);
      }
    }
    for (const [slug, files] of named) {
      const at = bySlug.get(slug);
      if (at === undefined) continue;
      const thread = rows[at]!;
      let disagree: string | undefined;
      const fresh = new Map<string, ThreadPost>();
      for (const file of files) {
        const row = thread.allPosts.find((post) => post.path === file);
        if (!row) continue;
        const post = index.readPost(slug, file);
        if (typeof post === "string") { disagree = `parent post ${post}`; break; }
        if (!sameFacts(row, post)) { disagree = "parent post facts"; break; }
        fresh.set(file, factsOf({ ...post, path: file }));
      }
      if (disagree) {
        const again = index.disagreed(scans.get(slug)!, start, { detail: disagree });
        if (again.thread) rows[at] = again.thread;
        continue;
      }
      const swap = (post: ThreadPost) => fresh.get(post.path) ?? post;
      rows[at] = { ...thread, posts: thread.posts.map(swap), allPosts: thread.allPosts.map(swap) };
    }
    return { threads: rows.sort((a, b) => a.slug.localeCompare(b.slug)), index: index.info };
  } finally { index.close(); }
}
