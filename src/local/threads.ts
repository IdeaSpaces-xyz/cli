import { randomUUID, createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { HOSTED_THREAD_ID, THREAD_ADDRESSEES_MAX, THREAD_ADDRESSEE_MAX_LENGTH, parseAddressees, currentThreadMap, isPinnedMomentMap, isPostReference, inspectThreadPosts, parseFrontmatter, parseMap, parseThreadAttachment, parseThreadAgreementAttachment, parseThreadPost, reconstructThreadTimeline, resolveThreadParent as resolveProtocolParent, selectEntries, type CurrentThreadMap, type ThreadAttachment, type ThreadPost, type ThreadKind, type TimeCursor } from "@ideaspaces/protocol";
import { stringify } from "yaml";
import { gitAvailability, gitBinary, markPrivateThreadsWorktree, NEVER_GUESS, notSigned, sanitizedGitEnvironment, signingIdentityMissing } from "../git.js";
import { readCheckoutAt } from "./map-resolve.js";
import { PERSON_READER, readerCursorDirectory } from "./thread-recent.js";
import { checkPostLinks } from "./post-links.js";
import { writtenBy, writtenByField, type WrittenBy } from "./writer-identity.js";
import { matchAsked, writersClaimed } from "./who-can-be-asked.js";

const MAX_POST = 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,100}$/;
/** The folder inside a Thread for Notes about it (`threads new --from-note`); a reader of posts skips it. */
export const THREAD_NOTES_FOLDER = "notes";
/**
 * The folder inside a Thread for the files its posts link to, such as a screenshot (`![…](_assets/x.png)`).
 * Exact and case-sensitive, a real folder and never a link to one; a reader of posts never opens it.
 */
export const THREAD_ASSETS_FOLDER = "_assets";
const KNOWN_THREAD_FOLDERS = ["_agent", THREAD_NOTES_FOLDER, THREAD_ASSETS_FOLDER];
/** A folder name a reader can skip and name: ASCII letters, digits, `.`, `_` and `-`, nothing that hides or poses. */
const PLAIN_FOLDER = /^[A-Za-z0-9._-]+$/;
const THREAD_HOLDS = "A Thread folder holds only its posts (.md files), README.md, _agent/, notes/ and _assets/, each a real file or folder and not a link.";

/** A name with every character outside printable ASCII shown as <U+XXXX>, so an invisible one can be seen. */
function visibleName(name: string): string {
  return [...name].map((c) => (c >= " " && c <= "~" ? c : `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`)).join("");
}

/**
 * Why a Thread folder entry is refused: a file that isn't a post, a link, or a folder that poses as one a
 * reader trusts (another case of _agent, notes or _assets, or a name with a space, an invisible character
 * or a letter from another script). A plain folder of any other name is skipped and named instead.
 */
function unexpectedThreadEntry(path: string, name: string, isFolder: boolean): Error {
  const known = KNOWN_THREAD_FOLDERS.find((folder) => folder === name.toLowerCase());
  const poses = !isFolder ? ""
    : known ? ` It is ${known}/ in another case, and only ${known}/ itself counts.`
    : ` Its name (${visibleName(name)}) has a space, an invisible character or a letter outside A-Z, so it may pose as another folder; a folder a Thread skips has a plain name.`;
  return new Error(`Unexpected thread entry: ${name} in ${path}.${poses} ${THREAD_HOLDS} Move ${name} out of the Thread; a file a post links to goes in its _assets/.`);
}

export class NoAgreementError extends Error {}

export interface ThreadParentInfo {
  attached_to: string;
  status?: "none" | "unknown" | "unresolved" | "ambiguous";
  id?: string;
  slug?: string;
  path?: string;
  name?: string;
  summary?: string;
  /** The opening post's attachment, present only when it names a different target than the parent. */
  origin?: string;
}

/** The authored text of an attachment, or `unknown`. */
export function attachmentText(attachment: ThreadAttachment | "unknown"): string {
  return attachment === "unknown" ? "unknown" : attachment.raw ?? `${attachment.kind}:${attachment.value}`;
}

/** `post:msg_x` and bare `msg_x` name the same post; compare targets, not spellings. */
function sameTarget(a: ThreadAttachment | "unknown" | null, b: ThreadAttachment | "unknown" | null): boolean {
  if (a === null || b === null || a === "unknown" || b === "unknown") return a === b;
  const post = (x: ThreadAttachment) => x.kind === "post" || x.kind === "id" || x.kind === "path";
  return post(a) && post(b) ? a.value === b.value : a.kind === b.kind && a.value === b.value;
}

/** The origin note for a parent, only when the Thread has moved away from where it started. */
function originNote(thread: LocalThread): { origin?: string } {
  return thread.origin !== null && !sameTarget(thread.origin, thread.attachment)
    ? { origin: attachmentText(thread.origin) } : {};
}

export interface ChildThreadInfo {
  id: string;
  slug: string;
  path: string;
  thread_id: string | null;
  name: string;
  summary: string;
  attached_to: string;
  attached_to_post_id: string | null;
  latest_activity_at: string | null;
  count: number;
  closed: boolean | "unknown";
}

export interface BranchInfo {
  root_id: string;
  root_name: string;
  root_date: string | null;
  tip_id: string;
  tip_name: string;
  tip_date: string | null;
  count: number;
}

export interface LocalThread {
  path: string;
  slug: string;
  /** Opening post id is stable across folder moves and renames. Empty legacy Threads have no id. */
  thread_id: string | null;
  name: string;
  summary: string;
  /** Timeline posts; valid marks fold onto their targets rather than appearing here. */
  posts: ThreadPost[];
  /** All readable posts, including marks, for exact-id reads and corrections. */
  allPosts: ThreadPost[];
  /** Non-fatal post-and-field diagnostics; callers decide whether to print them. */
  warnings: string[];
  unreadablePosts: string[];
  closed: boolean | "unknown";
  /** Only an unreadable opening post refuses writes. */
  writeRefusal?: string;
  /** Current parent, by the state rule: the newest later post that carries `parent`, else the Agreement's, else the opening's. */
  attachment: ThreadAttachment | "unknown" | null;
  /** Where the current parent came from; `null` when the Thread has none. */
  parentSource: "post" | "agreement" | "origin" | null;
  /** Where the Thread started: the opening post's attachment, immutable. */
  origin: ThreadAttachment | "unknown" | null;
  /** What the Thread is about: the `about` of the newest post that carries it; empty when none does. */
  about: ThreadAttachment[];
  /** Where `name` came from: the newest reframe that set it, else the opening post, else the README when no post names the Thread. */
  nameSource: "reframe" | "opening" | "readme";
  /** Where `summary` came from: a reframe that set it, else the README's curated line, else the opening post's. */
  summarySource: "reframe" | "readme" | "opening";
  /** The newest valid Map carried by any post, by the protocol's filename-order rule. */
  currentMap: CurrentThreadMap;
  readme: string;
}

function git(cwd: string, args: string[]): string {
  const availability = gitAvailability();
  if (availability.state !== "usable") throw new Error(availability.hint);
  const result = spawnSync(gitBinary(), args, { cwd, encoding: "utf8", env: sanitizedGitEnvironment() });
  if (result.status !== 0) throw new Error((result.stderr || result.error?.message || `git ${args[0]} failed`).trim());
  return result.stdout.trim();
}

/** An explicit local path never resolves through a symlink into another tree. */
function safeDirectory(path: string): string {
  const abs = resolve(path);
  // OS temp roots can have a symlink ancestor (/var → /private/var on macOS).
  // Refuse the selected entry itself; canonicalize ancestors and compare the
  // resulting Thread path against the canonical _threads/ boundary below.
  if (existsSync(abs) && lstatSync(abs).isSymbolicLink()) throw new Error(`Refusing symlink: ${abs}`);
  if (!existsSync(abs) || !lstatSync(abs).isDirectory()) throw new Error(`Thread directory not found: ${abs}`);
  return realpathSync(abs);
}

/** `_threads/` as `listLocal` takes it: a real folder, never a symlink; its real path. */
export function threadsFolder(path: string): string { return safeDirectory(path); }

function safeFile(path: string): string {
  if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isFile()) throw new Error(`Refusing non-regular thread file: ${path}`);
  if (lstatSync(path).size > MAX_POST) throw new Error(`Thread file exceeds ${MAX_POST} bytes: ${path}`);
  return readFileSync(path, "utf8");
}

export function threadBase(cwd = process.cwd()): string {
  let at = safeDirectory(cwd);
  while (true) {
    if (existsSync(join(at, "_agent", "agreement.md"))) return at;
    const parent = dirname(at);
    if (parent === at) throw new NoAgreementError("No enclosing Agreement; run from an ideaspace with _agent/agreement.md.");
    at = parent;
  }
}

/** A Thread's own Agreement is not the enclosing Space's Agreement. Resolve
 * only its immediate _threads parent; never infer a Space from a substring. */
