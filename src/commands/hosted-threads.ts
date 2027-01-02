/**
 * Hosted Threads (`x_<id>`) and Vaults over /api/v1/threads and /api/v1/vaults.
 *
 * Ported from Idea Explorer's own hosted Thread client rather than rewritten, so a host
 * that swaps its transport for this CLI reads the same shapes:
 *   - the failure states and the HTTP status that names each;
 *   - response validation (a malformed answer is invalid_response, never a partial page);
 *   - opaque cursors bound to the service and Thread, by kind: `older` pages back with
 *     before_seq; `follow` reads forward with after_seq and, once a page is drained,
 *     advances to the pre-read head, because corrections and marks consume seq but are
 *     folded out of the page; `list` wraps the service's own cursor;
 *   - a post is one Note built once; a POST is never retried, and an exact resend with
 *     the same --post-id is what the service accepts after an ambiguous failure.
 *
 * Who wrote a post and when come from the service's record (principal, actor, surface,
 * received_at), never from the Note's own `author:` or `date:` frontmatter.
 * One deliberate difference from that client: a cursor is bound to the service origin, not to
 * a person id, because a host-run CLI is handed a token and no person identifier.
 * A cursor is never authority; the service checks access on every read.
 */

import { randomUUID } from "node:crypto";
import { hostedWrittenBy } from "../local/who-is-writing.js";
import { HOSTED_THREAD_ID, parseMap, parseThreadPost } from "@ideaspaces/protocol";
import { stringify } from "yaml";
import { loadLocalThreadMap } from "../local/thread-map-member.js";
import { validateTags, validateThreadMomentMap } from "../local/threads.js";
import {
  ackHostedThread, addHostedThreadMembers, ApiStatusError, appendHostedThreadPost, deriveWebBase, fetchHostedThread,
  fetchHostedThreadPosts, fetchVaults, listHostedThreads, NetworkError, openHostedThread, removeHostedThreadMember,
  UnauthorizedError, type ApiConfig,
} from "../auth/api.js";
import { indentedText, namesNoWriter, POST_TEXT_NOTE } from "../local/claims.js";
import { nameTheySet } from "../local/who-can-be-asked.js";
import { posesAsSomeone, writtenBy } from "../local/writer-identity.js";
import { hostedRepoTarget, repoAddress } from "../local/plain.js";
import { HostAuthRefusal, hostedConfig, isHostAuth, type HostedConfig } from "../auth/credentials.js";
import type { Output } from "../output.js";
import { outOfDateMessage } from "../update-check.js";
import { NODE_ID } from "./thread-flags.js";

const POST_ID = /^msg_[a-zA-Z0-9_-]{1,60}$/;
const MAX_NOTE_BYTES = 32 * 1024; // the service refuses a larger Note (413)

export type HostedFailure = "signed_out" | "expired" | "forbidden" | "not_found" | "offline" | "rate_limited" | "conflict" | "invalid_request" | "invalid_response" | "unavailable";

type Subject = "thread" | "vaults" | "repo";

/** The same states for a read of a repo: nothing here is about a reply. */
function repoMessages(state: HostedFailure, signIn: string): string {
  switch (state) {
    case "signed_out": return `Not signed in to IdeaSpaces. ${signIn} to read what is on it.`;
    case "expired": return `IdeaSpaces refused this sign-in (401). ${signIn} again.`;
    case "forbidden": case "not_found": return "There is nothing there that this sign-in can read.";
    case "offline": return "IdeaSpaces could not be reached. Check your connection and try again.";
    case "rate_limited": return "IdeaSpaces is busy. Wait, then try again.";
    case "conflict": case "invalid_request": return "IdeaSpaces couldn't take that address.";
    case "invalid_response": return "IdeaSpaces returned an answer this CLI can't read. Try again, or update the ideaspaces CLI.";
    case "unavailable": return "IdeaSpaces is unavailable. Try again later.";
  }
}

function messages(state: HostedFailure, subject: Subject): string {
  const host = isHostAuth();
  const signIn = host ? "Sign in under Account settings in Idea Explorer" : "Run `ideaspaces login`";
  if (subject === "repo") return repoMessages(state, signIn);
  const thread = subject === "thread";
  switch (state) {
    case "signed_out": return `Not signed in to IdeaSpaces. ${signIn} to ${thread ? "read or reply to hosted Threads" : "list your Vaults"}.`;
    case "expired": return host
      ? "The app's IdeaSpaces sign-in was refused (401). Sign in again under Account settings in Idea Explorer; keep your reply draft."
      : "Your IdeaSpaces sign-in expired or was revoked (401). Run `ideaspaces login` again; keep your reply draft.";
    case "forbidden": return thread ? "You do not have access to this Thread or action." : "My Vaults is for a person's own sign-in; this credential was refused (403).";
    case "not_found": return "This hosted Thread could not be found, or this sign-in has no access to it (the service answers 404 for both).";
    case "offline": return "IdeaSpaces could not be reached. Check your connection and retry; keep the same reply id.";
    case "rate_limited": return "IdeaSpaces is busy. Wait before retrying; keep the same reply id.";
    case "conflict": return "This post id conflicts with stored text, or the Thread is closed. An exact resend (including close confirmation) needs the same --post-id and --message. Read the Thread to check its state; closed Threads cannot be reopened.";
    case "invalid_request": return thread
      ? "The Thread request is invalid. Use a cursor from this command for this Thread, and a reply with an explicit parent."
      : "The Vaults request is invalid.";
    case "invalid_response": return `IdeaSpaces returned an unreadable ${thread ? "Thread" : "Vaults"} response. Retry, or update the ideaspaces CLI.`;
    case "unavailable": return "IdeaSpaces is unavailable. Try again later; keep the same reply id.";
  }
}

export class HostedError extends Error {
  /** `settled`: the service refused and stored nothing, so there is no post to resend. */
  constructor(readonly state: HostedFailure, message?: string, readonly retryAfterMs?: number, readonly settled = false) {
    super(message ?? state);
    this.name = "HostedError";
  }
}

function tryAgain(ms: number | undefined): string {
  if (ms === undefined) return "Try again later.";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes <= 1) return "Try again in a minute.";
  if (minutes < 120) return `Try again in ${minutes} minutes.`;
  return `Try again in about ${Math.round(minutes / 60)} hours.`;
}

const FIRST_CONTACT = "This person is new to you, so your first message is a knock";

/**
 * The service's refusals of a first contact and of a held knock, in words that say what happened
 * and what to do. Each stored nothing. Matched on the service's own detail; one this CLI doesn't
 * know still reaches the reader, as "Service: ...".
 */
