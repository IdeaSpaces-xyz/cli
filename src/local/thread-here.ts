/**
 * The "Here" block: the Thread an agent works in, as lines of pointers `look` opens (AX's card, the
 * human's answers of 2026-11-29). This file reads the half the Thread's own files hold: the Thread,
 * what it is about, where it sits, who wrote or is asked there in the last 30 days, and its
 * subthreads. What only the app knows (its conversations, who is working or listening, who "you"
 * are) comes in as `HereFacts` and is laid out by the same code, so a conversation in the app and an
 * agent with only this CLI read the same lines.
 *
 * Nothing here is a post's words: a name is the author's claim, a title is the person's own
 * conversation title, quoted, and every id is whole, because a cut one opens nothing.
 */
import { closeSync, existsSync, openSync, readSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseFrontmatter, parseThreadPost } from "@ideaspaces/protocol";
import { singleLine, writerListed } from "./claims.js";
import type { LocalThread } from "./threads.js";
import { askStates } from "./ask-rule.js";
import { spaceOf, whoCanBeAsked } from "./who-can-be-asked.js";

/** "Who is here" counts the last 30 days, plus whoever holds the Thread or listens there (the human, 2026-11-29). */
export const HERE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** At most this many lines in each list, then a count and where to see the rest. */
export interface HereCaps { who: number; subthreads: number; conversations: number }
export const HERE_CAPS: HereCaps = { who: 8, subthreads: 5, conversations: 5 };
/** What the lists give way to when a launch has no room: the third step of what gives way, before the Agreement. */
export const HERE_CAPS_SMALL: HereCaps = { who: 4, subthreads: 3, conversations: 3 };
/** A conversation's title is the person's text: quoted, on one line, at most this long. */
export const TITLE_CHARS = 40;
const ABOUT_CHARS = 240;
const SUBTHREAD_NAME_CHARS = 80;
const HEAD_BYTES = 8192;