function spaceForThread(threadDir: string): string {
  const dir = safeDirectory(threadDir);
  const threads = dirname(dir);
  if (basename(threads) !== "_threads") throw new Error("Thread must be an immediate child of _threads/.");
  const space = dirname(threads);
  if (!existsSync(join(space, "_agent", "agreement.md"))) throw new NoAgreementError("No Space Agreement above this Thread.");
  return space;
}

export function threadsDirectory(cwd = process.cwd()): string {
  return join(threadBase(cwd), "_threads");
}

export function resolveLocalThread(input: string, cwd = process.cwd()): string {
  // An absolute folder names its own Space: it works from any folder, an agent's own included (Inbox page, rule 5; d-pm's
  // walk, item 3). It must still be an immediate child of a real `_threads/` with a Space Agreement above it.
  if (isAbsolute(input)) {
    const given = resolve(input);
    if (existsSync(dirname(given)) && lstatSync(dirname(given)).isSymbolicLink()) throw new Error(`Refusing symlink: ${dirname(given)}`);
    const dir = safeDirectory(given);
    if (basename(dirname(dir)) !== "_threads") throw new Error(`Not a local Thread: ${dir} is not an immediate child of a _threads/ folder.`);
    if (!existsSync(join(dirname(dirname(dir)), "_agent", "agreement.md"))) throw new NoAgreementError(`No Space Agreement above this Thread: ${dir}`);
    return dir;
  }
  const base = threadsDirectory(cwd);
  // Do not follow an _threads mount or symlink into another Space. An orphan
  // git worktree is a real directory and remains supported.
  safeDirectory(base);
  const path = input.includes("/") || input.startsWith(".") || isAbsolute(input) ? resolve(cwd, input) : join(base, input);
  const dir = safeDirectory(path);
  if (dirname(dir) !== base) throw new Error("A local Thread must be an immediate child of this Space's _threads/ directory.");
  return dir;
}

/**
 * True when `value` means a Thread on the service here. A hosted id is opaque, so its grammar alone
 * cannot tell it from an older local `x_notes`: a folder of exactly that name stays local. Creation
 * never mints such a name, so a service id only loses to a folder someone put there by hand.
 */
export function isHostedThreadTarget(value: string, cwd = process.cwd()): boolean {
  if (!HOSTED_THREAD_ID.test(value)) return false;
  let base: string;
  try { base = threadsDirectory(cwd); }
  catch (error) { if (error instanceof NoAgreementError) return true; throw error; }
  return !lexists(join(base, value));
}

/** A Thread's own Agreement is optional for reading and posting: an absent one
 * declares no parent and is reported once as a warning, never a refusal. */
export function threadAgreementContent(path: string): string | null {
  const agent = join(path, "_agent");
  if (!lexists(agent)) return null;
  safeDirectory(agent);
  const agreement = join(agent, "agreement.md");
  // lstat, not existsSync: a dangling symlink is refused by safeFile, not read as absent.
  return lexists(agreement) ? safeFile(agreement) : null;
}

/**
 * A Thread's own skills, `_agent/skills/*.md`, whole, in name order: what a launch carries with the Agreement as what this
 * place is about (AX, v26 msg_d3dd2542). Empty when the Thread has none. A symlinked folder or file is refused, as the
 * Agreement's is.
 */
export function threadSkillsContent(path: string): Array<{ file: string; text: string }> {
  const skills = join(path, "_agent", "skills");
  if (!lexists(skills)) return [];
  safeDirectory(skills);
  return readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(".md") && !entry.name.startsWith("."))
    .map((entry) => entry.name).sort()
    .map((name) => ({ file: join(skills, name), text: safeFile(join(skills, name)) }));
}

/**
 * The Notes an Agreement takes its terms from by link: each Markdown link in it to a `.md` file directly in an `_agent/`
 * folder of the same Space, other than an Agreement or a skill, whole, in the order first linked. v26's Agreement links Home's
 * `_agent/how-a-thread-agreement-changes.md` for its §2 and §7 instead of copying them; a launch that loads the Agreement
 * loads those terms with it, so "silence is not a yes" stays in view (d-pm, 2026-12-07). A link that leaves the Space, a
 * symlink, or a file past `MAX_POST` is left out and named in `skipped`.
 */
export function agreementLinkedTerms(agreementFile: string, agreementText: string, spaceRoot: string): { terms: Array<{ file: string; text: string }>; skipped: Array<{ link: string; why: string }> } {
  const terms: Array<{ file: string; text: string }> = [];
  const skipped: Array<{ link: string; why: string }> = [];
  const seen = new Set<string>();
  let root: string;
  try { root = realpathSync(spaceRoot); } catch { return { terms, skipped }; }
  for (const match of agreementText.matchAll(/\]\(([^)\s#]+\.md)(?:#[^)\s]*)?\)/g)) {
    const link = match[1]!;
    // A URL is no file here; a Windows drive letter (C:\\ or C:/) is a path, not a scheme.
    if (/^[a-z][a-z0-9+.-]*:/i.test(link) && !/^[a-z]:[\\/]/i.test(link)) continue;
    let decoded: string;
    try { decoded = decodeURI(link); } catch { skipped.push({ link, why: "not a path" }); continue; }
    const target = resolve(dirname(agreementFile), decoded);
    if (basename(dirname(target)) !== "_agent" || basename(target) === "agreement.md") continue;
    if (seen.has(target)) continue;
    seen.add(target);
    let real: string;
    try {
      const stat = lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) { skipped.push({ link, why: "not a regular file" }); continue; }
      if (stat.size > MAX_POST) { skipped.push({ link, why: `past ${MAX_POST} bytes` }); continue; }
      real = realpathSync(target);
    } catch { skipped.push({ link, why: "not found" }); continue; }
    if (real !== root && !real.startsWith(`${root}/`) && !real.startsWith(`${root}\\`)) { skipped.push({ link, why: "outside this repo" }); continue; }
    terms.push({ file: real, text: readFileSync(real, "utf8") });
  }
  return { terms, skipped };
}

function lexists(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

export const NO_THREAD_AGREEMENT = "no _agent/agreement.md; read and posted without one";

export interface LoadThreadOptions {
  /**
   * Read the Thread as of this cursor (protocol 0.33.0, time.md): entries after it are left out
   * before the state, the timeline and the current Map are derived, so they set nothing. A cursor
   * that resolves to nothing is an error, never a silent full read.
   */
  asOf?: TimeCursor;
  /**
   * Read only these post files (names in the folder): the Thread index's check of what a read prints (v24 IX1-A).
   * The folder's other entries are still checked as always; the result's posts are only these.
   */
  only?: ReadonlySet<string>;
}

/** `--as-of` and `--since` take a moment (an ISO instant or a day), an entry id, or an entry's filename. */
export function parseTimeCursor(value: string): TimeCursor {
  const trimmed = value.trim();
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/.test(trimmed)) return { at: trimmed };
  if (/^msg_/.test(trimmed) || !trimmed.endsWith(".md")) return { id: trimmed };
  return { path: trimmed };
}

export function loadThread(dir: string, options: LoadThreadOptions = {}): LocalThread {
  const path = safeDirectory(dir);
  const readmePath = join(path, "README.md");
  if (!existsSync(readmePath)) throw new Error(`Thread ${path} needs README.md.`);
  const agreementContent = threadAgreementContent(path);
  const readme = safeFile(readmePath);
  const fm = parseFrontmatter(readme);
  if (!fm) throw new Error(`Malformed README frontmatter: ${readmePath}`);
  const slug = basename(path);
  let sources: Array<{ path: string; content: string }> = [];
  const skippedFolders: string[] = [];
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === "README.md" || entry.name === "_agent") continue;
    // A Thread's notes/ folder holds the person's Notes about it, never posts: only direct files are posts.
    if (entry.name === THREAD_NOTES_FOLDER && entry.isDirectory()) continue;
    // Its _assets/ folder holds the files its posts link to; they are never posts and are not read here.
    if (entry.name === THREAD_ASSETS_FOLDER && entry.isDirectory()) continue;
    // Any other real folder with a plain name is skipped, never read, and named: only direct files are posts.
    if (entry.isDirectory() && PLAIN_FOLDER.test(entry.name) && !KNOWN_THREAD_FOLDERS.includes(entry.name.toLowerCase())) {
      skippedFolders.push(entry.name);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".md")) throw unexpectedThreadEntry(path, entry.name, entry.isDirectory());
    if (options.only && !options.only.has(entry.name)) continue;
    sources.push({ path: `_threads/${slug}/${entry.name}`, content: safeFile(join(path, entry.name)) });
  }
  if (options.asOf) {
    // The selection is the protocol's: by entry, filename order; by moment, each entry's own time. An
    // entry the cursor cannot place (undated) is left out and named by the protocol, never guessed in.
    const parsed = sources.flatMap((source) => { const result = parseThreadPost(source.content, source.path); return result.status === "valid" ? [result.post] : []; });
    const cursor = options.asOf;
    const selection = selectEntries(parsed, { asOf: "path" in cursor ? { path: cursor.path.includes("/") ? cursor.path : `_threads/${slug}/${cursor.path}` } : cursor });
    if (selection.status !== "ok") throw new Error(`--as-of ${JSON.stringify(Object.values(cursor)[0])} is ${selection.status} in Thread ${slug}: ${selection.reason}`);
    const kept = new Set(selection.entries.map((entry) => entry.path));
    sources = sources.filter((source) => kept.has(source.path));
  }
  const agreementAttachment = agreementContent === null ? { status: "absent" as const }
    : parseThreadAgreementAttachment(agreementContent, `_threads/${slug}/_agent/agreement.md`);
  const inspection = inspectThreadPosts(sources, agreementAttachment);
  const allPosts = inspection.posts.map((post) => ({ ...post, path: basename(post.path) }));
  const seen = new Set<string>();
  for (const post of allPosts) {
    if (seen.has(post.id)) throw new Error(`Duplicate post id: ${post.id}`);
    seen.add(post.id);
  }
  const timeline = reconstructThreadTimeline(allPosts);
  // The protocol's fold keeps a mark's writer without `space`: read again from the mark's own file.
  for (const mark of timeline.posts.flatMap((post) => post.marks ?? [])) {
    if (!mark.writtenBy) continue;
    const by = writtenBy(allPosts.find((post) => post.id === mark.id)?.frontmatter ?? {});
    if (by) mark.writtenBy = by;
  }
  const openingPath = [...sources].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)[0]?.path;
  const opening = inspection.posts.find((post) => post.path === openingPath);
  const found = currentThreadMap(currentMapSources(sources, inspection.posts));
  const currentMap: CurrentThreadMap = {
    ...found,
    ...(found.post ? { post: { ...found.post, path: basename(found.post.path) } } : {}),
    skipped: found.skipped.map((entry) => ({ ...entry, path: basename(entry.path) })),
  };
  const warnings = [
    ...(agreementContent === null ? [NO_THREAD_AGREEMENT] : []),
    ...inspection.warnings.map((warning) => `${warning.post}: ${warning.field}: ${warning.warning}`),
    ...skippedFolders.sort().map((name) => `_threads/${slug}/${name}/: unknown_folder: skipped and not read; a Thread folder holds its posts, README.md, _agent/, notes/ and _assets/.`),
  ];
  // The Thread's name is the state rule's (protocol 0.33.0, time.md): the newest reframe that carries one,
  // else the opening post's. The README is a view of that state and only speaks when no post does.
  // The summary keeps the README's curated line unless a reframe set one: an opening post's summary is
  // its title, written by `threads new`, and a reader is better served by the line the holder maintains.
  const readmeName = typeof fm.name === "string" ? fm.name : undefined;
  const readmeSummary = typeof fm.summary === "string" ? fm.summary : undefined;
  const setByReframe = (handle: { id: string } | undefined) => handle !== undefined && handle.id !== opening?.id;
  const nameSource: LocalThread["nameSource"] = setByReframe(inspection.namePost) ? "reframe" : inspection.name !== null ? "opening" : "readme";
  const summarySource: LocalThread["summarySource"] = setByReframe(inspection.summaryPost) ? "reframe" : readmeSummary !== undefined ? "readme" : "opening";
  return {
    path, slug, thread_id: opening?.id ?? null,
    name: inspection.name ?? readmeName ?? slug,
    summary: summarySource === "readme" ? readmeSummary! : inspection.summary ?? "",
    nameSource, summarySource,
    posts: timeline.posts, allPosts, warnings, unreadablePosts: inspection.unreadable.map((post) => post.path),
    closed: inspection.closed,
    ...(inspection.writeRefusal ? { writeRefusal: inspection.writeRefusal } : {}),
    attachment: inspection.parent, parentSource: inspection.source, origin: inspection.origin, about: inspection.about, currentMap, readme,
  };
}