const REFUSALS: ReadonlyArray<[RegExp, (match: RegExpExecArray, retryAfterMs?: number) => string]> = [
  [/^Knock first/, () => "One of these people is new to you, and someone new can't join a Thread with others. Nothing was sent. Reach them on their own with `ideaspaces threads send @handle`, which sends a knock."],
  [/^This person answered your knock/, () => "This person answered your knock, so you can't knock on them again. Nothing was sent."],
  [/^A knock takes no posts until it is answered/, () => "Neither side can post in a knock until it's let in. The person knocked on answers on the web. Nothing was posted."],
  [/^This knock lapsed/, () => "This knock lapsed without an answer, so it takes no more posts. Whoever knocked can knock again. Nothing was posted."],
  [/^A knock's name is set by the server/, () => "The service names a knock, so it can't be renamed. Nothing was posted."],
  [/^Opening msg_ id already used with different input/, () => "This --post-id was already used with different text or a different person. Nothing was sent. To send something new, leave out --post-id. To resend, repeat the first command exactly."],
  [/^A first contact carries no agents/, () => `${FIRST_CONTACT}, and a knock can't bring agents. Nothing was sent. Resend without them.`],
  [/^A first contact is text only/, () => `${FIRST_CONTACT}, and a knock is text only. Nothing was sent. Resend without --map.`],
  [/^A knock needs a message of 1 to (\d+) characters/, (m) => `${FIRST_CONTACT}, which holds 1 to ${Number(m[1]).toLocaleString("en-US")} characters. Nothing was sent. Shorten --message and resend.`],
  [/^Recipient handle not found/, () => "Nobody has that @handle. Check the spelling and resend. Nothing was sent."],
  [/^Cannot address yourself/, () => "You can't name yourself as a recipient. Nothing was sent. Leave yourself out, or leave out --recipients for a Thread of your own."],
  [/^invalid_to$/, () => "IdeaSpaces refused who this post asks. Nothing was sent. Name each by address, @handle or agent:n_…, at most 20."],
  [/^Knock budget exhausted/, (_, wait) => `You've reached the limit on reaching new people for now. Nothing was sent. ${tryAgain(wait)}`],
  [/^Invitation budget exhausted/, (_, wait) => `You've reached the limit on inviting new people for now. Nothing was sent. ${tryAgain(wait)} If this Thread names many email addresses, name fewer: a list over the limit never fits.`],
  [/^This person takes no more knocks for now/, (_, wait) => `This person isn't taking more knocks for now. Nothing was sent. ${tryAgain(wait)}`],
];

const SERVICE_DETAIL: ReadonlySet<HostedFailure> = new Set(["invalid_request", "conflict", "rate_limited", "forbidden"]);

function serviceDetail(body: string): string {
  try {
    const detail = JSON.parse(body).detail;
    return typeof detail === "string" ? detail.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, 500) : "";
  } catch { return ""; /* no readable detail */ }
}

const STATUS: Record<number, HostedFailure> = { 401: "expired", 403: "forbidden", 404: "not_found", 409: "conflict", 429: "rate_limited", 400: "invalid_request", 422: "invalid_request" };

/** Name the state of any failure; a HostAuthRefusal is not a state, it stays a refusal. */
function failureOf(error: unknown, subject: Subject): HostedError {
  if (error instanceof HostedError) return error.message === error.state ? new HostedError(error.state, messages(error.state, subject), error.retryAfterMs) : error;
  if (error instanceof ApiStatusError) {
    // A retired route. The state stays what hosts parse; the words say what fixes it.
    if (error.status === 410) return new HostedError("unavailable", outOfDateMessage(), error.retryAfterMs);
    const state = STATUS[error.status] ?? "unavailable";
    if (!SERVICE_DETAIL.has(state)) return new HostedError(state, messages(state, subject), error.retryAfterMs);
    const detail = serviceDetail(error.body);
    for (const [pattern, words] of REFUSALS) {
      const match = pattern.exec(detail);
      if (match) return new HostedError(state, words(match, error.retryAfterMs), error.retryAfterMs, true);
    }
    return new HostedError(state, messages(state, subject) + (detail ? ` Service: ${detail}` : ""), error.retryAfterMs);
  }
  // A terminal session's renewal answers with its own instruction ("Retry this command").
  if (error instanceof UnauthorizedError) return new HostedError("expired", error.message);
  if (error instanceof NetworkError) return new HostedError("offline", messages("offline", subject));
  if (error instanceof Error && /^Not logged in/.test(error.message)) return new HostedError("signed_out", messages("signed_out", subject));
  return new HostedError("invalid_response", messages("invalid_response", subject));
}

/** Default combined list shares the same named failure contract as explicit hosted verbs. */
export function hostedFailure(error: unknown): HostedError { return failureOf(error, "thread"); }

export function requireValue(ok: unknown, state: HostedFailure = "invalid_response"): asserts ok {
  if (!ok) throw new HostedError(state);
}
export const record = (x: unknown): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x);
const seq = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

function pageLimit(raw: string | boolean | undefined, dflt = 50): number {
  if (raw === undefined) return dflt;
  const limit = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!(Number.isInteger(limit) && limit >= 1 && limit <= 200)) throw new HostedError("invalid_request", "--limit must be a whole number from 1 to 200.");
  return limit;
}

// ─── Cursors ─────────────────────────────────────────────────────

type CursorKind = "list" | "older" | "follow";
interface Cursor { source: string; kind: CursorKind; thread?: string; value: string | number }

function namespace(config: HostedConfig): string {
  return new URL(config.apiUrl).origin;
}
function encode(config: HostedConfig, kind: CursorKind, value: string | number, thread?: string): string {
  return Buffer.from(JSON.stringify({ source: namespace(config), kind, value, thread })).toString("base64url");
}
function decode(config: HostedConfig, cursor: string, kinds: CursorKind[], thread?: string): { kind: CursorKind; value: string | number } {
  const refused = new HostedError("invalid_request", "That cursor is not from this command for this Thread and service. Use the cursor the last page printed.");
  try {
    if (cursor.length > 8192) throw refused;
    const parsed: Cursor = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (!(record(parsed) && parsed.source === namespace(config) && kinds.includes(parsed.kind) && parsed.thread === thread
      && (parsed.kind === "list" ? typeof parsed.value === "string" : seq(parsed.value)))) throw refused;
    return { kind: parsed.kind, value: parsed.value };
  } catch { throw refused; }
}

// ─── Projection ──────────────────────────────────────────────────

export interface HostedPost {
  id: string;
  seq: number;
  /** The service's record of who posted: the person, then the acting identity. */
  author: string;
  author_ref: string;
  actor: string;
  actor_label: string;
  surface: string;
  /** The service's received_at, never the Note's own date. */
  date: string;
  edited_at: string | null;
  /** The exact stored Note; its own author/date frontmatter is authored text, not attested. */
  note: string;
  fields: Record<string, unknown>;
  marks: unknown[];
}

function postOf(raw: unknown, thread: string): HostedPost {
  requireValue(record(raw) && raw.thread_id === thread && seq(raw.seq) && raw.seq > 0 && typeof raw.post_id === "string" && POST_ID.test(raw.post_id)
    && typeof raw.note === "string" && record(raw.fields) && typeof raw.actor === "string"
    && typeof raw.actor_label === "string" && typeof raw.surface === "string" && typeof raw.received_at === "string"
    && (raw.marks === undefined || Array.isArray(raw.marks))
    && (raw.principal_ref === undefined || raw.principal_ref === null || typeof raw.principal_ref === "string")
    && (raw.principal_label === undefined || raw.principal_label === null || typeof raw.principal_label === "string"));
  return {
    id: raw.post_id, seq: raw.seq,
    author: raw.principal_label || raw.actor_label, author_ref: raw.principal_ref || raw.actor,
    actor: raw.actor, actor_label: raw.actor_label, surface: raw.surface,
    date: raw.received_at, edited_at: typeof raw.edited_at === "string" ? raw.edited_at : null,
    note: raw.note, fields: raw.fields, marks: raw.marks ?? [],
  };
}

// A grade is the service's word, shown as it comes: a new one must never break a read, here or on
// an install we can't update. Only these may reply; the service holds the real permission.
const REPLY_GRADES = ["Owner", "Editor", "Commenter"];

// The service sends a Thread's owner as `Editor`; a person reads Owner. Only the label changes:
// `--json` keeps the service's word, and the other levels keep theirs until Thread levels land.
function gradeLabel(grade: unknown): string {
  return grade === "Editor" ? "Owner" : typeof grade === "string" ? grade : "";
}

