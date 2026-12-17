/**
 * The scratch transport: how a send or a fetch on a person's sign-in reaches a Space without Git ever
 * running in their folder.
 *
 * Git run inside a folder obeys that folder's `.git/config` and hooks, and whoever can write the folder
 * can write those: `remote.<url>.pushurl` or `url.*.insteadOf` send the history elsewhere, and
 * `core.askPass`, `core.sshCommand`, a credential helper or a hook run a program beside the sign-in. A
 * list of settings to refuse always misses the next one. So:
 *
 * - The folder is read as files: `HEAD`, `refs/heads/main`, `packed-refs`. Its objects are borrowed
 *   through the scratch repository's `objects/info/alternates`.
 * - Every Git process runs on a bare repository made here for this one call, with global and system
 *   config off.
 * - The address is built from the `root_node_id` the sent commit itself declares. No remote of the
 *   folder is asked where to send.
 * - The only thing ever sent is `<commit>:refs/heads/main`, never forced, never a deletion.
 * - What comes back to the folder (a fetched pack, the commit under the person's name, a rewritten or
 *   identity-declaring commit, a ref) is written as files.
 * - The folder's index and work tree are only ever read or written by a Git that obeys the scratch
 *   repository's settings, never the folder's, and holds no sign-in.
 *
 * A caller that needs the folder's root finds `.git` by walking up; `git rev-parse` would read the
 * folder's config.
 *
 * Where the scratch repository goes: `IDEASPACES_SCRATCH_DIR` when the app names one (a place the
 * agent can't write), else the system's temporary folder.
 */
import { inspectFrontmatterSyntax } from "@ideaspaces/protocol";
import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { isHostAuth } from "./auth/credentials.js";
import { gitBinary, NEVER_GUESS, sanitizedGitEnvironment } from "./git.js";
import { noteSignInRefused } from "./host-signal.js";
import { canonicalGitUrl, rootNodeIdFromGitUrl } from "./repo-locator.js";
import { declareRootIdentity, rootIdentityOfContracts, type CommittedRootIdentity } from "./root-identity.js";

export const SCRATCH_DIR_ENV = "IDEASPACES_SCRATCH_DIR";

const MAIN = "refs/heads/main";
const COMMIT_ID = /^[0-9a-f]{40}$/;
const MAX_OUTPUT = 512 * 1024 * 1024;

export type TransportCode =
  | "not_git" | "unsupported" | "not_main" | "no_commits" | "no_identity" | "identity" | "other_space"
  | "address" | "scratch" | "newer_there" | "not_there" | "unauthorized" | "forbidden" | "too_large"
  | "refused" | "unreachable" | "git";

/** Why a send or a fetch stopped. The message never carries Git's own output, which can hold other people's text. */
export class TransportError extends Error {
  constructor(readonly code: TransportCode, message: string) {
    super(message);
    this.name = "TransportError";
  }
}

/** The sign-in a send or fetch runs on: the service's API address and its token. */
export interface TransportSignIn { apiUrl: string; apiKey: string }

export interface SendOptions {
  signIn: TransportSignIn;
  /** The Space the caller checked (a standing yes, a repository it just made): a commit declaring another is refused. */
  expect?: string;
  /** For a first send of a folder that declares no identity: the id the service just made for it. Never a remote's. */
  created?: string;
  /** The service takes a tip only under the person's name: when it isn't, one empty commit goes on top. */
  author?: { name: string; email: string; message: string };
  /** The Space's newest commit when what would be sent was checked: anything else there now is refused. */
  from?: string | null;
  /** Take the conversation numbers out of the commits the Space doesn't have, then send those. */
  strip?: boolean;
}

export interface SendResult {
  status: "sent" | "same";
  root_node_id: string;
  url: string;
  /** The Space's newest commit before this call, or null when it had none. */
  from: string | null;
  /** The Space's newest commit now. */
  to: string;
  commit_added: boolean;
  /** False only when a commit was added or rewritten and the folder's main had moved or was locked, so it wasn't advanced. */
  folder_advanced: boolean;
  /** How many commits the Space got. */
  count: number;
  /** How many of them had conversation numbers taken out, and how many signatures that rewrite could not keep. */
  stripped: number;
  unsigned: number;
}

export interface Peek { root_node_id: string; url: string; there: string | null }

/** Everything a send of the folder's main would add: each commit, and each object with the path it was met at. */
export interface Outgoing {
  commits: string[];
  objects: Array<{ oid: string; type: string; bytes: number; path: string }>;
}

/** A contract file that can take the identity of a folder that declares none, as it is committed now. */
export interface Declaration { path: string; content: (rootNodeId: string) => string }


export interface FetchOptions { signIn: TransportSignIn; expect?: string }