/**
 * What the protocol's current-Map reader is handed, so each post's frontmatter is parsed once (msg_8f6403ac).
 * The reader walks the posts newest first and parses each until one carries a Map. A post already read as valid,
 * with no `map` and of a kind that needs none, is one it passes over without a word: it gets that post as its id
 * alone, which it passes over the same way. Every other post (one with a Map, a snapshot, an unreadable one) it
 * gets whole, because it may stop there or name it as skipped. The order, the count it examines and what it
 * returns are the same as when it got every post whole.
 */
function currentMapSources(sources: Array<{ path: string; content: string }>, parsed: readonly ThreadPost[]): Array<{ path: string; content: string }> {
  const byPath = new Map(parsed.map((post) => [post.path, post]));
  return sources.map((source) => {
    const post = byPath.get(source.path);
    const mapless = post !== undefined && post.kind !== "snapshot" && (post.frontmatter.map === undefined || post.frontmatter.map === null);
    return mapless ? { path: source.path, content: `---\nid: ${JSON.stringify(post.id)}\n---\n` } : source;
  });
}

export function listLocal(cwd = process.cwd(), onError?: (message: string) => void, options: LoadThreadOptions = {}): LocalThread[] {
  const base = threadsDirectory(cwd);
  if (!existsSync(base)) return [];
  safeDirectory(base);
  const rows: LocalThread[] = [];
  for (const entry of readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    try {
      rows.push(loadThread(join(base, entry.name), options));
    } catch (error) {
      if (!onError) throw error;
      onError(`Thread ${entry.name} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return rows.sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * The Agreement `threads new` writes; `threads attach` writes it too for a Thread without one. Its summary
 * says what the Thread is for: the line it opens with, when it has one, else what it holds.
 */
function minimalAgreement(about: string, attachedTo?: string, line?: string): string {
  const summary = line ?? `The Agreement of the Thread "${about}": what it is for and what is agreed in it, kept as posts that are never edited.`;
  // One line each: a folded scalar would leave the next lines outside the frontmatter key.
  return `---\nname: ${stringify(`Agreement — ${about}`, { lineWidth: 0 }).trim()}\nsummary: ${stringify(summary, { lineWidth: 0 }).trim()}\n` +
    (attachedTo ? `attached_to: ${attachedTo}\n` : "") +
    `---\n# ${about}\n\n${line ? `${line}\n\n` : ""}Posts are immutable. Each carries an id and ISO date, optional in_reply_to and references, a kind, and an optional map. The README is the curated lens; update it deliberately.\n`;
}

/**
 * Who a post asks (`to`, protocol #96): one or more names as an author would write them, or typed `<type>:<id>`
 * addresses; claims, compared exactly by readers and never resolved. Refused here rather than dropped by a reader:
 * an empty name, one over a line or THREAD_ADDRESSEE_MAX_LENGTH characters, or more than THREAD_ADDRESSEES_MAX names. Repeats are dropped.
 */
export function validateAddressees(names: string[]): string[] {
  const parsed = parseAddressees(names);
  if (!names.length || names.some((name) => !name.trim()) || !parsed || !parsed.length) {
    throw new Error(`--to names who the post asks: one or more names or <type>:<id> addresses, comma-separated, each one line of at most ${THREAD_ADDRESSEE_MAX_LENGTH} characters, at most ${THREAD_ADDRESSEES_MAX}. Nothing written.`);
  }
  return parsed;
}

/**
 * What `createThread` refuses, checked without writing: the slug, the title when there is one yet, the
 * attachment, and a folder already at that slug. `threads new --from-note` runs it before the Note's commit.
 */
export function preflightThread(slug: string, about: string | undefined, attachedTo?: string, cwd = process.cwd(), folder = true): void {
  if (!SLUG.test(slug)) throw new Error("Thread slug must be lowercase letters, numbers and hyphens (1–101 characters).");
  if (about !== undefined && (!about.trim() || /[\r\n]/.test(about) || about.length > 200)) throw new Error("--about must be a single-line title of at most 200 characters.");
  if (attachedTo !== undefined && (!attachedTo.includes(":") || !parseThreadAttachment(attachedTo))) {
    throw new Error("--attached-to requires a valid <type>:<id> value; invalid attached_to field. No Thread created.");
  }
  const base = threadsDirectory(cwd);
  if (existsSync(base)) safeDirectory(base);
  // createThread leaves this to its exclusive mkdir, whose EEXIST a caller may retry on with another slug.
  if (folder && existsSync(join(base, slug))) throw new Error(`A Thread named ${slug} is already here (EEXIST). Choose another slug. No Thread created.`);
}

/** `line`: one plain line about what the Thread is for, its README's and its Agreement's summary; the title when absent. */
export function createThread(slug: string, about: string, cwd = process.cwd(), attachedTo?: string, line?: string): LocalThread {
  preflightThread(slug, about, attachedTo, cwd, false);
  const base = threadsDirectory(cwd);
  if (existsSync(base)) safeDirectory(base);
  else mkdirSync(base);
  const dir = join(base, slug);
  mkdirSync(dir); // exclusive; never overwrite a Thread
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), minimalAgreement(about.trim(), undefined, line), { flag: "wx" });
  writeFileSync(join(dir, "README.md"), stringify({ name: about.trim(), summary: line ?? about.trim() }).replace(/^/, "---\n") + "---\n\n# " + about.trim() + "\n" + (line ? `\n${line}\n` : ""), { flag: "wx" });
  return loadThread(dir);
}

function references(parents: ThreadPost[]): string[] {
  const ids = new Set<string>();
  for (const parent of parents) for (const id of [...parent.references, parent.id]) ids.add(id);
  return [...ids];
}

export function activityAt(post: ThreadPost): string | null {
  if (post.dateWarning || !post.date) return null;
  return post.date.length === 10 ? post.fileDate ?? post.date : post.date;
}

export function latestLocalActivity(posts: ThreadPost[]): string | null {
  return posts.reduce<string | null>((latest, post) => {
    const at = activityAt(post);
    const time = at ? Date.parse(at) : NaN;
    return Number.isFinite(time) && (!latest || time > Date.parse(latest)) ? at : latest;
  }, null);
}

export function earliestLocalActivity(posts: ThreadPost[]): string | null {
  return posts.reduce<string | null>((first, post) => {
    const at = activityAt(post);
    const time = at ? Date.parse(at) : NaN;
    return Number.isFinite(time) && (!first || time < Date.parse(first)) ? at : first;
  }, null);
}

/**
 * The Thread's parent post: its id, Thread, path and title.
 *
 * `knownThreads`: every Thread of the Space, already loaded (a list, a child search); the parent is found among
 * them. Without it, only the parent post is read (`parentCandidates`), never the Space: a Space of 141 Threads and
 * 11,294 posts took 3.4–5 s to load for one title (Scout, v24 msg_994acf6b). `loaded`: this Thread, when the
 * caller has it already, so it is not loaded a second time.
 */
export function resolveThreadParent(threadDir: string, knownThreads?: LocalThread[], loaded?: LocalThread): ThreadParentInfo | null {
  const agreementPath = join(threadDir, "_agent", "agreement.md");
  const agreementContent = threadAgreementContent(safeDirectory(threadDir));
  const parsedAgreement = agreementContent === null ? { status: "absent" as const }
    : parseThreadAgreementAttachment(agreementContent, `_threads/${basename(threadDir)}/_agent/agreement.md`);
  const canonicalThreadDir = realpathSync(threadDir);
  const thread = knownThreads?.find((candidate) => candidate.path === canonicalThreadDir)
    ?? (loaded?.path === canonicalThreadDir ? loaded : undefined) ?? loadThread(threadDir);
  if (parsedAgreement.status === "invalid" && !thread.attachment) {
    throw new Error(`Malformed Thread Agreement frontmatter: ${agreementPath} (${parsedAgreement.issue}).`);
  }
  if (thread.attachment === "unknown") return { attached_to: "unknown", status: "unknown" };
  if (!thread.attachment) return null;
  const attachment = thread.attachment;
  const attachedTo = attachment.raw ?? attachment.value;
  if (attachment.kind !== "post" && attachment.kind !== "id" && attachment.kind !== "path") {
    return { attached_to: attachedTo, status: "none", ...originNote(thread) };
  }
  const spaceRoot = spaceForThread(threadDir);
  if (!knownThreads) {
    // The candidates hold every post the attachment can match, so the protocol's resolver decides as it would over
    // the whole Space: one match resolves, two are ambiguous, none is unresolved.
    const candidates = parentCandidates(spaceRoot, attachment);
    const resolved = resolveProtocolParent(attachment, [{ root: spaceRoot, pin: "working-tree", posts: candidates }]);
    if (resolved.status !== "resolved") return { attached_to: attachedTo, status: resolved.status, ...originNote(thread) };
    const post = candidates.find((candidate) => candidate.path === resolved.parent.path)!.post;
    return {
      attached_to: attachedTo, id: resolved.parent.id, slug: resolved.parent.path.split("/")[1],
      path: resolved.parent.path, name: post.frontmatter.name ?? resolved.parent.id,
      summary: post.frontmatter.summary ?? "", ...originNote(thread),
    };
  }
  // This root snapshot is explicitly selected by the local Space, never a hosted lookup.
  const siblings = knownThreads;
  const posts = siblings.flatMap((sibling) => sibling.allPosts.map((post) => ({
    path: `_threads/${sibling.slug}/${post.path}`, id: post.id,
  })));
  const resolved = resolveProtocolParent(attachment, [{ root: spaceRoot, pin: "working-tree", posts }]);
  if (resolved.status !== "resolved") return { attached_to: attachedTo, status: resolved.status, ...originNote(thread) };
  const parent = siblings.find((sibling) => sibling.slug === resolved.parent.path.split("/")[1]);
  const post = parent?.allPosts.find((candidate) => candidate.id === resolved.parent.id);
  return {
    attached_to: attachedTo, id: resolved.parent.id, slug: parent?.slug,
    path: resolved.parent.path, name: post?.frontmatter.name ?? resolved.parent.id,
    summary: post?.frontmatter.summary ?? "", ...originNote(thread),
  };
}

/** One readable post a parent attachment may name, read and parsed alone. */
interface ParentCandidate { path: string; id: string; post: ThreadPost }

/**
 * The posts of this Space a post reference can match, without loading any Thread.
 *
 * - **By path** (`_threads/<thread>/<post>.md`, bare or `post:`): that one file.
 * - **By id** (`msg_…`, bare or `post:`): first the post files whose name carries the id, as every file
 *   `threads post` writes does. When none of them holds it, the files whose name carries no id (`…-a-title.md`),
 *   by their `id:` line; then every other post file the same way.
 * - **Addressed** (`post:@<root>//…`): none. The local root is labelled by its folder, which no address names,
 *   so the resolver finds nothing here either way.
 *
 * Only what `listLocal` would read as a post is a candidate: a direct `.md` file, not README.md, of a real
 * Thread folder (one with README.md) directly under `_threads/`. A symlinked file the attachment names by path
 * is refused as `loadThread` refuses it. What this does not see, and a Space-wide read did: the same id in a
 * second file named for another id, once a file named for this id holds it; and a Thread that cannot be loaded
 * no longer hides every other Thread's parent.
 */
function parentCandidates(spaceRoot: string, attachment: ThreadAttachment): ParentCandidate[] {
  const target = attachment.value;
  const base = join(spaceRoot, "_threads");
  // A `post:` value is read by the protocol's own grammar for the bare forms: an id, a post path, or neither.
  const bare = attachment.kind === "post" ? parseThreadAttachment(target)?.kind : attachment.kind;
  const byPath = bare === "path";
  const byId = bare === "id";
  const isThread = (slug: string) => {
    const dir = join(base, slug);
    return lexists(dir) && lstatSync(dir).isDirectory() && existsSync(join(dir, "README.md"));
  };
  const candidate = (slug: string, name: string, content?: string): ParentCandidate[] => {
    const result = parseThreadPost(content ?? safeFile(join(base, slug, name)), `_threads/${slug}/${name}`);
    return result.status === "valid" ? [{ path: `_threads/${slug}/${name}`, id: result.post.id, post: result.post }] : [];
  };
  if (byPath) {
    const match = /^_threads\/([^/.][^/]*)\/([^/.][^/]*\.md)$/.exec(target);
    if (!match || match[2] === "README.md" || !isThread(match[1])) return [];
    const file = join(base, match[1], match[2]);
    if (!lexists(file)) return [];
    if (!lstatSync(file).isFile()) throw new Error(`Unexpected thread entry: ${match[2]}`);
    return candidate(match[1], match[2]);
  }
  if (!byId || !existsSync(base)) return [];
  safeDirectory(base);
  const files: Array<{ slug: string; name: string }> = [];
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    if (!entry.isDirectory() || !existsSync(join(base, entry.name, "README.md"))) continue;
    for (const file of readdirSync(join(base, entry.name), { withFileTypes: true })) {
      if (file.isFile() && file.name.endsWith(".md") && file.name !== "README.md") files.push({ slug: entry.name, name: file.name });
    }
  }
  const holds = (list: typeof files, read: (file: { slug: string; name: string }) => ParentCandidate[]) =>
    list.flatMap(read).filter((found) => found.id === target);
  const named = holds(files.filter((file) => file.name.includes(target)), (file) => candidate(file.slug, file.name));
  if (named.length) return named;
  // The `id:` line of each file, read without parsing; only a file whose line is this id is parsed.
  const idLine = new RegExp(`^id:[ \\t]*(["']?)${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\1[ \\t]*\\r?$`, "m");
  const byLine = (file: { slug: string; name: string }) => {
    const content = readFileSync(join(base, file.slug, file.name), "utf8");
    const end = content.indexOf("\n---", 3);
    return content.startsWith("---") && idLine.test(end < 0 ? content : content.slice(0, end)) ? candidate(file.slug, file.name, content) : [];
  };
  const untitled = holds(files.filter((file) => !file.name.includes("msg_")), byLine);
  if (untitled.length) return untitled;
  return holds(files.filter((file) => file.name.includes("msg_") && !file.name.includes(target)), byLine);
}