interface Head { id: string; name: string; closed: boolean; grade: string; can_reply: boolean; knock?: { state: string; can_answer: boolean } }

async function head(config: ApiConfig, id: string): Promise<{ thread: Head; lastSeq: number; raw: Record<string, any> }> {
  const h: any = await fetchHostedThread(config, id);
  requireValue(record(h) && h.thread_id === id && typeof h.name === "string" && typeof h.closed === "boolean" && seq(h.last_seq)
    && typeof h.grade === "string" && h.grade.length > 0);
  // An older service sends neither field; there the grade still answers.
  const can_reply = typeof h.can_reply === "boolean" ? h.can_reply : !h.closed && REPLY_GRADES.includes(h.grade);
  const knock = record(h.knock) && typeof h.knock.state === "string" ? { knock: { state: h.knock.state, can_answer: h.knock.can_answer === true } } : {};
  return { thread: { id, name: h.name, closed: h.closed, grade: h.grade, can_reply, ...knock }, lastSeq: h.last_seq, raw: h };
}

/** A knock's state in the status line. A state this CLI doesn't know says nothing. */
function knockStatus(knock: Head["knock"]): string {
  if (knock?.can_answer) return " · knock waiting for you · answer on the web";
  if (knock?.state === "open") return " · knock waiting for an answer";
  if (knock?.state === "lapsed") return " · knock lapsed";
  if (knock?.state === "declined") return " · knock declined";
  return "";
}

async function posts(config: ApiConfig, id: string, query: { limit: number; after_seq?: number; before_seq?: number }): Promise<HostedPost[]> {
  const raw: any = await fetchHostedThreadPosts(config, id, query);
  requireValue(record(raw) && Array.isArray(raw.posts) && raw.posts.length <= query.limit);
  const page = raw.posts.map((p: unknown) => postOf(p, id));
  requireValue(page.every((p: HostedPost, i: number) => (!i || p.seq > page[i - 1].seq)
    && (query.after_seq === undefined || p.seq > query.after_seq) && (query.before_seq === undefined || p.seq < query.before_seq)));
  return page;
}

function bodyOf(note: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(note);
  return (match ? note.slice(match[0].length) : note).trim();
}

/** Remote text on one line, with control and format characters (bidi included) removed. */
export function remoteLine(value: unknown, max = 200): string {
  const text = typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}\u2028\u2029\u{E0000}-\u{E007F}]+/gu, " ").replace(/\s+/g, " ").trim() : "";
  return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text;
}

/** Someone else's words among ours, in quotes: no double quote of any kind stays inside, so the words can't close them. */
export const quoted = (words: string) => `“${words.replace(/["“”„‟❝❞〝〞〟＂]/g, "'")}”`;

/** A Map's free address: a repo's as `look` takes it, any other in quotes as its author's words. */
function addressText(address: unknown): string {
  const repo = typeof address === "string" ? hostedRepoTarget(address) : undefined;
  return repo && repo !== "unreadable" ? repoAddress(repo.id, repo.position) : quoted(remoteLine(address, 160));
}

/**
 * The Map a hosted post carries, as lines a reader can see: where each member is, its depth, and what
 * its author disclosed. These are the author's words, not the note's, and naming a place grants no
 * access to it. Nothing here reads a file, a repository or the network.
 */
export function mapText(post: HostedPost, limit = 40): string {
  const raw = post.fields.map;
  if (raw === undefined || raw === null) return "";
  const parsed = parseMap(raw);
  if (parsed.status !== "valid") return "\n\nMap: present, but not a valid Map; read the post's Note for the raw block.";
  const { roots, members } = parsed.map;
  const lines = members.slice(0, limit).map((member, i) => {
    const m = member as { root?: number; position?: string; address?: string; depth?: string; disclosure?: { name?: string; summary?: string } };
    const root = typeof m.root === "number" ? roots[m.root] : undefined;
    const rootText = root ? remoteLine(root.root_node_id ?? root.repo, 80) + (root.sha ? `@${remoteLine(root.sha, 80).slice(0, 12)}` : "") : "";
    const where = typeof m.position === "string" ? `${rootText} ${remoteLine(m.position, 160)}`.trim() : addressText(m.address);
    const said = [remoteLine(m.disclosure?.name, 120), remoteLine(m.disclosure?.summary, 240)].filter(Boolean).join(": ");
    return `  ${i}. ${where}${m.depth ? ` · ${remoteLine(m.depth, 16)}` : ""}${said ? ` — ${quoted(said)}` : ""}`;
  });
  const more = members.length > limit ? [`  … ${members.length - limit} more members not shown`] : [];
  return `\n\nMap (${members.length} member${members.length === 1 ? "" : "s"}; the author's own words, and naming a place grants no access to it):\n${[...lines, ...more].join("\n")}`;
}

/**
 * Whether a name can stand in a line of ours: no sign that could pass for another part of it (U+A78F is a letter that looks like the
 * line's dot), no letter that prints as nothing, and at least one letter or digit.
 */