export interface FetchResult {
  state: "only_here" | "same" | "newer_here" | "newer_there" | "newer_both";
  root_node_id: string;
  url: string;
  /** The folder's main. */
  here: string;
  /** The Space's newest commit, now among the folder's objects, or null when it has none. */
  there: string | null;
}

export interface CommittedFile { path: string; bytes: number; oid: string }

export interface SpaceTransport {
  /** The folder's main commit, read once when the transport opened. Everything here is about this commit. */
  readonly head: string;
  /** What that commit declares. */
  readonly identity: CommittedRootIdentity;
  files(): CommittedFile[];
  contents(oids: string[]): Map<string, string>;
  /** The folder's origin, read as a line of data: for refusals and local bookkeeping, never as a destination. */
  originUrl(): string | null;
  /** Record a Space's address as the folder's origin, after a first send. */
  setOrigin(url: string): boolean;
  send(options: SendOptions): SendResult;
  fetch(options: FetchOptions): FetchResult;
  /** The Space's newest commit, with its history brought into the scratch repository only: the folder is not written. */
  peek(options: FetchOptions): Peek;
  contains(older: string, newer: string): boolean;
  mergeBase(a: string, b: string): string | null;
  /** Commits in `to` that `from` lacks; every commit of `to` when `from` is null. */
  count(from: string | null, to: string): number;
  /** A commit's files, as `mode oid` by path. */
  tree(commit: string): Map<string, string>;
  /** The author of each commit in the range, newest first, with the paths it changed. */
  history(from: string | null, to: string): Array<{ email: string; paths: string[] }>;
  outgoing(from: string | null): Outgoing;
  /** Raw objects of any type. */
  read(oids: string[], timeoutMs?: number): Map<string, Buffer>;
  /** How many files differ from what is committed, or null when that couldn't be read. */
  notSaved(): number | null;
  /** Where an identity can be written, or why it can't be. */
  declaration(name: string): Declaration | { problem: "not_saved" | "unreadable"; path: string };
  /** Write the identity as one commit of that one file, on top of main. Returns the new commit. */
  declare(declaration: Declaration, rootNodeId: string, author: { name: string; email: string }): string;
  close(): void;
}

/**
 * The environment of a Git child that must not be steered by anything but this call: no global or system config, no
 * credential helper, hooks or fsmonitor, no prompt, no trace. `extra` adds config pairs on top, by GIT_CONFIG_COUNT.
 */
export function isolatedGitEnv(extra: Array<[string, string]> = []): NodeJS.ProcessEnv {
  const env = sanitizedGitEnvironment();
  // An app's own Git keeps what it runs by (GIT_EXEC_PATH, GIT_SSL_CAINFO, GIT_TEMPLATE_DIR); what could watch, prompt,
  // redirect or loosen a send goes.
  for (const key of Object.keys(env)) {
    if (/^GIT_(TRACE|CURL_VERBOSE|ASKPASS|SSH|PROXY|SSL_NO_VERIFY|CONFIG$|CONFIG_PARAMETERS|CONFIG_SYSTEM|REDIRECT|DEFAULT_|NAMESPACE|SHALLOW_FILE|GRAFT_FILE|REPLACE_REF_BASE)/.test(key) || key === "SSH_ASKPASS") delete env[key];
  }
  // TLS trust comes from the app's own GIT_SSL_CAINFO or the system store, never a bundle the CLI inherits. The
  // person's http_proxy, https_proxy, ALL_PROXY and NO_PROXY stay: with TLS verified, a proxy only carries the tunnel.
  for (const key of ["SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE"]) delete env[key];
  const pairs: Array<[string, string]> = [
    ["credential.helper", ""], ["core.askPass", ""], ["core.hooksPath", "/dev/null"], ["core.fsmonitor", "false"],
    ["protocol.allow", "never"], ["protocol.https.allow", "always"],
    // Borrowed objects bring neighbours Git would consult. Without this, a fetch runs `git for-each-ref` inside the
    // folder, under its config; and a planted commit graph or bitmap could misstate what is already there.
    ["core.alternateRefsCommand", "true"], ["core.commitGraph", "false"], ["core.multiPackIndex", "false"], ["pack.useBitmaps", "false"],
    ["gc.auto", "0"], ["maintenance.auto", "false"],
    ...extra,
  ];
  return {
    ...env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_CONFIG_COUNT: String(pairs.length),
    ...Object.fromEntries(pairs.flatMap(([key, value], i) => [[`GIT_CONFIG_KEY_${i}`, key], [`GIT_CONFIG_VALUE_${i}`, value]])),
  };
}

/** A line that carries a conversation number: the trailer's key and one token, wherever it sits in the message. */
const CONVERSATION_LINE = /^conversation:[ \t]*[^ \t\r\n]+[ \t]*\r?(?:\n|$)/gim;