export function findChildThreads(targetThreadDir: string, postId?: string, onError?: (message: string) => void): ChildThreadInfo[] {
  // A failed sibling read is not "no children". Let the caller report the
  // error rather than returning a false zero in child_threads_total.
  const spaceRoot = spaceForThread(targetThreadDir);
  const targetSlug = basename(targetThreadDir);
  const targetThread = loadThread(targetThreadDir);
  const allThreads = listLocal(spaceRoot, onError);

  const children: ChildThreadInfo[] = [];
  const targetPostIds = new Set(targetThread.posts.map((p) => p.id));

  for (const t of allThreads) {
    if (t.path === targetThread.path) continue;
    let parentInfo: ThreadParentInfo | null;
    try {
      parentInfo = resolveThreadParent(t.path, allThreads);
    } catch (error) {
      if (!onError) throw error;
      onError(`Thread ${t.slug} parent cannot be read: ${error instanceof Error ? error.message : String(error)}`);
      continue;
    }
    if (!parentInfo) continue;
    if (parentInfo.status === "unknown") {
      const warning = `Thread ${t.slug} parent unknown: opening post unreadable; cannot prove child links.`;
      if (!onError) throw new Error(warning);
      onError(warning);
      continue;
    }

    const matchedPostId = parentInfo.slug === targetSlug && parentInfo.id &&
      targetPostIds.has(parentInfo.id) ? parentInfo.id : null;
    if (matchedPostId) {
      if (!postId || matchedPostId === postId) {
        children.push({
          id: t.path,
          slug: t.slug,
          path: t.path,
          thread_id: t.thread_id,
          name: t.name,
          summary: t.summary,
          attached_to: parentInfo.attached_to,
          attached_to_post_id: matchedPostId,
          latest_activity_at: latestLocalActivity(t.posts),
          count: t.allPosts.length,
          closed: t.closed,
        });
      }
    }
  }

  children.sort((a, b) => {
    const timeA = a.latest_activity_at ? Date.parse(a.latest_activity_at) : 0;
    const timeB = b.latest_activity_at ? Date.parse(b.latest_activity_at) : 0;
    if (timeA !== timeB) return timeB - timeA;
    return a.slug.localeCompare(b.slug);
  });

  return children;
}