const printable = (name: string) => /^[\p{L}\p{M}\p{N} ._'/&+-]+$/u.test(name) && /[\p{L}\p{N}]/u.test(name) && !/[\uA78F\p{Default_Ignorable_Code_Point}]/u.test(name);

/**
 * Who wrote each of these posts, on one line: `Scout, for @ann`, the agent its `written_by` names and the account the service
 * vouches for, with `(via …)` where another account made the post. The agent's name is a claim: one that poses as the person reading,
 * the app or a role, that can't be read, or that can't stand in the line, is `unknown writer`. The account never stands alone where the
 * post says someone else did the writing.
 */
type Signed = Pick<HostedPost, "author" | "author_ref" | "actor" | "actor_label" | "fields">;
export function writersOf(posts: Signed[]): (post: Signed) => string {
  const claimed = posts.some((post) => !namesNoWriter(post.fields));
  const reader = claimed ? nameTheySet(process.cwd()) : undefined;
  return (post) => {
    const via = post.author_ref !== post.actor ? ` (via ${printable(remoteLine(post.actor_label).replace(/^@/, "")) ? remoteLine(post.actor_label) : "another account"})` : "";
    if (namesNoWriter(post.fields)) return `${remoteLine(post.author)}${via}`;
    const name = remoteLine(writtenBy(post.fields)?.name, 120);
    const shown = printable(name) && !posesAsSomeone(name, reader) ? name : "unknown writer";
    return `${shown}, for ${remoteLine(post.author)}${via}`;
  };
}

/** One post among others: our two lines, then its text indented under them, so no line of it reads as one of ours. */
function postText(post: HostedPost, writer: (post: HostedPost) => string): string {
  const name = remoteLine(post.fields.name, 600);
  return `[${post.seq}] ${post.id}${name ? `  ${name}` : ""}\n  ${writer(post)} · ${remoteLine(post.date, 40)} · ${remoteLine(post.surface, 40)}\n\n${indentedText(bodyOf(post.note))}${mapText(post)}`;
}

// ─── Notes ───────────────────────────────────────────────────────

export function str(flags: Record<string, string | boolean>, key: string): string | undefined {
  const value = flags[key];
  if (value === true) throw new HostedError("invalid_request", `--${key} requires a value.`);
  return typeof value === "string" ? value : undefined;
}

function postId(flags: Record<string, string | boolean>): string {
  const given = str(flags, "post-id");
  if (given === undefined) return `msg_${randomUUID()}`;
  if (!POST_ID.test(given)) throw new HostedError("invalid_request", "--post-id must be a msg_ id (letters, digits, _ and -, at most 64 characters).");
  return given;
}

function singleLine(flags: Record<string, string | boolean>, key: string, required: boolean): string | undefined {
  const value = str(flags, key);
  if (value === undefined || !value.trim()) {
    if (required) throw new HostedError("invalid_request", `--${key} is required.`);
    return undefined;
  }
  if (/[\r\n]/.test(value) || value.length > 1000) throw new HostedError("invalid_request", `--${key} must be one line of at most 1,000 characters.`);
  return value.trim();
}

/**
 * One Note, built once from the arguments and, under an app's sign-in, the agent the app
 * names (`written_by`). No date: the service attests received_at, so the same --post-id and
 * arguments from the same writer resend the same bytes.
 */
export function buildNote(fields: Record<string, unknown>, body: string): string {
  const note = `---\n${stringify({ ...fields, ...hostedWrittenBy() })}---\n\n${body.trim()}\n`;
  if (Buffer.byteLength(note) > MAX_NOTE_BYTES) throw new HostedError("invalid_request", `The Note is larger than the service accepts (${MAX_NOTE_BYTES / 1024} KiB). Shorten --message.`);
  return note;
}

/** A post's labels, in the Note's own frontmatter: the service stores a Note as written. */
function hostedTags(flags: Record<string, string | boolean>): { tags: string[] } | Record<string, never> {
  if (flags.tags === undefined) return {};
  if (typeof flags.tags !== "string") throw new HostedError("invalid_request", "--tags requires a value.");
  const tags = [...new Set(flags.tags.split(",").map((tag) => tag.trim()))];
  try { validateTags(tags); }
  catch (error) { throw new HostedError("invalid_request", (error as Error).message); }
  return { tags };
}

/** The protocol validates optional disclosure fields; this service additionally requires
 * an authored object on every member. An explicitly empty object is valid; never fill it. */
function hostedMap(flags: Record<string, string | boolean>): { map: unknown } | Record<string, never> {
  if (flags.map === undefined) return {};
  const input = str(flags, "map");
  if (!input?.trim()) throw new HostedError("invalid_request", "--map requires a Map file or inline Map value; no post sent.");
  let value: unknown;
  try { value = loadLocalThreadMap(input); }
  catch (error) { throw new HostedError("invalid_request", error instanceof Error ? error.message : String(error)); }
  const parsed = parseMap(value);
  if (parsed.status !== "valid") throw new HostedError("invalid_request", "--map is not a valid portable Map.");
  // The same moment check a local post gets: every root pinned, every position given a depth.
  try { validateThreadMomentMap(value); }
  catch (error) { throw new HostedError("invalid_request", `${error instanceof Error ? error.message : String(error)} No post sent.`); }
  const map = parsed.map;
  for (const [i, member] of map.members.entries()) {
    if (!record(member.disclosure)) throw new HostedError("invalid_request", `--map member ${i} needs an authored disclosure object for hosted storage (name/summary of what was observed); no post sent.`);
  }
  return { map };
}

/** Who a hosted post asks: by address only, the two the service keeps an ask for. */
const HOSTED_ADDRESS = /^(?:@[A-Za-z0-9_-]{1,64}|agent:n_[0-9a-f]{24})$/;
/** The protocol's bound on `to`. */
const HOSTED_TO_MAX = 20;

/**
 * `--to` on a hosted post: who it asks, as the service resolves them, `@handle` for a person and `agent:n_…` for an
 * agent (the Agent Actor's own id). A name as an author writes it locally (`d-pm`, `human`) asks nobody there, so it
 * is refused here, before anything is sent. Naming someone grants nothing, and the service never says whether a
 * name matched anyone.
 */
export function hostedTo(flags: Record<string, string | boolean>): { to: string[] } | Record<string, never> {
  if (flags.to === undefined) return {};
  if (typeof flags.to !== "string") throw new HostedError("invalid_request", "--to requires a value.");
  const named = flags.to.split(",").map((entry) => entry.trim());
  if (!named.length || named.some((entry) => !entry)) throw new HostedError("invalid_request", "--to names who the post asks, separated by commas, with no empty name. Nothing was sent.");
  if (named.length > HOSTED_TO_MAX) throw new HostedError("invalid_request", `--to names at most ${HOSTED_TO_MAX}. Nothing was sent.`);
  const wrong = named.find((entry) => !HOSTED_ADDRESS.test(entry));
  if (wrong !== undefined) throw new HostedError("invalid_request", `--to on a hosted Thread names by address: @handle for a person, agent:n_… for an agent. ${JSON.stringify(wrong.slice(0, 80))} isn't one. Nothing was sent.`);
  if (new Set(named.map((entry) => entry.toLowerCase())).size !== named.length) throw new HostedError("invalid_request", "--to names each one once. Nothing was sent.");
  return { to: named };
}

function messageBody(flags: Record<string, string | boolean>): string {
  const body = str(flags, "message");
  if (body === undefined || !body.trim()) throw new HostedError("invalid_request", "--message is required.");
  return body;
}

// ─── Verbs ───────────────────────────────────────────────────────

type Run = (config: HostedConfig) => Promise<{ data: Record<string, unknown>; text: string }>;

/** Ambiguous outcomes of a write: the post may or may not have landed. */
const AMBIGUOUS: ReadonlySet<HostedFailure> = new Set(["offline", "unavailable", "rate_limited", "invalid_response"]);

/** A typed-wrong local name asks the service, so a verb on one named Thread says that may be what happened. */
export const NAMED_THREAD_HINT = "An x_ name with no folder in this Space's _threads/ is read as a hosted id; for a local Thread, give its path.";
const HINTED: ReadonlySet<HostedFailure> = new Set(["not_found", "signed_out", "offline", "unavailable"]);

export async function runHosted(output: Output, json: boolean, what: string, subject: Subject, work: Run, { retry, namesThread = false, unread }: { retry?: { postId: string; verb: string }; namesThread?: boolean; unread?: (failure: HostedError) => { data: unknown; text: string } } = {}): Promise<number> {
  try {
    // Host mode without --token-fd: HostAuthRefusal, rethrown below as every remote command refuses.
    const config = hostedConfig(what);
    const { data, text } = await work(config);
    output.result(data, text);
    return 0;
  } catch (error) {
    if (error instanceof HostAuthRefusal) throw error;
    const failure = failureOf(error, subject);
    // A read that answers in its own shape why it couldn't (`map`'s `cantSay`).
    if (unread) { const answer = unread(failure); output.result(answer.data, answer.text); return 1; }
    const resend = retry && AMBIGUOUS.has(failure.state) && !failure.settled
      ? ` The post may or may not have landed: resend with --post-id ${retry.postId}${retry.verb === "close" ? " --yes" : ""} and the same arguments; the service accepts an exact resend once.`
      : "";
    const hint = namesThread && HINTED.has(failure.state) ? ` ${NAMED_THREAD_HINT}` : "";
    if (json) {
      process.stdout.write(JSON.stringify({ schema: "ideaspaces.hosted.error.v1", error: {
        state: failure.state, message: failure.message + resend + hint,
        ...(failure.retryAfterMs !== undefined ? { retry_after_ms: failure.retryAfterMs } : {}),
        ...(retry ? { post_id: retry.postId } : {}),
      } }, null, 2) + "\n");
    }
    output.error(`Error (${failure.state}): ${failure.message}${resend}${hint}`);
    return 1;
  }
}

const VAULT_NAMES_NOTE = "Names in quotes are people's own words. Under an organization or Shared with you, others may have written them.";

export async function vaultsVerb(output: Output, json: boolean): Promise<number> {
  return runHosted(output, json, "Listing your Vaults", "vaults", async (config) => {
    const raw: any = await fetchVaults(config);
    const roots = (x: unknown) => Array.isArray(x) && x.every((r) => record(r) && typeof r.root_node_id === "string" && typeof r.name === "string");
    requireValue(record(raw) && record(raw.personal) && roots(raw.personal.roots) && Array.isArray(raw.orgs)
      && raw.orgs.every((o: unknown) => record(o) && typeof o.hostname === "string" && roots(o.roots)) && roots(raw.shared_with_me));
    // One root is one row, whatever is in its fields; the name is somebody's words, so it stands in quotes.
    const word = (value: unknown) => { const text = remoteLine(value, 40); return text ? ` · ${text}` : ""; };
    const line = (r: any) => `  ${remoteLine(r.root_node_id, 80)}  ${quoted(remoteLine(r.name))}${word(r.level)}${r.archived ? " · archived" : ""}`;
    const handle = remoteLine(raw.personal.handle, 80);
    const named = [raw.personal, ...raw.orgs].some((group: any) => group.roots.length) || raw.shared_with_me.length;
    const text = [
      ...(named ? [VAULT_NAMES_NOTE] : []),
      `Personal${handle ? ` (@${handle})` : ""}: ${raw.personal.roots.length} root(s)`, ...raw.personal.roots.map(line),
      ...raw.orgs.flatMap((o: any) => [`${remoteLine(o.hostname, 253)}${word(o.my_role)}: ${o.roots.length} root(s)`, ...o.roots.map(line)]),
      `Shared with you: ${raw.shared_with_me.length} root(s)`, ...raw.shared_with_me.map(line),
    ].join("\n");
    // The service's answer, unchanged: personal, orgs and shared_with_me.
    return { data: { schema: "ideaspaces.vaults.v1", ...raw }, text };
  });
}

/** Same per-Thread Unread data as the web; filtering never recalculates counts. */
export async function hostedListPage(config: ApiConfig, query: { limit: number; cursor?: string }) {
  const raw: any = await listHostedThreads(config, query);
  requireValue(record(raw) && Array.isArray(raw.threads) && raw.threads.length <= query.limit && (raw.next_cursor === null || typeof raw.next_cursor === "string"));
  const threads = raw.threads.map((t: any) => {
    requireValue(record(t) && typeof t.thread_id === "string" && HOSTED_THREAD_ID.test(t.thread_id) && typeof t.name === "string" && typeof t.closed === "boolean" && seq(t.unread_count));
    return { id: t.thread_id, name: t.name, closed: t.closed, unread_count: t.unread_count,
      ...(typeof t.summary === "string" ? { summary: t.summary } : {}),
      ...(seq(t.read_seq) ? { read_seq: t.read_seq } : {}), ...(seq(t.last_seq) ? { last_seq: t.last_seq } : {}),
      ...(typeof t.last_post_at === "string" ? { last_post_at: t.last_post_at } : {}) };
  });
  return { threads, next_cursor: raw.next_cursor as string | null };
}

export async function listVerb(output: Output, json: boolean, flags: Record<string, string | boolean>): Promise<number> {
  return runHosted(output, json, "Listing hosted Threads", "thread", async (config) => {
    const limit = pageLimit(flags.limit);
    const given = str(flags, "cursor");
    const cursor = given === undefined ? undefined : String(decode(config, given, ["list"]).value);
    const raw = await hostedListPage(config, { limit, ...(cursor ? { cursor } : {}) });
    const threads = raw.threads.filter((t: any) => !(flags.new || flags.unread) || t.unread_count > 0);
    const next = raw.next_cursor ? encode(config, "list", raw.next_cursor) : null;
    const text = threads.length
      ? threads.map((t: any) => `${t.id}  ${remoteLine(t.name)}${t.closed ? " · closed" : ""}${t.unread_count ? ` · ${t.unread_count} unread` : ""}`).join("\n")
        + (next ? `\n\nMore: ideaspaces threads list --hosted --cursor ${next}` : "")
      : "No hosted Threads.";
    return { data: { schema: "ideaspaces.hosted-threads.list.v1", threads, cursor: next }, text };
  });
}

export async function openVerb(output: Output, json: boolean, id: string, flags: Record<string, string | boolean>): Promise<number> {
  return runHosted(output, json, "Reading hosted Threads", "thread", async (config) => {
    const limit = pageLimit(flags.limit);
    const given = str(flags, "cursor");
    const cursor = given === undefined ? undefined : decode(config, given, ["older", "follow"], id);
    const h = await head(config, id);
    let rows: HostedPost[];
    let next: number;
    let refresh = false;
    let hasMore = false;
    if (cursor?.kind === "follow") {
      const after = Number(cursor.value);
      rows = await posts(config, id, { limit, after_seq: after });
      // Edits and valid marks consume seq but are folded out of the page. Once a page is
      // drained, advance to the pre-read head, not just the last visible post. Never skip a full page.
      next = rows.length === limit ? rows.at(-1)!.seq : Math.max(after, h.lastSeq, rows.at(-1)?.seq ?? 0);
      refresh = h.lastSeq > after || rows.length > 0;
      hasMore = rows.length === limit;
    } else {
      const before = cursor ? Number(cursor.value) : undefined;
      rows = await posts(config, id, { limit, ...(before !== undefined ? { before_seq: before } : {}) });
      // A page read may race a new append after the head: never move its cursor backwards.
      next = Math.max(h.lastSeq, rows.at(-1)?.seq ?? 0);
    }
    const writer = writersOf(rows);
    const older = rows.length === limit && rows[0].seq > 1 ? encode(config, "older", rows[0].seq, id) : null;
    const follow = encode(config, "follow", next, id);
    const status = `${h.thread.closed ? "closed" : "open"} · ${gradeLabel(h.thread.grade)}${h.thread.can_reply ? "" : " · read only"}${knockStatus(h.thread.knock)}`;
    const text = [
      `${id}  ${remoteLine(h.thread.name)}\n${status}${rows.length ? `\n${POST_TEXT_NOTE}` : ""}`,
      ...rows.map((post) => postText(post, writer)),
      [older && `Older: ideaspaces threads open ${id} --cursor ${older}`, `Newer: ideaspaces threads open ${id} --cursor ${follow}`, `Mark read: ideaspaces threads ack ${id} --cursor ${follow}`].filter(Boolean).join("\n"),
    ].join("\n\n");
    return { data: { schema: "ideaspaces.hosted-thread.page.v1", thread: h.thread, posts: rows, older_cursor: older, cursor: follow, refresh, has_more: hasMore }, text };
  }, { namesThread: true });
}

/** `look` at a hosted Thread: the five rungs over the same two reads `threads open` makes. It never writes. */
export async function lookVerb(output: Output, json: boolean, id: string, depth: string, flags: Record<string, string | boolean>): Promise<number> {
  return runHosted(output, json, "Reading hosted Threads", "thread", async (config) => {
    const withPosts = depth === "children" || depth === "full";
    const limit = pageLimit(flags.limit, 20);
    const given = str(flags, "since");
    const cursor = given === undefined ? undefined : decode(config, given, ["older"], id);
    const h = await head(config, id);
    const name = remoteLine(h.thread.name);
    const summary = depth === "name" ? "" : remoteLine(h.raw.summary, 600);
    const rows = withPosts ? await posts(config, id, { limit, ...(cursor ? { before_seq: Number(cursor.value) } : {}) }) : [];
    const older = rows.length === limit && rows[0].seq > 1 ? encode(config, "older", rows[0].seq, id) : null;
    const status = `${h.thread.closed ? "closed" : "open"} · ${gradeLabel(h.thread.grade)}${h.thread.can_reply ? "" : " · read only"}${knockStatus(h.thread.knock)}`;
    const writer = writersOf(rows);
    const line = (post: HostedPost) => `  ${post.id}  ${writer(post)}  ${remoteLine(post.date, 40)}  ${remoteLine(post.fields.name ?? bodyOf(post.note), 100)}`;
    const text = [
      depth === "name" ? name : [`${name} (a Thread on IdeaSpaces, thread:${id})`, status, summary].filter(Boolean).join("\n"),
      ...(depth === "children" ? [rows.length ? rows.map(line).join("\n") : "No posts."] : []),
      ...(depth === "full" && rows.length ? [POST_TEXT_NOTE, ...rows.map((post) => postText(post, writer))] : []),
      depth === "summary" || depth === "surface" ? `Posts: ideaspaces look thread:${id} --depth children` : "",
      older ? `Older: ideaspaces look thread:${id} --depth ${depth} --since ${older}` : "",
    ].filter(Boolean).join("\n\n");
    return { data: {
      schema: "ideaspaces.hosted-thread.look.v1", kind: "thread", source: "ideaspaces", depth, text,
      thread: depth === "name" ? { id, name: h.thread.name } : { ...h.thread, ...(summary ? { summary } : {}) },
      ...(withPosts ? { posts: rows, older_cursor: older } : {}),
    }, text };
  }, { namesThread: true });
}

/** `map` at a Thread that couldn't be read: every fact, with why. */
function unreadThread(id: string, failure: HostedError): { data: unknown; text: string } {
  const why = failure.state === "not_found" ? "no access, or no such Thread: IdeaSpaces answers both the same way" : failure.message;
  const facts = ["name", "summary", "owner", "level", "last_change", "local"];
  return {
    data: {
      schema: "ideaspaces.hosted-thread.map.v1", kind: "thread-map", source: "ideaspaces", thread: { id }, state: failure.state,
      ...Object.fromEntries(facts.map((fact) => [fact, null])), cantSay: Object.fromEntries(facts.map((fact) => [fact, why])),
    },
    text: `Can't say what thread:${id} is: ${why}${HINTED.has(failure.state) ? `. ${NAMED_THREAD_HINT}` : ""}`,
  };
}

/**
 * `map` at a hosted Thread: who is in it and its current Map. People are handles only and a pending
 * invitation is a count (protocol verbs.md, Lists 4): no email and no display name.
 */
export async function mapThreadVerb(output: Output, json: boolean, id: string): Promise<number> {
  return runHosted(output, json, "Reading hosted Threads", "thread", async (config) => {
    const h = await head(config, id);
    requireValue(Array.isArray(h.raw.participants));
    const handle = (value: unknown) => (typeof value === "string" && /^[A-Za-z0-9_-]+$/.test(value) ? `@${value}` : null);
    const people = (h.raw.participants as any[]).map((row) => ({ who: handle(row?.handle), level: remoteLine(gradeLabel(row?.grade), 32) }));
    const agents = (Array.isArray(h.raw.agents) ? h.raw.agents : []).flatMap((group: any) =>
      (Array.isArray(group?.agents) ? group.agents : []).filter((agent: any) => agent?.member)
        .map((agent: any) => ({ agent: remoteLine(agent.actor_ref, 80), of: handle(group.principal_handle) })));
    const pending = Array.isArray(h.raw.pending_invites) ? h.raw.pending_invites.length : 0;
    // The current Map is the newest post's that carries one; one page back is what is read.
    const rows = await posts(config, id, { limit: 200 });
    const carrier = [...rows].reverse().find((post) => post.fields.map !== undefined && post.fields.map !== null);
    const name = remoteLine(h.thread.name);
    // What it is: each fact, or in `cantSay` why not. The owner is a handle or nothing.
    const owning = (h.raw.participants as any[]).find((row) => typeof h.raw.owner === "string" && [row?.actor_ref, row?.principal_ref, row?.actor].includes(h.raw.owner));
    const card = {
      summary: remoteLine(h.raw.summary, 600) || null,
      owner: handle(owning?.handle),
      level: remoteLine(gradeLabel(h.thread.grade), 32) || null,
      last_change: rows.at(-1)?.date ?? null,
      local: "none",
    };
    const cantSay: Record<string, string> = {
      ...(card.summary ? {} : { summary: "it declares none" }),
      ...(card.owner ? {} : { owner: "IdeaSpaces didn't give the owner's handle" }),
      ...(card.level ? {} : { level: "IdeaSpaces didn't give one" }),
      ...(card.last_change ? {} : { last_change: "it has no posts" }),
    };
    const fact = (label: string, key: string, value: string | null) => `${label}: ${value ?? `can't say — ${cantSay[key]}`}`;
    const currentMap = carrier ? `Current Map, from ${carrier.id}:${mapText(carrier).replace(/^\n\n/, "\n")}`
      : rows.length && rows[0].seq > 1 ? "Current Map: none in the newest posts; an older post may carry one."
      : "Current Map: none.";
    const text = [
      [`${name} (a Thread on IdeaSpaces, thread:${id})`, fact("summary", "summary", card.summary), fact("owner", "owner", card.owner),
        fact("your level", "level", card.level), fact("last change", "last_change", card.last_change?.slice(0, 10) ?? null), "on this computer: none"].join("\n"),
      [`Who is in it:`, ...people.map((row) => `  ${row.who ?? "someone without an account"}  ${row.level}`.trimEnd()),
        ...agents.map((row: { agent: string; of: string | null }) => `  ${row.agent}${row.of ? `, added by ${row.of}` : ""}`),
        ...(pending ? [`  ${pending} ${pending === 1 ? "invitation" : "invitations"} not yet accepted`] : [])].join("\n"),
      currentMap,
      "Subthreads: not listed for a hosted Thread here yet.",
    ].join("\n\n");
    return { data: {
      schema: "ideaspaces.hosted-thread.map.v1", kind: "thread-map", source: "ideaspaces", thread: { id, name: h.thread.name, closed: h.thread.closed },
      name: h.thread.name, ...card, cantSay,
      people, agents, pending, current_map: carrier ? { post: carrier.id, map: carrier.fields.map } : null, subthreads: null,
    }, text };
  }, { unread: (failure) => unreadThread(id, failure) });
}

export async function postVerb(output: Output, json: boolean, id: string, flags: Record<string, string | boolean>): Promise<number> {
  // Validate before any credential is touched or anything is sent.
  const parents = str(flags, "reply-to")?.split(",").map((p) => p.trim());
  if (!parents?.length || parents.some((p) => !POST_ID.test(p)) || new Set(parents).size !== parents.length || parents.length > 16) {
    if (parents?.some(p => p.startsWith("n_"))) throw new HostedError("invalid_request", "Old n_ post ids are not /threads post ids. Read the ported Thread and use its returned msg_ id in --reply-to; no id was converted.");
    throw new HostedError("invalid_request", "--reply-to must name one to 16 distinct msg_ post ids in this Thread, separated by commas.");
  }
  const body = messageBody(flags);
  const name = singleLine(flags, "name", false);
  const summary = singleLine(flags, "summary", false);
  const msgId = postId(flags);
  const asks = hostedTo(flags);
  const note = buildNote({ id: msgId, kind: "post", in_reply_to: parents.length === 1 ? parents[0] : parents, ...(name ? { name } : {}), ...(summary ? { summary } : {}), ...asks, ...hostedMap(flags), ...hostedTags(flags) }, body);
  const parsed = parseThreadPost(note, "reply.md");
  if (!(parsed.status === "valid" && parsed.post.id === msgId && parsed.post.kind === "post" && parsed.post.inReplyTo.length > 0 && parsed.post.body.trim())) {
    throw new HostedError("invalid_request", "The reply Note did not validate; check --reply-to, --name, --summary and --message.");
  }
  return runHosted(output, json, "Posting to hosted Threads", "thread", async (config) => {
    const posted = postOf(await appendHostedThreadPost(config, id, note), id);
    requireValue(posted.id === msgId);
    const asked = "to" in asks ? ` It asks ${asks.to.join(", ")}.` : "";
    return { data: { schema: "ideaspaces.hosted-thread.post.v1", thread_id: id, post: posted }, text: `Posted ${posted.id} as seq ${posted.seq} in ${id} (${posted.author}).${asked}` };
  }, { retry: { postId: msgId, verb: "post" }, namesThread: true });
}

export async function newVerb(output: Output, json: boolean, flags: Record<string, string | boolean>): Promise<number> {
  // This slice admits Map placement only; other server home kinds are not CLI Spaces.
  const home = str(flags, "home");
  if (flags.home !== undefined && (!home?.startsWith("map:") || !NODE_ID.test(home.slice(4)))) {
    throw new HostedError("invalid_request", "--home needs map:<map-id>. It places the Thread in a hosted Space; it grants no content access.");
  }
  const recipients = str(flags, "recipients")?.split(",").map((r) => r.trim()) ?? [];
  if (recipients.length > 16 || recipients.some((r) => !/^@[A-Za-z0-9_.-]+$/.test(r) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r)) || new Set(recipients.map((r) => r.toLowerCase())).size !== recipients.length) {
    throw new HostedError("invalid_request", "--recipients needs up to 16 distinct @handles or email addresses, comma-separated.");
  }
  const name = singleLine(flags, "name", true)!;
  const summary = singleLine(flags, "summary", true)!;
  const body = messageBody(flags);
  const msgId = postId(flags);
  const note = buildNote({ id: msgId, kind: "post", name, summary, ...hostedMap(flags), ...hostedTags(flags) }, body);
  const parsed = parseThreadPost(note, "opening.md");
  if (!(parsed.status === "valid" && parsed.post.id === msgId && parsed.post.inReplyTo.length === 0)) {
    throw new HostedError("invalid_request", "The opening Note did not validate; check --name, --summary and --message.");
  }
  return runHosted(output, json, "Opening hosted Threads", "thread", async (config) => {
    const raw: any = await openHostedThread(config, note, recipients, home ? { homeRef: home } : undefined);
    requireValue(record(raw) && typeof raw.thread_id === "string" && HOSTED_THREAD_ID.test(raw.thread_id));
    const opening = postOf(raw, raw.thread_id);
    // A knock already open answers with its own first post, so only a knock may carry another id.
    const knocked = raw.reach === "knocked";
    requireValue(opening.seq === 1 && (knocked || opening.id === msgId));
    const reach = typeof raw.reach === "string" ? { reach: raw.reach } : {};
    const data = { schema: "ideaspaces.hosted-thread.new.v1", thread_id: raw.thread_id, ...reach, post: opening };
    if (!knocked) return { data, text: `Opened ${raw.thread_id}: ${name}` };
    // The service names a knock, so the form's name is not what they see.
    const title = remoteLine(opening.fields.name) || "A knock";
    const stored = opening.id === msgId;
    const who = recipients[0] ?? "them";
    const lines = stored
      ? [`Knocked on ${who}: ${raw.thread_id}  ${title}`, "They see your message and can let you in or decline. Neither of you can post until they let you in."]
      : [`You already have a knock open with ${who}: ${raw.thread_id}  ${title}`, "This message was not stored. They still see your first one, and neither of you can post until they let you in."];
    return { data: { ...data, message_stored: stored }, text: [...lines, `See where it stands: ideaspaces threads open ${raw.thread_id}`].join("\n") };
  }, { retry: { postId: msgId, verb: "new" } });
}