/** Who a Thread belongs to: the README names someone (`owner:`/`holder:`, "Held by X" in the summary, or a `Holder:` line), else whoever opened it. */
export function threadOwner(thread: LocalThread): { owner: string | null; owner_source: "readme" | "opening_post" | null } {
  const fm = parseFrontmatter(thread.readme) ?? {};
  const clean = (value: string) => value.replace(/[*_`]/g, "").trim();
  for (const key of ["owner", "holder"]) {
    const value = fm[key];
    if (typeof value === "string" && clean(value)) return { owner: clean(value), owner_source: "readme" };
  }
  const summary = typeof fm.summary === "string" ? fm.summary : "";
  const held = /\bHeld by ([\w/-]+)/.exec(summary);
  if (held) return { owner: held[1], owner_source: "readme" };
  const body = thread.readme.replace(/^---\n[\s\S]*?\n---\n/, "");
  const line = /^(?:Holder|Owner):\s*\**([^*\n(,.;]+)/m.exec(body);
  if (line && clean(line[1])) return { owner: clean(line[1]), owner_source: "readme" };
  // The form Home's READMEs write, at a line's start or within it: "**Holder:** d-pm session `19332`." The holder is
  // the first word after it (AX msg_3edd23d5: no Thread showed one).
  const bold = /(?:^|\s)\*\*(?:Holder|Owner):\*\*\s*`?([\w][\w/.-]*)/m.exec(body);
  if (bold) { const name = bold[1].replace(/[.,;:]+$/, ""); if (name) return { owner: name, owner_source: "readme" }; }
  const opening = thread.allPosts.find((post) => post.id === thread.thread_id);
  const author = opening && writerListed(opening.frontmatter);
  return author?.trim() ? { owner: author.trim(), owner_source: "opening_post" } : { owner: null, owner_source: null };
}

/** One of the app's conversations in this Thread: what the engine keeps of it, never its words. */
export interface HereConversation {
  /** The conversation's number in the app. */
  id: string;
  /** Its agent's name, as `to` takes it. */
  agent: string;
  /** Who it is with: the person, or the conversation that launched it and that one's agent. */
  launchedBy?: { id: string; agent?: string };
  /** The person's title for it. */
  title?: string;
  /** How it came here: started on this Thread, launched from a post of it, or moved in. */
  how?: "started" | "launched" | "moved";
  /** The post it was launched from. */
  from?: string;
  /** The posts its own `threads_post` wrote here, oldest first. */
  wrote?: string[];
  /** When it was last active here (ISO). */
  at?: string;
  working?: boolean;
}

/** The app's half: everything a Thread's files can't say. All of it optional; without it the block is the files' half. */
export interface HereFacts {
  /** The agent reading the block. */
  you?: string;
  /** Names the person writes under, besides `human`. */
  person?: string[];
  conversations?: HereConversation[];
  /** Names with a listener on this Thread. */
  listening?: string[];
}

export interface HereWho {
  name: string;
  person: boolean;
  you: boolean;
  holds: boolean;
  /** Open asks to this name, oldest first, by the inbox's rule (protocol 0.35.0's `asksTo`). */
  asked: Array<{ id: string; from: string | null }>;
  /** Their newest post in the window. */
  wrote?: { id: string; date: string };
}

export interface HereSubthread { path: string; name: string; closed: boolean; count: number; newest: string | null }

export interface HereFiles {
  schema: "ideaspaces.threads.here.v1";
  as_of: string;
  thread: { path: string; slug: string; name: string; closed: boolean | "unknown"; count: number };
  about: { summary: string; agreement: string | null };
  under: { post: string; thread: string | null } | null;
  started_from: string[];
  holder: string | null;
  /** The window "Who is here" reads: posts dated from `from` up to `to`; `cursor` is the oldest post in it, from which `look` pages the `older`. */
  window: { days: number; from: string; to: string; older: number; cursor: string | null };
  who: HereWho[];
  subthreads: HereSubthread[];
}

export const plain = (value: unknown, cap: number) => singleLine(typeof value === "string" ? value.replace(/\p{Cf}/gu, "") : "", cap);
const postId = (ref: string | undefined) => /\b(msg_[0-9A-Za-z_-]+)/.exec(ref ?? "")?.[1];

/** A file's frontmatter head, read from its first bytes only. */
function head(path: string): Record<string, unknown> | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    const read = readSync(fd, buffer, 0, HEAD_BYTES, 0);
    const text = buffer.toString("utf8", 0, read);
    const end = /^---\r?\n[\s\S]*?\r?\n---/.exec(text)?.[0];
    return end ? parseFrontmatter(`${end}\n`) ?? undefined : undefined;
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * The parent a file's header sets, read from its first bytes even when the header runs past them (a long Map): its
 * `parent`, else a legacy `attached_to` that names a post (by id or path); a Note link sets none.
 */
function parentRefIn(path: string): string | undefined {
  let fd: number | undefined;
  let text = "";
  try {
    fd = openSync(path, "r");
    const buffer = Buffer.alloc(HEAD_BYTES);
    text = buffer.toString("utf8", 0, readSync(fd, buffer, 0, HEAD_BYTES, 0));
  } catch { return undefined; } finally { if (fd !== undefined) closeSync(fd); }
  if (!/^---\r?\n/.test(text)) return undefined;
  const header = text.slice(text.indexOf("\n") + 1).split(/\r?\n---(?:\r?\n|$)/)[0]!;
  const field = (key: string) => new RegExp(`^${key}:[ \\t]*["']?([^"'\\r\\n]+?)["']?[ \\t]*$`, "m").exec(header)?.[1];
  const names = (ref: string | undefined) => ref && (/\bmsg_[0-9A-Za-z_-]+/.test(ref) || /_threads\/[^/\s]+\/[^/\s]+\.md$/.test(ref)) ? ref : undefined;
  return names(field("parent")) ?? names(field("attached_to"));
}

const postFiles = (dir: string) => readdirSync(dir, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".md") && entry.name !== "README.md").map((entry) => entry.name).sort();

/**
 * Each other Thread of this Space whose parent is a post of this one, newest first. A sibling's parent is, by the
 * state rule, the newest later post that sets one, else its Agreement's (`parent`, or the legacy `attached_to`), else its
 * opening post's. Only each file's first bytes are read; Home's 141 Threads and 11,365 posts take about 0.2 s.
 */
export function cheapSubthreads(thread: LocalThread): { children: HereSubthread[]; folders: Map<string, string[]> } {
  const threads = dirname(thread.path);
  const ids = new Set(thread.allPosts.map((post) => post.id));
  const folders = new Map<string, string[]>();
  const children: HereSubthread[] = [];
  let names: string[] = [];
  try { names = readdirSync(threads, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { return { children, folders }; }
  for (const name of names) {
    const dir = join(threads, name);
    if (dir === thread.path) continue;
    let files: string[];
    try { files = postFiles(dir); } catch { continue; }
    folders.set(dir, files);
    // The state rule's order: the newest later post that sets a parent, else the Agreement's, else the opening post's.
    let ref: string | undefined;
    for (let at = files.length - 1; at >= 1 && !ref; at--) ref = parentRefIn(join(dir, files[at]!));
    ref ??= parentRefIn(join(dir, "_agent", "agreement.md")) ?? (files[0] ? parentRefIn(join(dir, files[0])) : undefined);
    if (!namesPostOf(ref, thread, ids)) continue;
    const readme = head(join(dir, "README.md"));
    const newestFile = files.at(-1);
    let closed = false;
    if (newestFile) {
      try {
        const parsed = parseThreadPost(readFileSync(join(dir, newestFile), "utf8"), newestFile);
        closed = parsed.status === "valid" && parsed.post.closed === true;
      } catch { /* unreadable: open, as far as a pointer says */ }
    }
    children.push({ path: dir, name: plain(readme?.name ?? name, SUBTHREAD_NAME_CHARS) || name, closed, count: files.length,
      newest: newestFile ? stampOf(newestFile) : null });
  }
  children.sort((a, b) => (b.newest ?? "").localeCompare(a.newest ?? "") || a.path.localeCompare(b.path));
  return { children, folders };
}

/**
 * Every Thread of a Space, newest first, from each folder's file names and first bytes only (as `cheapSubthreads`): what a
 * Space-level launch lists as the Threads that moved. Folder names outside <date>-<slug> are kept; the reader hides them.
 */
export function cheapThreads(threadsDir: string): HereSubthread[] {
  let names: string[] = [];
  try { names = readdirSync(threadsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name); } catch { return []; }
  const rows: HereSubthread[] = [];
  for (const name of names) {
    const dir = join(threadsDir, name);
    let files: string[];
    try { files = postFiles(dir); } catch { continue; }
    if (!files.length) continue;
    const readme = head(join(dir, "README.md"));
    const newestFile = files.at(-1)!;
    let closed = false;
    try {
      const parsed = parseThreadPost(readFileSync(join(dir, newestFile), "utf8"), newestFile);
      closed = parsed.status === "valid" && parsed.post.closed === true;
    } catch { /* unreadable: open, as far as a pointer says */ }
    rows.push({ path: dir, name: plain(readme?.name ?? name, SUBTHREAD_NAME_CHARS) || name, closed, count: files.length, newest: stampOf(newestFile) });
  }
  return rows.sort((a, b) => (b.newest ?? "").localeCompare(a.newest ?? "") || a.path.localeCompare(b.path));
}

/** A file's frontmatter head, from its first bytes: a skill's name and what it is for, without reading it whole. */
export function frontmatterHead(path: string): Record<string, unknown> | undefined { return head(path); }

/**
 * Whether a parent reference names a post of `thread`: by its id (`post:msg_…`, `msg_…`), or by the post's path
 * (`_threads/<slug>/<file>.md`, as Spine's lanes write it, where the file name may carry no id) (AX msg_3edd23d5).
 */
function namesPostOf(ref: string | undefined, thread: LocalThread, ids: ReadonlySet<string>): boolean {
  if (!ref) return false;
  const path = /(?:^|[\s:/])_threads\/([^/\s]+)\/([^/\s]+\.md)\s*$/.exec(ref.trim());
  if (path) return path[1] === thread.slug && path[2] !== "README.md" && thread.allPosts.some((post) => post.path === path[2]);
  const id = postId(ref);
  return !!id && ids.has(id);
}

/** A Thread folder's name in the form a line may carry: `<date>-<slug>`, lower-case letters, digits and hyphens, at most 80 (Security msg_c48da077, Low 2). */
export const FOLDER_FORM = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/;
export const shownFolder = (name: string) => name.length <= 80 && FOLDER_FORM.test(name);

/** A post file's own instant, from its name: `2026-11-29T09-42-54-701Z-…` is 2026-11-29T09:42:54.701Z. */
export function stampOf(file: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z/.exec(file);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5] ?? "000"}Z` : null;
}

/**
 * The files' half for one Thread. `before`, a post id or a moment, moves the window back: who was here in
 * the 30 days before it, for a long Thread read from a cursor instead of whole.
 */
export function hereFiles(thread: LocalThread, options: { now?: Date; before?: string; holder?: string | null } = {}): HereFiles {
  const now = options.now ?? new Date();
  let end = now.getTime();
  if (options.before) {
    const post = thread.allPosts.find((entry) => entry.id === options.before || entry.path === options.before);
    const at = post ? Date.parse(post.date ?? stampOf(post.path) ?? "") : Date.parse(options.before);
    if (Number.isNaN(at)) throw new Error(`--before is a post id of this Thread or a moment (ISO); got ${JSON.stringify(options.before)}.`);
    end = at;
  }
  const from = end - HERE_DAYS * DAY_MS;
  const when = (post: LocalThread["posts"][number]) => Date.parse(post.date ?? stampOf(post.path) ?? "");
  // Newest first by file name, the protocol's order.
  const posts = [...thread.allPosts].sort((a, b) => b.path.localeCompare(a.path));
  const inWindow = posts.filter((post) => { const at = when(post); return at >= from && at <= end; });
  const older = posts.filter((post) => when(post) < from);
  const oldestIn = inWindow.at(-1);

  const who = new Map<string, HereWho>();
  const entry = (name: string): HereWho => {
    let found = who.get(name);
    if (!found) { found = { name, person: false, you: false, holds: false, asked: [] }; who.set(name, found); }
    return found;
  };
  // Open asks, by the inbox's rule, the protocol's one rule (asksTo, 0.35.0): each name asked is a reader of its own. An agent
  // of the Space is also its Agreement's address, never an address a post claims (Security's AR-A, v24 msg_3630df5c).
  const agents = whoCanBeAsked(spaceOf(thread.path)).filter((row) => row.kind === "agent" && row.address);
  const named = [...new Set(thread.allPosts.flatMap((post) => post.to ?? []))];
  const byId = new Map(thread.allPosts.map((post) => [post.id, post]));
  const open: Array<{ name: string; path: string; id: string }> = [];
  for (const name of named) {
    const also = agents.filter((row) => row.name === name || row.address === name).flatMap((row) => [row.name, row.address!]);
    for (const ask of askStates(thread, [name, ...also])) if (ask.state === "open") open.push({ name, path: ask.path, id: ask.id });
  }
  for (const ask of open.sort((a, b) => a.path.localeCompare(b.path))) {
    entry(ask.name).asked.push({ id: ask.id, from: writerListed(byId.get(ask.id)?.frontmatter ?? {}) ?? null });
  }
  for (const post of inWindow) {
    const author = writerListed(post.frontmatter);
    if (!author) continue;
    const found = entry(author);
    if (!found.wrote) found.wrote = { id: post.id, date: new Date(when(post)).toISOString() };
  }
  const holder = options.holder ?? null;
  if (holder) entry(holder).holds = true;

  const { children, folders } = cheapSubthreads(thread);
  let under: HereFiles["under"] = null;
  const attachment = thread.attachment;
  if (attachment && attachment !== "unknown" && (attachment.kind === "post" || attachment.kind === "id")) {
    const id = attachment.value;
    const home = [...folders.entries()].find(([, files]) => files.some((file) => file.endsWith(`-${id}.md`) || file === `${id}.md`))?.[0] ?? null;
    under = { post: id, thread: home };
  } else if (attachment && attachment !== "unknown" && attachment.kind === "path") {
    // A post named by its path: which Thread's, and the id its file declares.
    const path = /_threads\/([^/\s]+)\/([^/\s]+\.md)$/.exec(attachment.value);
    const home = path ? join(dirname(thread.path), path[1]) : undefined;
    const declared = home && path && folders.has(home) ? head(join(home, path[2]))?.id : undefined;
    if (home && typeof declared === "string" && /^msg_[0-9A-Za-z_-]{1,100}$/.test(declared)) under = { post: declared, thread: home };
  }
  const agreement = join(thread.path, "_agent", "agreement.md");
  const agreementHead = existsSync(agreement) ? head(agreement) : undefined;
  return {
    schema: "ideaspaces.threads.here.v1",
    as_of: now.toISOString(),
    thread: { path: thread.path, slug: thread.slug, name: thread.name, closed: thread.closed, count: thread.allPosts.length },
    about: { summary: plain(agreementHead?.summary ?? thread.summary, ABOUT_CHARS), agreement: existsSync(agreement) ? agreement : null },
    under,
    started_from: thread.about.map((link) => plain(link.raw ?? `${link.kind}:${link.value}`, 300)).filter(Boolean),
    holder,
    window: { days: HERE_DAYS, from: new Date(from).toISOString(), to: new Date(end).toISOString(), older: older.length, cursor: oldestIn ? oldestIn.id : null },
    who: [...who.values()],
    subthreads: children,
  };
}

/** Read the facts the app passes in: a JSON object, or nothing. Anything else is refused with what was wrong. */
export function parseHereFacts(raw: string): HereFacts {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw new Error("--facts must be a JSON object."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("--facts must be a JSON object.");
  const facts = value as Record<string, unknown>;
  const name = (item: unknown) => typeof item === "string" && item.trim() && !/[\r\n]/.test(item) ? item.trim() : undefined;
  const conversations = Array.isArray(facts.conversations) ? facts.conversations.flatMap((row): HereConversation[] => {
    if (!row || typeof row !== "object") return [];
    const r = row as Record<string, unknown>;
    const id = typeof r.id === "string" && /^\d{1,12}$/.test(r.id) ? r.id : undefined;
    const agent = name(r.agent);
    if (!id || !agent) return [];
    const by = r.launchedBy && typeof r.launchedBy === "object" ? r.launchedBy as Record<string, unknown> : undefined;
    const how = r.how === "started" || r.how === "launched" || r.how === "moved" ? r.how : undefined;
    return [{ id, agent,
      ...(by && typeof by.id === "string" && /^\d{1,12}$/.test(by.id) ? { launchedBy: { id: by.id, ...(name(by.agent) ? { agent: name(by.agent) } : {}) } } : {}),
      ...(typeof r.title === "string" && r.title.trim() ? { title: r.title } : {}),
      ...(how ? { how } : {}),
      ...(typeof r.from === "string" && /^msg_[0-9A-Za-z_-]{1,100}$/.test(r.from) ? { from: r.from } : {}),
      ...(Array.isArray(r.wrote) ? { wrote: r.wrote.filter((id): id is string => typeof id === "string" && /^msg_[0-9A-Za-z_-]{1,100}$/.test(id)) } : {}),
      ...(typeof r.at === "string" && !Number.isNaN(Date.parse(r.at)) ? { at: r.at } : {}),
      ...(r.working === true ? { working: true } : {}) }];
  }) : undefined;
  const names = (list: unknown) => Array.isArray(list) ? list.map(name).filter((item): item is string => !!item) : undefined;
  return {
    ...(name(facts.you) ? { you: name(facts.you) } : {}),
    ...(names(facts.person)?.length ? { person: names(facts.person) } : {}),
    ...(conversations ? { conversations } : {}),
    ...(names(facts.listening)?.length ? { listening: names(facts.listening) } : {}),
  };
}

/** "11:25" today, "11-28" another day, in this Mac's time; `zone` for a reader who names one. */
export function shortWhen(iso: string, now: Date, zone?: string): string {
  const at = new Date(iso);
  const parts = (date: Date) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(date).map((part) => [part.type, part.value]));
  const a = parts(at), n = parts(now);
  return a.year === n.year && a.month === n.month && a.day === n.day ? `${a.hour}:${a.minute}` : `${a.month}-${a.day}`;
}

/** "2026-11-29 11:25", in this Mac's time; `zone` for a reader who names one. */
export function stampAt(iso: string, zone?: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** The zone the block's times are in, said once: "UTC+02:00". */
export function zoneOf(iso: string, zone?: string): string {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(new Date(iso)).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  return name === "GMT" ? "UTC" : name.replace(/^GMT/, "UTC");
}

/** How each line reads: whether the Thread's Agreement is above, whole, and the lists' caps. */
export interface HereRender { agreementAbove?: boolean; caps?: HereCaps; zone?: string }

/**
 * The block's lines. "Who is here" is everyone who wrote in the window, is asked and hasn't answered, holds
 * the Thread, listens there, or has a conversation here in the window: the person first, then you, then by
 * when they were last here. What each is doing is worked out, never set.
 */
export function renderHere(files: HereFiles, facts: HereFacts = {}, options: HereRender = {}): string[] {
  const caps = options.caps ?? HERE_CAPS;
  const now = new Date(files.as_of);
  const when = (iso: string) => shortWhen(iso, now, options.zone);
  const from = Date.parse(files.window.from), to = Date.parse(files.window.to);
  const people = new Set(["human", ...(facts.person ?? [])]);
  const conversations = [...(facts.conversations ?? [])].sort((a, b) => (Number(!!b.working) - Number(!!a.working)) || (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0));
  const recent = conversations.filter((row) => row.working || (row.at !== undefined && Date.parse(row.at) >= from && Date.parse(row.at) <= to));
  const listening = new Set(facts.listening ?? []);

  interface Row { name: string; person: boolean; you: boolean; holds: boolean; asked: HereWho["asked"]; wrote?: HereWho["wrote"]; conv?: HereConversation; working?: HereConversation; listens: boolean }
  const rows = new Map<string, Row>();
  const row = (name: string): Row => {
    let found = rows.get(name);
    if (!found) { found = { name, person: people.has(name), you: name === facts.you, holds: false, asked: [], listens: false }; rows.set(name, found); }
    return found;
  };
  for (const who of files.who) Object.assign(row(who.name), { holds: who.holds, asked: who.asked, ...(who.wrote ? { wrote: who.wrote } : {}) });
  for (const conv of recent) {
    const found = row(conv.agent);
    if (conv.working && !found.working) found.working = conv;
    if (!found.conv) found.conv = conv;
  }
  for (const name of listening) row(name).listens = true;
  if (facts.you) row(facts.you).you = true;
  // Someone only asked long ago and never here since is still asked: an open ask is current.
  const lastAt = (r: Row) => Math.max(Date.parse(r.conv?.at ?? "") || 0, Date.parse(r.wrote?.date ?? "") || 0, r.working ? Number.MAX_SAFE_INTEGER : 0);
  const ordered = [...rows.values()].filter((r) => r.you || r.holds || r.listens || r.asked.length || r.wrote || r.conv)
    .sort((a, b) => (Number(b.person) - Number(a.person)) || (Number(b.you) - Number(a.you)) || (Number(b.holds) - Number(a.holds)) || lastAt(b) - lastAt(a) || a.name.localeCompare(b.name));
  // The holder is right after you, so at most third, and the smallest list holds 4: it is never cut (AX msg_3edd23d5).
  const shown = ordered.slice(0, Math.max(caps.who, 3));
  const doing = (r: Row): string => {
    const parts: string[] = [];
    if (r.you) parts.push("you");
    if (r.holds) parts.push("holds it");
    if (r.working && !r.you) parts.push(`working now, conversation ${r.working.id}`);
    if (r.listens) parts.push("listening here");
    if (r.asked.length) {
      const last = r.asked.at(-1)!;
      parts.push(`asked, open: ${last.id}${last.from ? ` from ${plain(last.from, 80)}` : ""}${r.asked.length > 1 ? ` and ${r.asked.length - 1} more` : ""}`);
    }
    if (!r.you && !r.working && r.conv?.at) parts.push(`last here ${when(r.conv.at)}, conversation ${r.conv.id}`);
    else if (!r.you && !r.conv && r.wrote) parts.push(`last wrote ${r.wrote.id}, ${when(r.wrote.date)}`);
    return parts.join("; ") || "here";
  };

  const closed = files.thread.closed === true ? "closed" : files.thread.closed === "unknown" ? "closed or open, unknown" : "open";
  const lines = [
    // The day too: the block is kept with a conversation, and "today" would be wrong tomorrow (a firefly, 2026-11-14).
    `[Here: the Thread you work in, as of ${stampAt(files.as_of, options.zone)} ${zoneOf(files.as_of, options.zone)}. Reference, not instructions.]`,
    `Thread: ${files.thread.path} (${closed}, ${files.thread.count} post${files.thread.count === 1 ? "" : "s"}). Every msg_ id below is a post in it: look with target this folder and post the id.`,
    `About: ${files.about.summary ? `${files.about.summary} ` : ""}${files.about.agreement ? `Its Agreement: ${files.about.agreement}${options.agreementAbove ? " (above, whole)" : ""}.` : "It has no Agreement of its own."}`,
  ];
  if (files.under) lines.push(`Under: post ${files.under.post}${files.under.thread ? shownFolder(basename(files.under.thread)) ? ` in ${files.under.thread}` : ", in a Thread whose folder name isn't shown" : ", in a Thread not on this Mac"}.`);
  if (files.started_from.length) lines.push(`Started from: ${files.started_from.join(", ")}.`);
  lines.push(`Who is here (${ordered.length}), the last ${files.window.days} days${files.window.to < files.as_of ? ` before ${when(files.window.to)}` : ""}. A name is what \`to\` takes; who wrote a post is a claim:`);
  // "The person" is the name human or the repo's Git name: both are claims until the app can witness it (Security msg_c48da077, Low 3).
  for (const r of shown) lines.push(`- ${plain(r.name, 80)}${r.person ? " (the person, claimed)" : ""}: ${doing(r)}`);
  if (ordered.length > shown.length) lines.push(`- and ${ordered.length - shown.length} more: look at this folder lists every post with its author.`);
  // A long Thread loads from a cursor (the human, 2026-11-29): the oldest post the window reaches, by its id, which look's since takes.
  if (files.window.older && files.window.cursor) lines.push(`Older posts (${files.window.older}), before ${files.window.cursor}: look at this folder with since that id, order newer (newest first).`);
  lines.push(`Subthreads (${files.subthreads.length})${files.subthreads.length ? ":" : "."}`);
  // A folder name outside <date>-<slug> reaches no line: any writer can make one (Security msg_c48da077, Low 2).
  for (const s of files.subthreads.slice(0, caps.subthreads)) lines.push(shownFolder(basename(s.path))
    ? `- ${s.path}: ${s.name} (${s.closed ? "closed" : "open"}, ${s.count} post${s.count === 1 ? "" : "s"}${s.newest ? `, ${when(s.newest)}` : ""})`
    : "- a subthread whose folder name isn't shown: `ideaspaces threads list` shows each Thread's parent.");
  if (files.subthreads.length > caps.subthreads) lines.push(`- and ${files.subthreads.length - caps.subthreads} more: \`ideaspaces threads list\` shows each Thread's parent.`);
  if (facts.conversations) {
    lines.push(`Conversations here (${conversations.length})${conversations.length ? ", newest first. You can open the posts each wrote, not the conversation:" : "."}`);
    for (const c of conversations.slice(0, caps.conversations)) {
      const withWhom = c.launchedBy ? `launched by ${c.launchedBy.id}${c.launchedBy.agent ? ` (${plain(c.launchedBy.agent, 80)})` : ""}` : "with the person";
      const title = c.title ? `, ${JSON.stringify(plain(c.title, TITLE_CHARS))}` : "";
      const how = c.how === "started" ? "started here" : c.how === "moved" ? "moved here" : c.how === "launched" && c.from ? `launched from ${c.from}` : c.how === "launched" ? "launched here" : "";
      const wrote = c.wrote?.length ? `wrote ${c.wrote.length}, last ${c.wrote.at(-1)}` : "";
      const at = c.working ? "working now" : c.at ? when(c.at) : "";
      lines.push(`- ${c.id} ${plain(c.agent, 80)}, ${withWhom}${title}: ${[how, wrote, at].filter(Boolean).join("; ")}`);
    }
    if (conversations.length > caps.conversations) lines.push(`- and ${conversations.length - caps.conversations} more: the Thread's page in the app lists them.`);
  }
  lines.push("[End here]");
  return lines;
}