export function computeBranches(posts: ThreadPost[]): BranchInfo[] {
  if (!posts.length) return [];
  const timeline = reconstructThreadTimeline(posts);
  const order = new Map(timeline.posts.map((post, index) => [post.id, index]));
  const branches: BranchInfo[] = [];
  // The opening post anchors the Thread; each direct reply is a branch.
  // Traverse the protocol's DAG edges rather than trusting optional authored
  // `references` on legacy posts. A join belongs to both parents' branches.
  for (const root of timeline.roots) {
    for (const start of root.children.length ? root.children : [root]) {
      const seen = new Set<string>();
      const pending = [start];
      let tip = start.post;
      while (pending.length) {
        const node = pending.pop()!;
        if (seen.has(node.post.id)) continue;
        seen.add(node.post.id);
        if ((order.get(node.post.id) ?? -1) > (order.get(tip.id) ?? -1)) tip = node.post;
        pending.push(...node.children);
      }
      branches.push({
        root_id: start.post.id,
        root_name: start.post.frontmatter.name ?? start.post.id,
        root_date: start.post.date ?? null,
        tip_id: tip.id,
        tip_name: tip.frontmatter.name ?? tip.id,
        tip_date: tip.date ?? null,
        count: seen.size,
      });
    }
  }
  return branches;
}

/** One rule shared by command preflight and the direct local writer. */
export function validateMarkOptions(kind?: string, mark?: string, replyTo?: string[]): void {
  if (kind === "mark" && (!mark?.trim() || /[\r\n]/.test(mark))) {
    throw new Error("--kind mark requires --mark <value>: one line, such as done, claimed or declined, and --reply-to <the one post it marks>. Nothing was written.");
  }
  if (mark !== undefined && kind !== "mark") throw new Error("--mark requires --kind mark: a mark is its own kind of post, folded onto the one post it marks. Nothing was written.");
  if (kind === "mark" && (replyTo?.length !== 1 || replyTo[0] === "latest")) {
    throw new Error("--kind mark requires --reply-to <one explicit target post id>: a mark folds onto exactly one post. Nothing was written.");
  }
}

/** Shared opening/post preflight: validate the whole authored moment before any file is created. */
export function validateThreadMomentMap(input: unknown): void {
  const map = parseMap(input);
  if (map.status !== "valid") throw new Error(`--map must contain a valid protocol Map block: ${map.status === "invalid" ? map.issues.map((issue) => `${issue.path} (${issue.code})`).join(", ") : "map is absent"}. Fix the named field; no implicit HEAD pin is substituted.`);
  if (!isPinnedMomentMap(map.map)) {
    for (const [index, root] of map.map.roots.entries()) {
      if (!root.sha) throw new Error(`Thread post Map root ${index} (${root.root_node_id ?? root.repo ?? "unnamed"}) has no SHA. Pin the root before citing a moment: ideaspaces map add <map> --position <path> --folder <its checkout> --pin "$(git -C <its checkout> rev-parse HEAD)" in a Map made for the post, or add sha: <that commit> under root ${index}.`);
    }
    for (const [index, member] of map.map.members.entries()) {
      if ("position" in member && !member.depth) throw new Error(`Thread post Map position member ${index} has no depth ceiling. Choose one before citing a moment.`);
    }
    throw new Error("Thread post Map must pin every root and choose a depth for each position.");
  }
}

/** Tags are a post's labels in either location, so both writers refuse the same values. */
export function validateTags(tags: readonly string[]): void {
  if (new Set(tags).size > 20) throw new Error("Tags are limited to 20 distinct values per post.");
  for (const tag of tags) {
    if (typeof tag !== "string" || !tag.trim() || /[\r\n]/.test(tag) || tag.length > 200) {
      throw new Error("--tags must contain non-empty values of at most 200 characters without newlines.");
    }
  }
}

const REPLY_ID_FORMS = "Give a post's full msg_ id, or its eight-hex short form (msg_1b7f2056) when only one post in this Thread starts with it; never pad or complete an id. Reading the Thread with look, or ideaspaces threads open, shows each post's id.";

/**
 * A reply id as a reader shows it: the full id, or the protocol's eight-hex shorthand (`msg_1b7f2056`),
 * which names a post only when exactly one in this Thread starts with it at the hyphen. Several matches
 * refuse and name them; none is left for the existing-id check to refuse.
 */
function resolveReplyId(id: string, posts: readonly { id: string }[]): string {
  if (posts.some((post) => post.id === id) || !/^msg_[0-9a-f]{8}$/.test(id)) return id;
  const matches = posts.filter((post) => post.id.startsWith(`${id}-`));
  if (matches.length > 1) {
    throw new Error(`--reply-to ${id} matches ${matches.length} posts in this Thread: ${matches.map((post) => post.id).join(", ")}. Give the full id of the one you answer; nothing was written.`);
  }
  return matches[0]?.id ?? id;
}

/** The kinds a writer writes (protocol 0.33.0, time.md). The legacy two are accepted and written as what they stand for. */
export const WRITER_KINDS = ["post", "reframe", "correction", "mark"] as const;
export const LEGACY_WRITER_KINDS = ["snapshot", "closure"] as const;
export const KIND_HELP = `${WRITER_KINDS.join(", ")} (snapshot and closure are legacy: a snapshot is a post carrying --map, and threads close writes closed: true)`;

/** A post reference for `parent`: `post:msg_…`, bare `msg_…` or a `_threads/<thread>/<post>.md` path; anything else is an `about` link. */
export function parentReference(value: string): ThreadAttachment {
  const attachment = parseThreadAttachment(value);
  if (!attachment || !isPostReference(attachment)) {
    throw new Error(`--parent must name a post (post:msg_…, msg_… or _threads/<thread>/<post>.md), not ${value}. A link that is not a post goes in --about. Nothing written.`);
  }
  return attachment;
}

/**
 * Everyone who has written these entries, oldest first: the author each states, and the agent that wrote for them. Never a Space
 * (`space: true`): a post's word doesn't say which Space a name is, so a Space is asked by its own Agreement (who-can-be-asked.ts).
 */
export function writersOf(posts: readonly { frontmatter: Record<string, unknown> }[]): string[] {
  return posts.flatMap((post) => {
    const by = writtenBy(post.frontmatter);
    const agent = by && !by.space ? [by.name] : [];
    return [...(typeof post.frontmatter.author === "string" ? [post.frontmatter.author] : []), ...agent];
  });
}