/** Lifecycle is an immutable Note on /threads, not an exchange management route. */
export async function lifecycleVerb(output: Output, json: boolean, id: string, verb: "close" | "rename", flags: Record<string, string | boolean>, confirmed: boolean): Promise<number> {
  const name = verb === "rename" ? singleLine(flags, "name", true)! : undefined;
  const summary = verb === "rename" ? singleLine(flags, "summary", true)! : undefined;
  const body = messageBody(flags);
  const msgId = postId(flags);
  const note = buildNote({ id: msgId, kind: verb === "close" ? "closure" : "reframe", ...(name ? { name, summary } : {}) }, body);
  if (verb === "close" && !confirmed) {
    output.result({ schema: "ideaspaces.hosted-thread.close-preview.v1", preview: true, thread_id: id, post_id: msgId, note, access_checked: false }, `Close ${id}? Local preview only; access has not been checked. This appends a closure Note and stops new replies. Re-run with --yes --post-id ${msgId} and the same --message to confirm.`);
    return 0;
  }
  return runHosted(output, json, `${verb === "close" ? "Closing" : "Renaming"} hosted Threads`, "thread", async (config) => {
    const posted = postOf(await appendHostedThreadPost(config, id, note), id);
    requireValue(posted.id === msgId);
    return { data: { schema: "ideaspaces.hosted-thread.post.v1", thread_id: id, post: posted }, text: `${verb === "close" ? "Closed" : "Renamed"} ${id} (${posted.id}).` };
  }, { retry: { postId: msgId, verb }, namesThread: true });
}