/** A raw commit's headers and message, byte for byte (latin1 keeps every byte). */
function splitCommit(raw: Buffer): { headers: string; message: string } {
  const text = raw.toString("latin1");
  const at = text.indexOf("\n\n");
  return at < 0 ? { headers: text, message: "" } : { headers: text.slice(0, at), message: text.slice(at + 2) };
}

export function carriesConversationNumber(raw: Buffer): boolean {
  return splitCommit(raw).message.search(CONVERSATION_LINE) !== -1;
}

export interface Run { ok: boolean; stdout: Buffer; text: string; stderr: string }

export function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = isolatedGitEnv(), input?: string | Buffer, timeout?: number): Run {
  const r = spawnSync(gitBinary(), args, { cwd, env, input, maxBuffer: MAX_OUTPUT, ...(timeout === undefined ? {} : { timeout, killSignal: "SIGKILL" }) });
  if (r.error) throw new TransportError("git", `Git couldn't run: ${r.error.message}`);
  const stdout = r.stdout ?? Buffer.alloc(0);
  return { ok: r.status === 0, stdout, text: stdout.toString("utf8").trim(), stderr: (r.stderr ?? Buffer.alloc(0)).toString("utf8") };
}

// ─── The folder, read as files ─────────────────────────────────────

function readText(path: string): string | null {
  try { return readFileSync(path, "utf8"); } catch { return null; }
}

function readRef(gitDir: string, ref: string): string | null {
  const loose = readText(join(gitDir, ...ref.split("/")));
  if (loose !== null) return loose.trim();
  for (const line of (readText(join(gitDir, "packed-refs")) ?? "").split("\n")) {
    const [id, name] = line.trim().split(" ");
    if (name === ref) return id;
  }
  return null;
}

/** The folder's `.git` and the commit its main is at, with no Git process. Anything unusual is refused, not guessed. */
function readFolder(folder: string): { gitDir: string; head: string } {
  const gitDir = join(folder, ".git");
  const stat = lstatSync(gitDir, { throwIfNoEntry: false });
  if (!stat) throw new TransportError("not_git", "This folder isn't a Git repository yet.");
  if (!stat.isDirectory() || existsSync(join(gitDir, "commondir")))
    throw new TransportError("unsupported", "This folder keeps its history somewhere else (a linked or nested checkout), which can't be sent from yet.");
  if (existsSync(join(gitDir, "shallow"))) throw new TransportError("unsupported", "This folder holds only part of its history, which can't be sent from yet.");
  if (existsSync(join(gitDir, "reftable"))) throw new TransportError("unsupported", "This folder stores its branches in a format that can't be sent from yet.");
  if (readText(join(gitDir, "HEAD"))?.trim() !== `ref: ${MAIN}`)
    throw new TransportError("not_main", "This folder's branch isn't main, which is the one IdeaSpaces keeps.");
  const head = readRef(gitDir, MAIN);
  if (head === null) throw new TransportError("no_commits", "This folder has nothing committed yet.");
  if (!COMMIT_ID.test(head)) throw new TransportError("unsupported", "This folder's main is recorded in a form that can't be sent from.");
  return { gitDir, head };
}

// ─── Writing back, as files ────────────────────────────────────────