export function appendPost(dir: string, options: {
  body: string; name?: string; summary?: string; author?: string; replyTo?: string[];
  /** The agent that did the writing, beside the person in `author` (who-is-writing.ts). */
  writtenBy?: WrittenBy;
  kind?: ThreadKind; mark?: string; attachedTo?: string; supersedes?: string; map?: unknown; tags?: string[];
  /** Who the post asks (`to`): names, @handles or typed addresses, checked by `validateAddressees`, then matched by `matchAsked`. */
  to?: string[];
  /** The Thread's new parent, a post reference; a reframe that carries it moves the Thread. */
  parent?: string;
  /** What the Thread is about: typed links; `[]` clears. */
  about?: string[];
  /** Sets the Thread's closed state; `threads close` writes `true` beside the legacy `kind: closure`. */
  closed?: boolean;
  rejectEscapedNewlines?: boolean;
  /** Check the body's file-relative Markdown links before the write (the `threads post` command sets it). */
  checkLinks?: boolean;
  verifyTarget?: (thread: LocalThread, parents: string[], supersedes?: string) => void;
  onDefaultReplyTo?: (openingPostId: string) => void;
}): { post: ThreadPost; path: string; warnings: string[] } {
  const thread = loadThread(dir);
  if (thread.writeRefusal) throw new Error(thread.writeRefusal);
  // A closed Thread takes one kind of post: the one that reopens it (closed: false), protocol 0.33.0.
  if (thread.closed === true && options.closed !== false) throw new Error("Thread is closed; append to a new Thread rather than editing its history, or reopen it with ideaspaces post <thread> --closed false.");
  if (!options.body.trim()) throw new Error("Post body is required through --message or stdin.");
  if (options.rejectEscapedNewlines && !options.body.includes("\n") && (options.body.match(/\\n/g) ?? []).length >= 2) {
    throw new Error("--message contains repeated literal \\n sequences. Pass real newlines (for example Bash $'first\\nsecond'); to post literal escapes intentionally, pipe the body on stdin instead.");
  }
  if (Buffer.byteLength(options.body) > MAX_POST) throw new Error(`Post body exceeds ${MAX_POST} bytes.`);
  for (const value of [options.name, options.summary, options.author, options.writtenBy?.name, options.writtenBy?.agent]) {
    if (value && (/[\r\n]/.test(value) || value.length > 1000)) throw new Error("Post header values must be single-line and at most 1,000 characters.");
  }
  if (options.tags !== undefined) validateTags(options.tags);
  // Who it asks is matched against who can be asked here, or refused with the list (who-can-be-asked.ts).
  const to = options.to === undefined ? undefined : matchAsked(validateAddressees(options.to), thread.path, writersOf(thread.allPosts), writersClaimed(thread.allPosts));
  validateMarkOptions(options.kind, options.mark, options.replyTo);
  if (options.attachedTo !== undefined && thread.allPosts.length) throw new Error("--attached-to belongs only on the opening post; use threads new --attached-to.");
  if (options.parent !== undefined) parentReference(options.parent);
  for (const link of options.about ?? []) {
    if (!link.includes(":") || !parseThreadAttachment(link)) throw new Error(`--about links are <type>:<id>, not ${link}. Nothing written.`);
  }
  // A writer writes the four kinds. The legacy two are still accepted at the command line and written as
  // what they stand for: a snapshot is a post that carries a Map (any kind's Map is the current Map), and a
  // closure keeps its kind for readers before 0.33.0 and carries `closed: true`, the field they both read.
  const requestedKind: ThreadKind = options.kind ?? "post";
  const kind: ThreadKind = requestedKind === "snapshot" ? "post" : requestedKind;
  const closed = options.closed ?? (requestedKind === "closure" ? true : undefined);
  const byId = new Map(thread.allPosts.map((post) => [post.id, post]));
  const referenced = new Set(thread.posts.flatMap((post) => post.inReplyTo));
  const tips = thread.posts.filter((post) => !referenced.has(post.id)).map((post) => post.id);

  let parentIds: string[];
  let defaultParentId: string | undefined;
  if (options.replyTo !== undefined) {
    if (options.replyTo.includes("latest")) {
      if (!thread.posts.length) throw new Error("Thread has no posts to reply to.");
      const latestId = thread.posts.at(-1)!.id;
      parentIds = options.replyTo.map((id) => (id === "latest" ? latestId : id));
    } else {
      parentIds = options.replyTo;
    }
    parentIds = parentIds.map((id) => resolveReplyId(id, thread.allPosts));
  } else if (closed === true) {
    parentIds = tips;
  } else if (thread.posts.length === 0) {
    parentIds = [];
  } else {
    const openingPostId = thread.thread_id ?? thread.posts[0].id;
    parentIds = [openingPostId];
    defaultParentId = openingPostId;
  }

  if (new Set(parentIds).size !== parentIds.length || parentIds.some((id) => !byId.has(id))) throw new Error(`--reply-to must name distinct existing post ids in this Thread. ${REPLY_ID_FORMS}`);
  const parents = parentIds.map((id) => byId.get(id)!);
  if (options.kind === "correction" && (!options.supersedes || !byId.has(options.supersedes))) throw new Error("A correction requires --supersedes <existing post id>.");
  if (options.supersedes && options.kind !== "correction") throw new Error("--supersedes names a post this one replaces, and a post that replaces another is a correction: drop --kind, or use --kind correction.");
  if (requestedKind === "snapshot" && options.map === undefined) {
    throw new Error("A snapshot requires a Map. Add --map <note> naming a pinned Map note; no post written.");
  }
  if (options.map !== undefined) validateThreadMomentMap(options.map);
  const warnings: string[] = [];
  if (options.checkLinks && basename(dirname(thread.path)) !== "_threads") throw new Error("Thread must be an immediate child of _threads/.");
  // The _assets/ rule runs even with --no-check-links: a file that lands later may be missing, never a link.
  const links = checkPostLinks(options.body, thread.path, dirname(dirname(thread.path)), { assetsOnly: !options.checkLinks });
  if (links.refusals.length) {
    throw new Error(`Post not written: ${links.refusals.length === 1 ? "a link into _assets/ isn't" : `${links.refusals.length} links into _assets/ aren't`} a real file in this Thread's _assets/.\n${links.refusals.map((e) => `  - ${e}`).join("\n")}\nCopy the file itself into this Thread's _assets/ (not a link to it) and link it as _assets/<file>. --no-check-links doesn't skip this.`);
  }
  if (options.checkLinks) {
    if (links.errors.length) {
      throw new Error(`Post not written: ${links.errors.length === 1 ? "a link does" : `${links.errors.length} links do`} not resolve.\n${links.errors.map((e) => `  - ${e}`).join("\n")}\nFix the path (it is relative to the post file), remove the link, or pass --no-check-links to post it as written (for a file that lands in the same change or lives on another branch). Map positions are not checked here.`);
    }
    warnings.push(...links.warnings);
  }
  // Local-first exclusive create, not a cross-process lock: check the selected
  // target as late as possible before writing, after all option validation.
  options.verifyTarget?.(thread, parentIds, options.supersedes);
  const id = `msg_${randomUUID()}`;
  const date = new Date().toISOString();
  const stamp = date.replace(/[:.]/g, "-");
  const path = join(thread.path, `${stamp}-${id}.md`);
  const fields = {
    id, date, kind,
    // name and summary first, so `head` shows what the post is before its reference ids (key order is not protocol).
    ...(options.name ? { name: options.name } : {}), ...(options.summary ? { summary: options.summary } : {}),
    ...(options.mark ? { mark: options.mark } : {}),
    ...(closed !== undefined ? { closed } : {}),
    ...(options.parent !== undefined ? { parent: options.parent } : {}),
    ...(options.about !== undefined ? { about: options.about } : {}),
    ...(options.attachedTo ? { attached_to: options.attachedTo } : {}),
    ...(parentIds.length ? { in_reply_to: parentIds.length === 1 ? parentIds[0] : parentIds } : {}),
    ...(parents.length ? { references: references(parents) } : {}),
    ...(options.supersedes ? { supersedes: options.supersedes } : {}),
    ...(options.tags && options.tags.length ? { tags: [...new Set(options.tags)] } : {}),
    ...(to ? { to: to.length === 1 ? to[0] : to } : {}),
    ...(options.author ? { author: options.author } : {}),
    ...(options.writtenBy ? writtenByField(options.writtenBy) : {}),
    ...(options.map !== undefined ? { map: options.map } : {}),
  };
  const content = `---\n${stringify(fields)}---\n\n${options.body.trim()}\n`;
  const parsed = parseThreadPost(content, basename(path));
  if (parsed.status !== "valid") throw new Error(`Generated post failed validation before write: ${parsed.issues.join(", ")}`);
  if (parsed.post.warnings?.length) throw new Error(`Generated post failed validation before write: ${parsed.post.warnings.map((w) => `${w.field}: ${w.warning}`).join(", ")}`);
  writeFileSync(path, content, { flag: "wx", mode: 0o600 });
  if (defaultParentId) options.onDefaultReplyTo?.(defaultParentId);
  return { post: parsed.post, path, warnings };
}

/** What happened to the commit a written post asks for: its sha, or why it was not made. The post is on disk either way. */
export type PostCommit = { committed: true; commit: string } | { committed: false; reason: string; unsigned?: boolean };
export const NOT_IN_GIT_REPOSITORY = "this folder is not in a Git repository";

/**
 * Commit the one post file the CLI just wrote, and nothing else: `git add` of that path, then a pathspec
 * commit, so whatever else is staged (another session's files, this Thread's other posts) stays staged and
 * uncommitted. Uses the repository's own Git identity, never pushes, and never throws: a failed commit
 * returns the reason and leaves the written post in place, unstaged, for the caller to say so.
 */
export function commitPost(postPath: string, message: string): PostCommit {
  const cwd = dirname(postPath);
  const file = basename(postPath);
  const availability = gitAvailability();
  if (availability.state !== "usable") return { committed: false, reason: availability.hint };
  const run = (args: string[]) => spawnSync(gitBinary(), args, { cwd, encoding: "utf8", env: sanitizedGitEnvironment(), timeout: 120_000 });
  const failure = (result: ReturnType<typeof run>) => {
    const text = (result.stderr || result.stdout || result.error?.message || "").trim();
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    return (lines.slice(0, 3).join(" ") || `git exited ${result.status}`).slice(0, 400);
  };
  // Another session's Git call holds .git/index.lock for a moment; wait it out a few times before giving up.
  const retrying = (args: string[]) => {
    let result = run(args);
    for (let attempt = 0; attempt < 4 && result.status !== 0 && /index\.lock/.test(result.stderr ?? ""); attempt++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      result = run(args);
    }
    return result;
  };
  const inside = run(["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0 || inside.stdout.trim() !== "true") return { committed: false, reason: NOT_IN_GIT_REPOSITORY };
  const added = retrying(["add", "--", file]);
  if (added.status !== 0) return { committed: false, reason: failure(added) };
  const committed = retrying([...NEVER_GUESS, "commit", "-q", "-m", message, "--", file]);
  if (committed.status !== 0) {
    run(["rm", "--cached", "-q", "--", file]); // back to untracked, as the post was written
    // Git never guesses a name here: with none set it stops, and the reason is the person's sentence.
    return signingIdentityMissing(cwd) ? { committed: false, unsigned: true, reason: notSigned() } : { committed: false, reason: failure(committed) };
  }
  const head = run(["rev-parse", "HEAD"]);
  return { committed: true, commit: head.status === 0 ? head.stdout.trim() : "" };
}

function cursorPath(thread: LocalThread, reader = PERSON_READER): string {
  const key = createHash("sha256").update(thread.path).digest("hex");
  return join(readerCursorDirectory(reader) ?? join(homedir(), ".ideaspaces", "cursors"), `${key}.json`);
}

export function readCursor(thread: LocalThread, reader = PERSON_READER): Set<string> {
  const path = cursorPath(thread, reader);
  if (existsSync(dirname(path)) && lstatSync(dirname(path)).isSymbolicLink()) throw new Error("Refusing symlink local cursor directory.");
  if (!existsSync(path)) return new Set();
  const data: unknown = JSON.parse(safeFile(path));
  if (!data || typeof data !== "object" || !Array.isArray((data as { seen?: unknown }).seen) ||
    !(data as { seen: unknown[] }).seen.every((id) => typeof id === "string")) throw new Error(`Invalid local Thread cursor: ${path}`);
  return new Set((data as { seen: string[] }).seen);
}

export function acknowledge(thread: LocalThread, posts: readonly { id: string }[], reader = PERSON_READER): void {
  const seen = readCursor(thread, reader);
  for (const post of posts) seen.add(post.id);
  const path = cursorPath(thread, reader);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  if (lstatSync(dirname(path)).isSymbolicLink()) throw new Error("Refusing symlink local cursor directory.");
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify({ seen: [...seen] }), { flag: "wx", mode: 0o600 });
  renameSync(tmp, path);
}

/** Resolve only against the authored commit. Never use HEAD as a fallback. */
function readPinnedThreadFile(repo: string, pin: string, position: string): string {
  if (!SHA.test(pin)) throw new Error("A full 40-character authored commit pin is required.");
  const availability = gitAvailability();
  if (availability.state !== "usable") throw new Error(availability.hint);
  const read = readCheckoutAt(repo, pin, position, MAX_POST);
  if (read.status === "read") {
    if (read.kind !== "file") throw new Error(`${position} is a directory at pin ${pin}, not a post.`);
    return read.content;
  }
  if (read.status === "pin_absent" || read.status === "missing_path") {
    throw new Error(`Authored pin ${pin} does not contain ${position}; refusing working-tree HEAD fallback.`);
  }
  if (read.status === "too_large") throw new Error("Pinned post exceeds the read limit.");
  throw new Error(read.reason || "Pinned file could not be read.");
}

export function readPinnedThreadMember(repo: string, pin: string, position: string): string {
  if (!/^_threads\/[a-z0-9-]+\/[A-Za-z0-9._-]+\.md$/.test(position) || position.includes("..")) throw new Error("Invalid _threads/ Map position.");
  return readPinnedThreadFile(repo, pin, position);
}

export function readPinnedThreadAgreement(repo: string, pin: string, position: string): string {
  if (!/^_threads\/[a-z0-9-]+\/_agent\/agreement\.md$/.test(position)) throw new Error("Invalid pinned Thread Agreement position.");
  return readPinnedThreadFile(repo, pin, position);
}

export function initWorktree(cwd = process.cwd()): string {
  const root = threadBase(cwd);
  const dir = join(root, "_threads");
  if (existsSync(dir)) throw new Error("_threads/ already exists; refusing to replace it.");
  const origin = git(root, ["rev-parse", "--show-toplevel"]);
  // Git prints forward slashes on Windows; the filesystem's realpath uses
  // native separators and may differ in drive-letter case. Canonicalize both
  // sides before deciding whether this Agreement is at the repo root.
  const canonical = (path: string) => {
    const value = realpathSync.native(path);
    return process.platform === "win32" ? value.toLowerCase() : value;
  };
  if (canonical(origin) !== canonical(root)) throw new Error("Run threads init at the repository root Agreement.");
  if (git(root, ["branch", "--list", "threads"])) throw new Error("Local threads branch already exists; refusing to replace it.");
  const ignore = join(root, ".gitignore");
  if (existsSync(ignore) && lstatSync(ignore).isSymbolicLink()) throw new Error("Refusing symlink .gitignore.");
  git(root, ["worktree", "add", "--orphan", "-b", "threads", dir]);
  markPrivateThreadsWorktree(dir);
  const old = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!old.split("\n").includes("/_threads/")) writeFileSync(ignore, `${old}${old && !old.endsWith("\n") ? "\n" : ""}/_threads/\n`);
  return dir;
}

export function pushWorktree(cwd = process.cwd(), remote?: string): string {
  const dir = safeDirectory(threadsDirectory(cwd));
  if (!remote || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(remote)) throw new Error("Pass --remote <team-remote> explicitly; never push private Threads to the default remote.");
  if (git(dir, ["branch", "--show-current"]) !== "threads") throw new Error("_threads/ must be the dedicated threads branch worktree.");
  const url = git(dir, ["remote", "get-url", "--push", remote]);
  if (remote === "origin") throw new Error("Refusing to push private Threads to origin; configure a separate team remote.");
  // A negative GitHub hostname check cannot recognize Enterprise installations
  // on arbitrary domains. Only the known team host (and local file remotes for
  // offline collaboration/tests) is allowed; never guess from a remote's name.
  const scp = /^[^@\s]+@([^:/\s]+):/.exec(url);
  const host = scp?.[1] ?? (url.includes("://") ? new URL(url).hostname : null);
  if (host !== "git.ideaspaces.xyz" && !(url.startsWith("file://") || isAbsolute(url))) {
    throw new Error("Private Threads may push only to git.ideaspaces.xyz or a local file remote; GitHub and unknown hosts are refused.");
  }
  git(dir, ["push", remote, "refs/heads/threads:refs/heads/threads"]);
  return remote;
}

export interface AttachResult {
  thread: LocalThread;
  /** The effective parent before the move, or null when the Thread had none. */
  previous: ThreadParentInfo | null;
  parent: { id: string; slug: string; path: string; name: string; attached_to: string };
  agreementPath: string;
  /** True when the Thread had no Agreement and attach wrote the minimal one `threads new` writes. */
  agreementCreated: boolean;
  post: ThreadPost;
  postPath: string;
  /** Threads whose parent could not be read, so the cycle check could not follow them. */
  cycleCheckSkipped: string[];
}

/** The two writes attach makes. Tests replace them to prove the restore paths; callers never need to. */
export interface AttachWrites {
  appendPost: typeof appendPost;
  /** Replace the Agreement file in full (temp file, then rename). */
  writeAgreement: (path: string, content: string) => void;
}

function writeAgreementFile(path: string, content: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, content, { flag: "wx" });
  renameSync(temporary, path);
}

const FRONTMATTER = /^---\r?\n([\s\S]*?\r?\n)?---(\r?\n|$)/;

/** Set only `attached_to` in an Agreement's frontmatter; every other byte stays as it was. */
function withAttachedTo(content: string, value: string): string {
  const block = FRONTMATTER.exec(content);
  if (!block) return `---\nattached_to: ${value}\n---\n${content}`;
  const body = block[1] ?? "";
  const lines = body.split(/(?<=\n)/);
  const at = lines.findIndex((line) => /^attached_to\s*:/.test(line));
  if (at !== -1) {
    // A folded or block value continues on indented lines; this writer refuses rather than guess.
    if (lines[at + 1] !== undefined && /^[ \t]/.test(lines[at + 1])) {
      throw new Error("The Thread Agreement's attached_to spans several lines; edit it to one line, then attach again.");
    }
    const newline = lines[at].endsWith("\r\n") ? "\r\n" : "\n";
    lines[at] = `attached_to: ${value}${newline}`;
  } else {
    lines.push(`attached_to: ${value}${content.startsWith("---\r\n") ? "\r\n" : "\n"}`);
  }
  const open = content.startsWith("---\r\n") ? "---\r\n" : "---\n";
  const close = `---${block[2]}`;
  return open + lines.join("") + close + content.slice(block[0].length);
}

/**
 * Move a local Thread under another post: append one `reframe` post carrying `parent`, which is
 * the current parent under protocol 0.33.0, and write the same value into the Thread Agreement's
 * `attached_to` for readers before it (the compatibility window). The reframe carries no name or
 * summary, because a reframe's are the Thread's own. The opening post, its origin, is never
 * touched. If the reframe cannot be written, the Agreement is restored, so no post claims a move
 * that did not happen.
 */
export function attachThread(
  dir: string,
  target: string,
  options: { message: string; author?: string; writtenBy?: WrittenBy },
  writes: AttachWrites = { appendPost, writeAgreement: writeAgreementFile },
): AttachResult {
  const thread = loadThread(dir);
  if (thread.writeRefusal) throw new Error(thread.writeRefusal);
  if (thread.closed === true) throw new Error(`Thread ${thread.slug} is closed; a closed Thread is not moved.`);
  if (!thread.posts.length) throw new Error(`Thread ${thread.slug} has no opening post yet; attach after its first post.`);
  if (!options.message.trim()) throw new Error("--message is required: say why the Thread moves.");
  // The reason lands in an immutable post: refuse shell-escaped newlines before anything is written.
  if (!options.message.includes("\n") && (options.message.match(/\\n/g) ?? []).length >= 2) {
    throw new Error("--message contains repeated literal \\n sequences. Pass real newlines (for example Bash $'first\\nsecond'). Nothing changed.");
  }
  const attachment = parseThreadAttachment(target);
  if (!attachment) throw new Error(`Not a post target: ${target}. Use post:msg_…, msg_… or _threads/<thread>/<post>.md.`);
  if (attachment.kind !== "post" && attachment.kind !== "id" && attachment.kind !== "path") {
    throw new Error(`threads attach takes a post target; ${target} is a ${attachment.kind} link. A Thread's Agreement parent is post-only; record other links on a post.`);
  }
  const spaceRoot = spaceForThread(thread.path);
  // Strict: an unreadable sibling could hide the real match, so it refuses rather than guess.
  const siblings = listLocal(spaceRoot);
  const posts = siblings.flatMap((sibling) => sibling.allPosts.map((post) => ({
    path: `_threads/${sibling.slug}/${post.path}`, id: post.id,
  })));
  const resolved = resolveProtocolParent(attachment, [{ root: spaceRoot, pin: "working-tree", posts }]);
  if (resolved.status === "unresolved") throw new Error(`${target} is not a readable post in this Space's Threads; nothing changed.`);
  if (resolved.status === "ambiguous") throw new Error(`${target} names several posts in this Space; use the post's path. Nothing changed.`);
  if (resolved.status !== "resolved") throw new Error(`${target} is not a post edge; nothing changed.`);
  const parentSlug = resolved.parent.path.split("/")[1];
  if (parentSlug === thread.slug) throw new Error(`${target} is a post in ${thread.slug} itself; a Thread cannot be its own parent.`);

  // A post in a descendant Thread would close a cycle. Walk child links from this Thread.
  // An unreadable parent proves no edge, so the check is partial whenever one is skipped:
  // a Thread whose parent cannot be read could hide a real descendant. Callers report the skips.
  const parentOf = new Map<string, string>();
  const cycleCheckSkipped: string[] = [];
  for (const sibling of siblings) {
    if (sibling.slug === thread.slug) continue;
    try {
      const info = resolveThreadParent(sibling.path, siblings);
      if (info?.status === "unknown") cycleCheckSkipped.push(sibling.slug);
      else if (info?.slug) parentOf.set(sibling.slug, info.slug);
    } catch {
      cycleCheckSkipped.push(sibling.slug);
    }
  }
  const descendants = new Set<string>([thread.slug]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [child, parent] of parentOf) {
      if (descendants.has(parent) && !descendants.has(child)) { descendants.add(child); grew = true; }
    }
  }
  if (descendants.has(parentSlug)) {
    throw new Error(`${target} is in ${parentSlug}, which already descends from ${thread.slug}; attaching would make a cycle. Nothing changed.`);
  }

  const previous = resolveThreadParent(thread.path, siblings);
  if (previous?.id === resolved.parent.id) throw new Error(`Thread ${thread.slug} is already attached to ${resolved.parent.id}; nothing changed.`);
  // New authoring uses the Agreement schema's bare forms: a msg_ id, else the post path.
  const value = /^msg_[A-Za-z0-9][A-Za-z0-9_-]*$/.test(resolved.parent.id) ? resolved.parent.id : resolved.parent.path;

  const agentDir = join(thread.path, "_agent");
  const agreementPath = join(agentDir, "agreement.md");
  const before = threadAgreementContent(thread.path);
  const createdDir = !lexists(agentDir);
  const after = before === null ? minimalAgreement(thread.name, value) : withAttachedTo(before, value);
  const check = parseThreadAgreementAttachment(after, `_threads/${thread.slug}/_agent/agreement.md`);
  if (check.status !== "valid" || check.attachment.value !== value) {
    throw new Error(`Could not write a valid attached_to into ${agreementPath}; nothing changed.`);
  }
  if (before !== null) {
    const strip = (content: string) => { const fm = { ...(parseFrontmatter(content) ?? {}) }; delete fm.attached_to; return JSON.stringify(fm); };
    if (strip(before) !== strip(after)) throw new Error(`Writing attached_to would change other fields of ${agreementPath}; nothing changed.`);
  }
  if (createdDir) mkdirSync(agentDir);
  writes.writeAgreement(agreementPath, after);

  const parentThread = siblings.find((sibling) => sibling.slug === parentSlug);
  const parentPost = parentThread?.allPosts.find((post) => post.id === resolved.parent.id);
  const parentName = parentPost?.frontmatter.name ?? resolved.parent.id;
  const previousText = previous ? `${previous.id ?? previous.attached_to}${previous.slug ? ` (${previous.slug})` : ""}` : "none";
  const originText = thread.origin === null ? "none" : attachmentText(thread.origin);
  try {
    // A reframe is the one kind whose name and summary are the Thread's own (protocol 0.33.0), so a move
    // that does not rename carries neither: the body says why. `parent` is what readers on 0.33.0 read;
    // the Agreement's attached_to, written above, is what readers before it read, for the window.
    const { post, path } = writes.appendPost(thread.path, {
      kind: "reframe",
      replyTo: ["latest"],
      author: options.author,
      ...(options.writtenBy ? { writtenBy: options.writtenBy } : {}),
      parent: `post:${value}`,
      body: `Moved this Thread; its name and summary are unchanged.\n\n- Previous parent: ${previousText}\n- New parent: ${resolved.parent.id} · ${parentName} (${resolved.parent.path})\n- Origin, unchanged: ${originText}\n\nWhy: ${options.message.trim()}\n`,
    });
    return {
      thread: loadThread(thread.path), previous,
      parent: { id: resolved.parent.id, slug: parentSlug, path: resolved.parent.path, name: parentName, attached_to: value },
      agreementPath, agreementCreated: before === null, post, postPath: path, cycleCheckSkipped,
    };
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    try {
      if (before === null) rmSync(createdDir ? agentDir : agreementPath, { recursive: true, force: true });
      else writes.writeAgreement(agreementPath, before);
    } catch (restoreError) {
      // Never let a failed restore hide either failure: the Agreement now names a parent no post explains.
      throw new Error(`The reframe post could not be written (${cause}), and restoring ${agreementPath} also failed (${restoreError instanceof Error ? restoreError.message : String(restoreError)}). Its attached_to now says ${value}, with no reframe post: restore the file from Git or run attach again.`);
    }
    throw new Error(`The reframe post could not be written, so the Agreement was restored and the Thread did not move: ${cause}`);
  }
}