export async function ackVerb(output: Output, json: boolean, id: string, flags: Record<string, string | boolean>): Promise<number> {
  const given = str(flags, "cursor");
  const rawSeq = str(flags, "seq");
  if ((given === undefined) === (rawSeq === undefined)) {
    throw new HostedError("invalid_request", "threads ack needs exactly one of --cursor <cursor from threads open> or --seq <n>.");
  }
  if (rawSeq !== undefined && !/^\d+$/.test(rawSeq)) throw new HostedError("invalid_request", "--seq must be a whole number.");
  return runHosted(output, json, "Marking hosted Threads read", "thread", async (config) => {
    const target = given !== undefined ? Number(decode(config, given, ["follow"], id).value) : Number(rawSeq);
    requireValue(seq(target), "invalid_request");
    const raw: any = await ackHostedThread(config, id, target);
    requireValue(record(raw) && raw.thread_id === id && seq(raw.read_seq));
    return { data: { schema: "ideaspaces.hosted-thread.ack.v1", thread_id: id, read_seq: raw.read_seq }, text: `Read up to seq ${raw.read_seq} in ${id}.` };
  });
}

// ─── Members ─────────────────────────────────────────────────────

const HANDLE = /^@[A-Za-z0-9_.-]{1,32}$/;
const MEMBER_REF = /^(?:@[A-Za-z0-9_.-]{1,32}|agent:n_(?:[0-9a-f]{12}|[0-9a-f]{24})|inv_[A-Za-z0-9_-]{1,64})$/;