/** A path under `.git` to write: refused when any step is a link, so nothing is written anywhere else. */
function placeIn(gitDir: string, parts: string[]): string {
  let at = gitDir;
  parts.forEach((part, i) => {
    at = join(at, part);
    const stat = lstatSync(at, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new TransportError("unsupported", "This folder's history is stored behind a link, so nothing was written to it.");
    if (!stat && i < parts.length - 1) mkdirSync(at);
  });
  return at;
}

/** Copy one object or pack file in, whole or not at all. One already there is left as it is. */
function bringFile(from: string, gitDir: string, parts: string[]): void {
  const to = placeIn(gitDir, parts);
  if (existsSync(to)) return;
  const part = `${to}.${process.pid}.tmp`;
  try {
    copyFileSync(from, part);
    renameSync(part, to);
  } finally { try { unlinkSync(part); } catch { /* renamed or never made */ } }
}

/** Move a ref under Git's own lock file; with `from`, only while the ref is still there. False when it wasn't moved. */
function writeRef(gitDir: string, ref: string, id: string, from?: string): boolean {
  let lock: string;
  let path: string;
  try {
    path = placeIn(gitDir, ref.split("/"));
    lock = `${path}.lock`;
    writeFileSync(lock, `${id}\n`, { flag: "wx" });
  } catch { return false; } // Someone else holds the lock, which stays theirs.
  try {
    if (from === undefined || readRef(gitDir, ref) === from) {
      renameSync(lock, path);
      return true;
    }
  } catch { /* the lock goes below */ }
  rmSync(lock, { force: true });
  return false;
}

// ─── The scratch repository ────────────────────────────────────────

function inside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function makeScratch(folder: string, gitDir: string): string {
  const named = process.env[SCRATCH_DIR_ENV];
  if (named !== undefined && !isAbsolute(named)) throw new TransportError("scratch", `${SCRATCH_DIR_ENV} must be an absolute path.`);
  let scratch: string;
  try {
    const parent = realpathSync.native(named ?? tmpdir());
    if (inside(realpathSync.native(folder), parent)) throw new TransportError("scratch", "The temporary folder for sending can't be inside the folder being sent.");
    scratch = mkdtempSync(join(parent, "ideaspaces-send-"));
  } catch (err) {
    if (err instanceof TransportError) throw err;
    throw new TransportError("scratch", `No temporary folder could be made for sending (${(err as NodeJS.ErrnoException).code ?? "unknown error"}).`);
  }
  try {
    // No template: nothing, hooks included, comes into the scratch repository from anywhere.
    if (!run(scratch, ["init", "-q", "--bare", "--template=", scratch]).ok) throw new TransportError("scratch", "The temporary repository for sending couldn't be made.");
    const objects = join(gitDir, "objects");
    if (/[\r\n]/.test(objects)) throw new TransportError("unsupported", "This folder's path has a line break in it.");
    mkdirSync(join(scratch, "objects", "info"), { recursive: true });
    writeFileSync(join(scratch, "objects", "info", "alternates"), `${sep === "\\" ? objects.replaceAll("\\", "/") : objects}\n`);
    return scratch;
  } catch (err) {
    rmSync(scratch, { recursive: true, force: true });
    throw err;
  }
}

/**
 * Whether Git itself says the sign-in was rejected: its own `fatal:` line, from the line's start. What the service says
 * arrives as `remote:` lines and can quote anything, so it never counts.
 */
export function gitRejectedSignIn(stderr: string): boolean {
  return stderr.split("\n").some((line) =>
    /^fatal: (Authentication failed for '|could not read (Username|Password) for '|unable to access '[^']*': The requested URL returned error: 401\b)/.test(line));
}

/** Why a request to the Space failed, in our words. */
export function refusal(result: Run): TransportError {
  // An app reads a rejected sign-in from the exit code (host-signal.ts), and Git's requests are not the API's.
  if (isHostAuth() && gitRejectedSignIn(result.stderr)) noteSignInRefused();
  const all = `${result.text}\n${result.stderr}`;
  if (/size cap|too large|exceeds/i.test(result.stderr)) return new TransportError("too_large", "A file is larger than IdeaSpaces takes.");
  if (/\[rejected\][^\n]*\((non-fast-forward|fetch first)\)/.test(all))
    return new TransportError("newer_there", "IdeaSpaces has changes this folder doesn't, and sending never replaces them. Bring them in first.");
  if (/\[remote rejected\]/.test(all)) return new TransportError("refused", "IdeaSpaces turned the send down.");
  if (/returned error: 401|Authentication failed|could not read (Username|Password)|terminal prompts disabled/i.test(all))
    return new TransportError("unauthorized", "The sign-in was refused.");
  if (/returned error: 403/.test(all)) return new TransportError("forbidden", "This sign-in may not do that in this repo.");
  if (/returned error: 404|repository .*not found/i.test(all)) return new TransportError("not_there", "This repo isn't on IdeaSpaces, or this sign-in can't see it.");
  if (/unable to access|could not resolve|failed to connect|couldn't connect|timed out/i.test(all))
    return new TransportError("unreachable", "IdeaSpaces couldn't be reached.");
  return new TransportError("refused", "IdeaSpaces turned the request down.");
}

/** The address of one Space and the environment that carries the sign-in to it, and to nothing else. */
export function route(signIn: TransportSignIn, rootNodeId: string): { url: string; env: NodeJS.ProcessEnv } {
  // The Git service beside the sign-in's own API: never an IS_GIT_URL from the environment.
  const url = canonicalGitUrl(signIn.apiUrl, rootNodeId, "");
  const loopback = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(url);
  if (!url.startsWith("https://") && !loopback) throw new TransportError("address", "IdeaSpaces' Git address isn't https. Nothing was sent.");
  const basic = Buffer.from(`ideaspaces:${signIn.apiKey}`).toString("base64");
  const env = isolatedGitEnv([
    // A loopback test service speaks http; nothing else may.
    ...(loopback ? [["protocol.http.allow", "always"] as [string, string]] : []),
    [`http.${url}.sslVerify`, "true"],
    [`http.${url}.followRedirects`, "false"],
    [`http.${url}.extraHeader`, `Authorization: Basic ${basic}`],
  ]);
  // Git's messages are read above, so they are asked for untranslated.
  return { url, env: { ...env, LC_ALL: "C" } };
}

/** Open the transport for one folder, which must be a repository's root. Call `close` when done. */
export function openSpaceTransport(folder: string): SpaceTransport {
  const { gitDir, head } = readFolder(folder);
  const scratch = makeScratch(folder, gitDir);
  const close = () => rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const git = (args: string[], env?: NodeJS.ProcessEnv, input?: string | Buffer, timeout?: number) => run(scratch, [`--git-dir=${scratch}`, ...args], env, input, timeout);
  const must = (args: string[], env?: NodeJS.ProcessEnv, input?: string | Buffer, timeout?: number): Run => {
    const r = git(args, env, input, timeout);
    if (!r.ok) throw new TransportError("git", "This folder's history couldn't be read.");
    return r;
  };
  const blob = (path: string): string | null => {
    const r = git(["cat-file", "blob", `${head}:${path}`]);
    return r.ok ? r.stdout.toString("utf8") : null;
  };

  let identity: CommittedRootIdentity;
  try {
    if (!git(["cat-file", "-e", `${head}^{commit}`]).ok) throw new TransportError("git", "This folder's history couldn't be read.");
    identity = rootIdentityOfContracts(blob("_agent/agreement.md"), blob("_agent/foundation.md"));
  } catch (err) { close(); throw err; }

  const originUrl = (): string | null => {
    // `--file` reads that one file as data: no include is followed and nothing in it applies to this process.
    const r = git(["config", "--file", join(gitDir, "config"), "--no-includes", "--get", "remote.origin.url"]);
    return r.ok && r.text ? r.text : null;
  };

  /** Which repo this commit is, and so where it goes. */
  const space = (expect?: string, created?: string): string => {
    if (identity.problem) throw new TransportError("identity", "This folder doesn't say clearly which repo it is: its Agreement and its Foundation disagree, or the root_node_id isn't valid. There is nowhere to send it. Nothing was sent.");
    const id = identity.rootNodeId ?? created;
    if (!id) throw new TransportError("no_identity", "This folder's Agreement doesn't say which repo it is (root_node_id), so there is nowhere to send it.");
    if (expect !== undefined && expect !== id) throw new TransportError("other_space", "This folder declares a different repo from the one that was checked. Nothing was sent.");
    return id;
  };

  /** What `git fetch` would do for a person's own tools: move origin/main, when origin is this very Space. */
  const noteThere = (signIn: TransportSignIn, rootNodeId: string, id: string) => {
    const origin = originUrl();
    if (origin && rootNodeIdFromGitUrl(origin, signIn.apiUrl) === rootNodeId) writeRef(gitDir, "refs/remotes/origin/main", id);
  };

  const newest = (url: string, env: NodeJS.ProcessEnv): string | null => {
    const r = git(["ls-remote", url, MAIN], env);
    if (!r.ok) throw refusal(r);
    const id = r.text.split("\n").map((line) => line.split("\t")).find(([, name]) => name === MAIN)?.[0];
    return id && COMMIT_ID.test(id) ? id : null;
  };

  /** One empty commit under the person on top of `tip`, or null when it is already theirs. Made in the scratch repository. */
  const underName = (author: NonNullable<SendOptions["author"]>, tip: string): string | null => {
    if (git(["log", "-1", "--format=%ae", tip]).text === author.email) return null;
    const commit = git([...NEVER_GUESS, "-c", `user.email=${author.email}`, "-c", `user.name=${author.name}`, "commit-tree", "-p", tip, "-m", author.message, `${tip}^{tree}`]);
    if (!commit.ok || !COMMIT_ID.test(commit.text)) throw new TransportError("git", "The commit under your name couldn't be made. Nothing was sent.");
    return commit.text;
  };

  const contains = (older: string, newer: string) => git(["merge-base", "--is-ancestor", older, newer]).ok;
  const range = (from: string | null, to: string) => (from === null ? [to] : [to, `^${from}`]);
  const count = (from: string | null, to: string) => Number(must(["rev-list", "--count", ...range(from, to)]).text);

  /** Bring the Space's `there` into the scratch repository, where only what is new crosses. */
  const intoScratch = (url: string, env: NodeJS.ProcessEnv, there: string, keepPack: boolean) => {
    must(["update-ref", "refs/heads/here", head]);
    const fetched = git([...(keepPack ? ["-c", "fetch.unpackLimit=1", "-c", "transfer.unpackLimit=1"] : []), "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", url, `${MAIN}:refs/heads/there`], env);
    if (!fetched.ok) throw refusal(fetched);
    if (git(["rev-parse", "--verify", "refs/heads/there"]).text !== there)
      throw new TransportError("unreachable", "The repo changed while it was being brought in. Try again.");
  };

  const read = (oids: string[], timeoutMs?: number): Map<string, Buffer> => {
    const found = new Map<string, Buffer>();
    if (!oids.length) return found;
    const r = must(["cat-file", "--batch"], undefined, `${oids.join("\n")}\n`, timeoutMs);
    let at = 0;
    while (at < r.stdout.length) {
      const end = r.stdout.indexOf("\n", at);
      const [oid, type, size] = r.stdout.subarray(at, end).toString("utf8").split(" ");
      if (type === "missing" || size === undefined) throw new TransportError("git", "This folder's history couldn't be read.");
      found.set(oid, r.stdout.subarray(end + 1, end + 1 + Number(size)));
      at = end + 1 + Number(size) + 1;
    }
    if (found.size !== new Set(oids).size) throw new TransportError("git", "This folder's history couldn't be read.");
    return found;
  };

  /** Copy the loose objects made here into the folder. One the folder already holds isn't loose here. */
  const bringLoose = (ids: string[]) => {
    for (const id of ids) {
      const from = join(scratch, "objects", id.slice(0, 2), id.slice(2));
      if (existsSync(from)) bringFile(from, gitDir, ["objects", id.slice(0, 2), id.slice(2)]);
    }
  };

  /**
   * The commits the Space lacks, rewritten without their conversation lines. Tree, author, committer, dates and the rest
   * of each message stay byte for byte; parents follow. A commit the Space has is never in the range, so never touched.
   */
  const withoutNumbers = (from: string | null): { tip: string; made: string[]; stripped: number; unsigned: number } => {
    const ids = must(["rev-list", "--reverse", "--topo-order", ...range(from, head)]).text.split("\n").filter(Boolean);
    const raw = read(ids);
    const renamed = new Map<string, string>();
    let stripped = 0;
    let unsigned = 0;
    for (const id of ids) {
      const { headers, message } = splitCommit(raw.get(id)!);
      const carries = message.search(CONVERSATION_LINE) !== -1;
      let moved = false;
      let next = headers.replace(/^parent ([0-9a-f]{40})$/gm, (line, parent: string) => {
        const now = renamed.get(parent);
        if (!now) return line;
        moved = true;
        return `parent ${now}`;
      });
      if (!carries && !moved) continue;
      // A signature covers the bytes that just changed, so it can't be kept.
      const without = next.replace(/\ngpgsig(?:-sha256)? [^\n]*(?:\n [^\n]*)*/g, "");
      if (without !== next) unsigned += 1;
      next = without;
      const said = carries ? message.replace(CONVERSATION_LINE, "").replace(/(\r?\n){2,}$/, "$1") : message;
      if (carries) stripped += 1;
      const made = must(["hash-object", "-w", "--stdin", "-t", "commit"], undefined, Buffer.from(`${next}\n\n${said}`, "latin1")).text;
      renamed.set(id, made);
    }
    return { tip: renamed.get(head) ?? head, made: [...renamed.values()], stripped, unsigned };
  };

  const folderIndex = join(gitDir, "index");
  const onIndex = (index: string): NodeJS.ProcessEnv => ({ ...isolatedGitEnv(), GIT_INDEX_FILE: index });
  const plain = (text: string) => text.replaceAll("\r\n", "\n");

  /** Whether the work tree and index hold `path` exactly as it is committed, through no link. */
  const asCommitted = (path: string): boolean => {
    let at = folder;
    for (const part of path.split("/")) {
      at = join(at, part);
      if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
    }
    const worktree = readText(at);
    const committed = blob(path);
    if (worktree === null ? committed !== null : committed === null || plain(worktree) !== plain(committed)) return false;
    if (lstatSync(folderIndex, { throwIfNoEntry: false })?.isSymbolicLink() || existsSync(`${folderIndex}.lock`)) return false;
    const staged = git(["ls-files", "-s", "--", path], onIndex(folderIndex));
    const inHead = git(["ls-tree", head, "--", path]);
    if (!staged.ok || !inHead.ok) return false;
    const [mode, oid] = staged.text.split(/\s+/);
    const [headMode, , headOid] = inHead.text.split(/\s+/);
    return staged.text === "" ? inHead.text === "" : mode === headMode && oid === headOid;
  };

  return {
    head,
    identity,
    originUrl,
    close,
    contains,
    count,
    read,

    mergeBase(a, b) {
      const r = git(["merge-base", a, b]);
      return r.ok && COMMIT_ID.test(r.text) ? r.text : null;
    },

    tree(commit) {
      const files = new Map<string, string>();
      for (const entry of must(["ls-tree", "-r", "-z", "--full-tree", commit]).stdout.toString("utf8").split("\0").filter(Boolean)) {
        const tab = entry.indexOf("\t");
        const [mode, , oid] = entry.slice(0, tab).split(" ");
        files.set(entry.slice(tab + 1), `${mode} ${oid}`);
      }
      return files;
    },

    history(from, to) {
      const out = must(["log", "--no-renames", "--name-only", "--format=%x01%ae%x02", "-z", ...range(from, to)]).stdout.toString("utf8");
      return out.split("\x01").slice(1).map((entry) => {
        const [email, rest = ""] = entry.split("\x02");
        return { email, paths: rest.split("\0").map((path) => path.replace(/^\n+/, "")).filter(Boolean) };
      });
    },

    outgoing(from) {
      const commits = must(["rev-list", ...range(from, head)]).text.split("\n").filter(Boolean);
      const paths = new Map<string, string>();
      for (const line of must(["rev-list", "--objects", ...range(from, head)]).stdout.toString("utf8").split("\n").filter(Boolean)) {
        const space = line.indexOf(" ");
        paths.set(space < 0 ? line : line.slice(0, space), space < 0 ? "" : line.slice(space + 1));
      }
      const sizes = paths.size ? must(["cat-file", "--batch-check"], undefined, `${[...paths.keys()].join("\n")}\n`).text.split("\n") : [];
      const objects = sizes.map((line) => {
        const [oid, type, size] = line.split(" ");
        if (size === undefined) throw new TransportError("git", "This folder's history couldn't be read.");
        return { oid, type, bytes: Number(size), path: paths.get(oid) ?? "" };
      });
      if (objects.length !== paths.size) throw new TransportError("git", "This folder's history couldn't be read.");
      return { commits, objects };
    },

    notSaved() {
      const index = join(scratch, "index-copy");
      try {
        if (existsSync(folderIndex)) copyFileSync(folderIndex, index);
        must(["update-ref", MAIN, head]);
        must(["symbolic-ref", "HEAD", MAIN]);
        // The scratch repository's settings, so no filter, hook or monitor of the folder's runs; no submodule is entered.
        const r = run(scratch, [`--git-dir=${scratch}`, `--work-tree=${folder}`, "-c", "core.bare=false", "-c", `core.excludesFile=${join(gitDir, "info", "exclude")}`,
          "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=all"], onIndex(index));
        return r.ok ? r.stdout.toString("utf8").split("\0").filter(Boolean).length : null;
      } catch { return null; }
      finally { rmSync(index, { force: true }); }
    },

    declaration(name) {
      const [agreement, foundation] = ["_agent/agreement.md", "_agent/foundation.md"];
      // The contract the folder already has takes the line: a new Agreement beside a Foundation would replace it as the frame.
      const path = blob(agreement) === null && !existsSync(join(folder, agreement)) && blob(foundation) !== null ? foundation : agreement;
      if (!asCommitted(path)) return { problem: "not_saved", path };
      const before = blob(path);
      const bare = (id: string) => `---\nname: ${JSON.stringify(name)}\nroot_node_id: ${id}\n---\n`;
      if (before === null) return { path, content: bare };
      const syntax = inspectFrontmatterSyntax(before).status;
      if (syntax === "valid") return { path, content: (id) => declareRootIdentity(before, id) };
      if (!before.startsWith("---")) return { path, content: (id) => `${bare(id)}${before}` };
      return { problem: "unreadable", path };
    },

    declare({ path, content }, rootNodeId, author) {
      const text = content(rootNodeId);
      const made = must(["hash-object", "-w", "--stdin"], undefined, text).text;
      const index = join(scratch, "index-declare");
      must(["read-tree", head], onIndex(index));
      must(["update-index", "--add", "--cacheinfo", `100644,${made},${path}`], onIndex(index));
      const tree = must(["write-tree"], onIndex(index)).text;
      const commit = must([...NEVER_GUESS, "-c", `user.email=${author.email}`, "-c", `user.name=${author.name}`, "commit-tree", "-p", head, "-m", "Say which repo this is on IdeaSpaces", tree]).text;
      if (!asCommitted(path)) throw new TransportError("git", "The folder changed while its identity was being written.");
      bringLoose(must(["rev-list", "--objects", commit, `^${head}`]).text.split("\n").map((line) => line.split(" ")[0]));
      if (!writeRef(gitDir, MAIN, commit, head)) throw new TransportError("git", "The folder changed while its identity was being written.");
      // The one path in the folder's index and work tree, so nothing else the person staged or edited moves.
      must(["update-index", "--add", "--cacheinfo", `100644,${made},${path}`], onIndex(folderIndex));
      mkdirSync(join(folder, "_agent"), { recursive: true });
      writeFileSync(join(folder, ...path.split("/")), text);
      return commit;
    },

    peek({ signIn, expect }) {
      const rootNodeId = space(expect);
      const { url, env } = route(signIn, rootNodeId);
      const there = newest(url, env);
      if (there !== null && !git(["cat-file", "-e", `${there}^{commit}`]).ok) intoScratch(url, env, there, false);
      return { root_node_id: rootNodeId, url, there };
    },

    files() {
      const r = git(["ls-tree", "-r", "-l", "-z", head]);
      if (!r.ok) throw new TransportError("git", "This folder's history couldn't be read.");
      return r.stdout.toString("utf8").split("\0").filter(Boolean).flatMap((entry) => {
        const tab = entry.indexOf("\t");
        const [, type, oid, size] = entry.slice(0, tab).split(/ +/);
        return type === "blob" ? [{ path: entry.slice(tab + 1), bytes: Number(size), oid }] : [];
      });
    },

    contents(oids) {
      const found = new Map<string, string>();
      if (!oids.length) return found;
      const r = git(["cat-file", "--batch"], undefined, `${oids.join("\n")}\n`);
      if (!r.ok) throw new TransportError("git", "This folder's history couldn't be read.");
      let at = 0;
      while (at < r.stdout.length) {
        const end = r.stdout.indexOf("\n", at);
        const [oid, type, size] = r.stdout.subarray(at, end).toString("utf8").split(" ");
        if (type !== "blob") throw new TransportError("git", "This folder's history couldn't be read.");
        found.set(oid, r.stdout.subarray(end + 1, end + 1 + Number(size)).toString("utf8"));
        at = end + 1 + Number(size) + 1;
      }
      return found;
    },

    setOrigin(url) {
      const config = join(gitDir, "config");
      if (lstatSync(config, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
      return ([["remote.origin.url", url], ["remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"], ["branch.main.remote", "origin"], ["branch.main.merge", MAIN]] as const)
        .every(([key, value]) => git(["config", "--file", config, key, value]).ok);
    },

    send({ signIn, expect, created, author, from: checked, strip }) {
      const rootNodeId = space(expect, created);
      const { url, env } = route(signIn, rootNodeId);
      const from = newest(url, env);
      if (checked !== undefined && from !== checked)
        throw new TransportError("newer_there", "IdeaSpaces changed while this was being sent. Nothing was sent.");
      const done = { root_node_id: rootNodeId, url, from };
      if (from === head) {
        noteThere(signIn, rootNodeId, head);
        return { ...done, status: "same", to: head, commit_added: false, folder_advanced: true, count: 0, stripped: 0, unsigned: 0 };
      }
      const rewritten = strip ? withoutNumbers(from) : { tip: head, made: [], stripped: 0, unsigned: 0 };
      const added = author ? underName(author, rewritten.tip) : null;
      const to = added ?? rewritten.tip;
      // One commit to main, with no `+`, --force or empty source: it only ever adds on top of what is there.
      const push = git(["push", "--porcelain", "--no-verify", url, `${to}:${MAIN}`], env);
      if (!push.ok) throw refusal(push);

      let advanced = true;
      if (to !== head) {
        try {
          bringLoose([...rewritten.made, ...(added ? [added] : [])]);
          // What a rewrite replaced stays findable.
          if (rewritten.made.length) writeRef(gitDir, "refs/ideaspaces/before-strip", head);
          advanced = writeRef(gitDir, MAIN, to, head);
        } catch { advanced = false; }
      }
      noteThere(signIn, rootNodeId, to);
      // A Space with history this scratch repository can't see counts as one commit, never as the whole past.
      const sent = from === null || git(["cat-file", "-e", `${from}^{commit}`]).ok ? count(from, to) : 1;
      return { ...done, status: "sent", to, commit_added: added !== null, folder_advanced: advanced, count: sent, stripped: rewritten.stripped, unsigned: rewritten.unsigned };
    },

    fetch({ signIn, expect }) {
      const rootNodeId = space(expect);
      const { url, env } = route(signIn, rootNodeId);
      const there = newest(url, env);
      const done = { root_node_id: rootNodeId, url, here: head, there };
      if (there === null) return { ...done, state: "only_here" };
      if (there !== head) {
        // Kept as a pack, which can be copied whole.
        intoScratch(url, env, there, true);
        const packs = join(scratch, "objects", "pack");
        // The index last: Git sees a pack only once its index is there.
        for (const suffix of [".pack", ".rev", ".idx"]) {
          for (const name of existsSync(packs) ? readdirSync(packs) : []) {
            if (name.startsWith("pack-") && name.endsWith(suffix)) bringFile(join(packs, name), gitDir, ["objects", "pack", name]);
          }
        }
      }
      noteThere(signIn, rootNodeId, there);
      const state = there === head ? "same" : contains(head, there) ? "newer_there" : contains(there, head) ? "newer_here" : "newer_both";
      return { ...done, state };
    },
  };
}
