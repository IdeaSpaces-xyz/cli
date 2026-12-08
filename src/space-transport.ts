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
 * - What comes back to the folder (a fetched pack, the commit under the person's name, a ref) is
 *   written as files.
 *
 * A caller that needs the folder's root finds `.git` by walking up; `git rev-parse` would read the
 * folder's config.
 *
 * Where the scratch repository goes: `IDEASPACES_SCRATCH_DIR` when the app names one (a place the
 * agent can't write), else the system's temporary folder.
 */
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
import { rootIdentityOfContracts, type CommittedRootIdentity } from "./root-identity.js";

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
  /** False only when a commit was added and the folder's main had moved or was locked, so it wasn't advanced. */
  folder_advanced: boolean;
}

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

interface Run { ok: boolean; stdout: Buffer; text: string; stderr: string }

function run(cwd: string, args: string[], env: NodeJS.ProcessEnv = isolatedGitEnv(), input?: string): Run {
  const r = spawnSync(gitBinary(), args, { cwd, env, input, maxBuffer: MAX_OUTPUT });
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
function refusal(result: Run): TransportError {
  // An app reads a rejected sign-in from the exit code (host-signal.ts), and Git's requests are not the API's.
  if (isHostAuth() && gitRejectedSignIn(result.stderr)) noteSignInRefused();
  const all = `${result.text}\n${result.stderr}`;
  if (/size cap|too large|exceeds/i.test(result.stderr)) return new TransportError("too_large", "A file is larger than IdeaSpaces takes.");
  if (/\[rejected\][^\n]*\((non-fast-forward|fetch first)\)/.test(all))
    return new TransportError("newer_there", "IdeaSpaces has changes this folder doesn't, and sending never replaces them. Bring them in first.");
  if (/\[remote rejected\]/.test(all)) return new TransportError("refused", "IdeaSpaces turned the send down.");
  if (/returned error: 401|Authentication failed|could not read (Username|Password)|terminal prompts disabled/i.test(all))
    return new TransportError("unauthorized", "The sign-in was refused.");
  if (/returned error: 403/.test(all)) return new TransportError("forbidden", "This sign-in may not do that in this Space.");
  if (/returned error: 404|repository .*not found/i.test(all)) return new TransportError("not_there", "This Space isn't on IdeaSpaces, or this sign-in can't see it.");
  if (/unable to access|could not resolve|failed to connect|couldn't connect|timed out/i.test(all))
    return new TransportError("unreachable", "IdeaSpaces couldn't be reached.");
  return new TransportError("refused", "IdeaSpaces turned the request down.");
}

/** The address of one Space and the environment that carries the sign-in to it, and to nothing else. */
function route(signIn: TransportSignIn, rootNodeId: string): { url: string; env: NodeJS.ProcessEnv } {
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
  const git = (args: string[], env?: NodeJS.ProcessEnv, input?: string) => run(scratch, [`--git-dir=${scratch}`, ...args], env, input);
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

  /** Which Space this commit is, and so where it goes. */
  const space = (expect?: string, created?: string): string => {
    if (identity.problem) throw new TransportError("identity", "This folder's Agreement and its identity don't agree, so there is no one Space to send to.");
    const id = identity.rootNodeId ?? created;
    if (!id) throw new TransportError("no_identity", "This folder's Agreement doesn't say which Space it is (root_node_id), so there is nowhere to send it.");
    if (expect !== undefined && expect !== id) throw new TransportError("other_space", "This folder declares a different Space from the one that was checked. Nothing was sent.");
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

  /** One empty commit under the person on top of head, or null when head is already theirs. Made in the scratch repository. */
  const underName = (author: NonNullable<SendOptions["author"]>): string | null => {
    if (git(["log", "-1", "--format=%ae", head]).text === author.email) return null;
    const commit = git([...NEVER_GUESS, "-c", `user.email=${author.email}`, "-c", `user.name=${author.name}`, "commit-tree", "-p", head, "-m", author.message, `${head}^{tree}`]);
    if (!commit.ok || !COMMIT_ID.test(commit.text)) throw new TransportError("git", "The commit under your name couldn't be made. Nothing was sent.");
    return commit.text;
  };

  return {
    head,
    identity,
    originUrl,
    close,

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

    send({ signIn, expect, created, author }) {
      const rootNodeId = space(expect, created);
      const { url, env } = route(signIn, rootNodeId);
      const from = newest(url, env);
      const done = { root_node_id: rootNodeId, url, from };
      if (from === head) {
        noteThere(signIn, rootNodeId, head);
        return { ...done, status: "same", to: head, commit_added: false, folder_advanced: true };
      }
      const added = author ? underName(author) : null;
      const to = added ?? head;
      // One commit to main, with no `+`, --force or empty source: it only ever adds on top of what is there.
      const push = git(["push", "--porcelain", "--no-verify", url, `${to}:${MAIN}`], env);
      if (!push.ok) throw refusal(push);

      let advanced = true;
      if (added) {
        try {
          bringFile(join(scratch, "objects", added.slice(0, 2), added.slice(2)), gitDir, ["objects", added.slice(0, 2), added.slice(2)]);
          advanced = writeRef(gitDir, MAIN, added, head);
        } catch { advanced = false; }
      }
      noteThere(signIn, rootNodeId, to);
      return { ...done, status: "sent", to, commit_added: added !== null, folder_advanced: advanced };
    },

    fetch({ signIn, expect }) {
      const rootNodeId = space(expect);
      const { url, env } = route(signIn, rootNodeId);
      const there = newest(url, env);
      const done = { root_node_id: rootNodeId, url, here: head, there };
      if (there === null) return { ...done, state: "only_here" };
      if (there !== head) {
        // Naming what is already here, so only what is new crosses; kept as a pack, which can be copied whole.
        if (!git(["update-ref", "refs/heads/here", head]).ok) throw new TransportError("git", "This folder's history couldn't be read.");
        const fetched = git(["-c", "fetch.unpackLimit=1", "-c", "transfer.unpackLimit=1", "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", url, `${MAIN}:refs/heads/there`], env);
        if (!fetched.ok) throw refusal(fetched);
        const got = git(["rev-parse", "--verify", "refs/heads/there"]).text;
        if (got !== there) throw new TransportError("unreachable", "The Space changed while it was being fetched. Try again.");
        const packs = join(scratch, "objects", "pack");
        // The index last: Git sees a pack only once its index is there.
        for (const suffix of [".pack", ".rev", ".idx"]) {
          for (const name of existsSync(packs) ? readdirSync(packs) : []) {
            if (name.startsWith("pack-") && name.endsWith(suffix)) bringFile(join(packs, name), gitDir, ["objects", "pack", name]);
          }
        }
      }
      noteThere(signIn, rootNodeId, there);
      const contains = (older: string, newer: string) => git(["merge-base", "--is-ancestor", older, newer]).ok;
      const state = there === head ? "same" : contains(head, there) ? "newer_there" : contains(there, head) ? "newer_here" : "newer_both";
      return { ...done, state };
    },
  };
}