/** The Thread's web address: someone who can't be added straight in knocks from it. */
function threadLink(config: ApiConfig, id: string): string {
  return `${deriveWebBase(config.apiUrl)}/t/${encodeURIComponent(id)}`;
}

/** One line per person, agent and pending invitation, from the service's own rows. */
function membersText(view: Record<string, any>): string[] {
  const people: any[] = Array.isArray(view.participants) ? view.participants : [];
  const groups: any[] = Array.isArray(view.agents) ? view.agents : [];
  const agents = groups.flatMap((group) => (Array.isArray(group?.agents) ? group.agents : [])
    .filter((agent: any) => agent?.member)
    .map((agent: any) => ({ ...agent, principal: group.principal_handle ? `@${group.principal_handle}` : group.principal_label })));
  const pending: any[] = Array.isArray(view.pending_invites) ? view.pending_invites : [];
  const name = (row: any) => (row?.handle ? `@${row.handle}` : row?.display_name || row?.actor_ref || "someone");
  const lines = [
    view.participants === null ? "People: unknown (who is left could not be read)" : `People (${people.length}):`,
    ...people.map((row) => `  ${remoteLine(name(row), 40).padEnd(28)} ${gradeLabel(row?.grade)}`.trimEnd()),
  ];
  if (agents.length) {
    lines.push(`Agents (${agents.length}):`, ...agents.map((agent: any) =>
      `  ${remoteLine(agent.actor_label ?? agent.actor_ref, 40).padEnd(28)} ${agent.grade ? gradeLabel(agent.grade) : agent.access ?? ""}  ${agent.actor_ref}  (added by ${remoteLine(agent.principal ?? "the owner", 40)})`.trimEnd()));
  }
  if (pending.length) {
    lines.push(`Pending invitations (${pending.length}):`, ...pending.map((row) =>
      `  ${remoteLine(row?.email ?? "", 60).padEnd(28)} ${row?.access ?? ""}  ${row?.invite_id ?? ""}`.trimEnd()));
  }
  return lines;
}

export async function membersVerb(output: Output, json: boolean, id: string): Promise<number> {
  return runHosted(output, json, "Reading hosted Threads", "thread", async (config) => {
    const raw: any = await fetchHostedThread(config, id);
    requireValue(record(raw) && raw.thread_id === id && typeof raw.name === "string" && Array.isArray(raw.participants));
    const data = {
      schema: "ideaspaces.hosted-thread.members.v1",
      thread_id: id,
      name: raw.name,
      owner: raw.owner ?? null,
      grade: raw.grade ?? null,
      door_open: typeof raw.door_open === "boolean" ? raw.door_open : null,
      participants: raw.participants,
      agents: Array.isArray(raw.agents) ? raw.agents : [],
      pending_invites: Array.isArray(raw.pending_invites) ? raw.pending_invites : [],
    };
    const text = [`${id}  ${remoteLine(raw.name)}`, ...membersText(data),
      `Link: ${threadLink(config, id)}  ${raw.door_open === false ? "(its door is closed: nobody can knock until you open it on the web)" : "(someone not in it can knock from it)"}`,
      raw.grade === "Editor" ? `Add someone: ideaspaces threads add ${id} @handle [--access view]` : ""].filter(Boolean).join("\n");
    return { data, text };
  }, { namesThread: true });
}

function entryLine(entry: any): string {
  const who = entry?.handle ? `@${entry.handle}` : entry?.actor_label ?? entry?.email ?? entry?.display_name ?? entry?.actor_ref ?? "someone";
  return remoteLine(who, 60);
}

export async function addVerb(output: Output, json: boolean, id: string, list: string, flags: Record<string, string | boolean>): Promise<number> {
  // Validate before any credential is touched or anything is sent.
  const people = list.split(",").map((p) => p.trim()).filter(Boolean);
  const agents = (str(flags, "agents") ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  const access = str(flags, "access") ?? "comment";
  if (access !== "comment" && access !== "view") throw new HostedError("invalid_request", "--access must be comment (read and post) or view (read only).");
  if (flags.agents !== undefined && !agents.length) throw new HostedError("invalid_request", "--agents needs one or more Agent Actor ids n_..., comma-separated.");
  if (people.some((p) => !p.startsWith("@") && p.includes("@"))) {
    throw new HostedError("invalid_request", "IdeaSpaces sends no invitation emails, so a Thread takes people by @handle. Nothing was sent. Add them by their @handle, or send them the Thread's link and they knock; ideaspaces threads members " + id + " prints it.");
  }
  if (people.length > 16 || people.some((p) => !HANDLE.test(p)) || new Set(people.map((p) => p.toLowerCase())).size !== people.length) {
    throw new HostedError("invalid_request", "Name up to 16 distinct @handles, comma-separated, like @ann,@bo.");
  }
  if (agents.length > 8 || agents.some((a) => !NODE_ID.test(a.replace(/^agent:/, ""))) || new Set(agents).size !== agents.length) {
    throw new HostedError("invalid_request", "--agents takes up to 8 distinct Agent Actor ids n_..., comma-separated.");
  }
  if (!people.length && !agents.length) throw new HostedError("invalid_request", "Name at least one @handle, or --agents.");
  return runHosted(output, json, "Adding people to hosted Threads", "thread", async (config) => {
    const raw: any = await addHostedThreadMembers(config, id, { people: people.map((p) => p.slice(1)), agents: agents.map((a) => a.replace(/^agent:/, "")), access });
    requireValue(record(raw) && raw.thread_id === id && Array.isArray(raw.added) && Array.isArray(raw.unchanged));
    const lines = [
      ...raw.added.map((entry: any) => entry?.previous
        ? `${entryLine(entry)}: ${entry.previous} → ${raw.access}`
        : `Added ${entryLine(entry)} at ${raw.access} to ${id}.`),
      ...(Array.isArray(raw.invited) ? raw.invited : []).map((entry: any) => `Invitation for ${entryLine(entry)} now at ${raw.access}.`),
      ...(raw.unchanged.length ? [`Already in at ${raw.access}, nothing changed: ${raw.unchanged.map(entryLine).join(", ")}`] : []),
      "",
      ...membersText(raw),
    ];
    return { data: { ...raw, schema: "ideaspaces.hosted-thread.members-add.v1" }, text: lines.join("\n").trim() };
  }, { namesThread: true });
}

export async function removeVerb(output: Output, json: boolean, id: string, member: string): Promise<number> {
  if (!MEMBER_REF.test(member)) {
    throw new HostedError("invalid_request", "Name one member as threads members lists them: an @handle, agent:n_..., or a pending invitation's inv_ id.");
  }
  return runHosted(output, json, "Removing people from hosted Threads", "thread", async (config) => {
    const raw: any = await removeHostedThreadMember(config, id, member.startsWith("@") ? member.slice(1) : member);
    requireValue(record(raw) && raw.thread_id === id && record(raw.removed));
    const lines = [
      `Removed ${entryLine(raw.removed)} from ${id}. What they already read can't be taken back.`,
      "",
      ...membersText(raw),
    ];
    return { data: { ...raw, schema: "ideaspaces.hosted-thread.members-remove.v1" }, text: lines.join("\n").trim() };
  }, { namesThread: true });
}

/** For a refusal raised before any request (bad flags): print it the same way. */
export function reportHostedRefusal(error: unknown, output: Output, json: boolean): number | undefined {
  if (!(error instanceof HostedError)) return undefined;
  const message = error.message === error.state ? messages(error.state, "thread") : error.message;
  if (json) process.stdout.write(JSON.stringify({ schema: "ideaspaces.hosted.error.v1", error: { state: error.state, message } }, null, 2) + "\n");
  output.error(`Error (${error.state}): ${message}`);
  return 1;
}
