/**
 * Local git operations for the CLI's capture verbs.
 *
 * The safety core is {@link commitPaths}: it commits **only** the paths passed
 * to it, never a bare `git commit` that would sweep the user's other staged
 * work into a capture commit. Every mutating path through the CLI funnels
 * here so that rule lives in exactly one place.
 *
 * Synchronous (spawnSync) to match the rest of the CLI — these are short-lived
 * one-shot invocations. The protocol's async `gitState` covers the read side; this
 * module owns the writes git can't do read-only.
 */

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isIdeaspacePath } from "@ideaspaces/protocol";

export class GitError extends Error {}
/** A save stopped because nothing says who signs it. Its message is the person's sentence, whole. */
export class UnsignedError extends GitError {}

/**
 * Normalizes a git binary path: resolves relative paths containing path separators
 * to absolute paths, preserving bare executable names (e.g. "git") for PATH lookup.
 */
export function normalizeGitBin(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new Error("--git-bin requires a path argument");
  return trimmed.includes("/") || trimmed.includes("\\") ? resolve(trimmed) : trimmed;
}

/**
 * Resolved git binary executable path. Honors IDEASPACES_GIT_BIN when set,
 * otherwise defaults to "git" (PATH lookup).
 */
export function gitBinary(): string {
  const envBin = process.env.IDEASPACES_GIT_BIN;
  if (!envBin || !envBin.trim()) return "git";
  return normalizeGitBin(envBin);
}

/** Settings every local Git call of the CLI starts with, so a call goes the same way in every folder. */
const CALL_SETTINGS: ReadonlyArray<readonly [string, string]> = [["core.fsmonitor", "false"], ["log.showSignature", "false"]];

/**
 * `env` with {@link CALL_SETTINGS} added after the settings it already carries (GIT_CONFIG_COUNT), so the caller's own
 * pairs stay and the CLI's are read last. A setting that is already the last word on its key isn't added again.
 */
export function withCallSettings(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  let count = /^\d+$/.test(out.GIT_CONFIG_COUNT ?? "") ? Number(out.GIT_CONFIG_COUNT) : 0;
  for (const [key, value] of CALL_SETTINGS) {
    let last: string | undefined;
    for (let i = 0; i < count; i++) if (out[`GIT_CONFIG_KEY_${i}`]?.toLowerCase() === key.toLowerCase()) last = out[`GIT_CONFIG_VALUE_${i}`];
    if (last === value) continue;
    out[`GIT_CONFIG_KEY_${count}`] = key;
    out[`GIT_CONFIG_VALUE_${count}`] = value;
    count += 1;
  }
  out.GIT_CONFIG_COUNT = String(count);
  return out;
}

/**
 * What a command that only reads starts with, for all its Git calls. A remote it is asked to look at, as `map` and
 * `catalog --fetch` do, can still answer.
 */
export const READING_COMMAND: Readonly<Record<string, string>> = { GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0" };

/**
 * For one read: Git answers from what the folder holds, without the network, and writes nothing back. Git before 2.44
 * doesn't know `GIT_NO_LAZY_FETCH`; there, no transport being allowed has the same effect.
 */
export const LOCAL_READ: Readonly<Record<string, string>> = { ...READING_COMMAND, GIT_ALLOW_PROTOCOL: "none" };

/**
 * Put before the verb of a read that compares with the files on disk, so it goes the same way in every folder, and
 * of the CLI's own mark of what was seen. Never for a commit: there the person's own steps run.
 */
export const READ_ONLY: readonly string[] = [
  "-c", "core.hooksPath=/dev/null", "-c", "hook.post-index-change.enabled=false", "-c", "hook.reference-transaction.enabled=false",
];

/**
 * `env` for a call that starts with {@link READ_ONLY}: from Git 2.54 a setting can name a step too, and here each is off
 * by its name, after the settings `env` already has. 2.54 has only the names; later ones also have the events above.
 */
export function namedStepsOff(env: NodeJS.ProcessEnv, cwd?: string): NodeJS.ProcessEnv {
  const out = { ...env };
  const found = spawnSync(gitBinary(), ["config", "-z", "--name-only", "--get-regexp", "^hook\\..*\\.(command|event)$"], { encoding: "utf-8", cwd, env });
  let count = /^\d+$/.test(out.GIT_CONFIG_COUNT ?? "") ? Number(out.GIT_CONFIG_COUNT) : 0;
  for (const name of new Set((found.stdout ?? "").split("\0").filter(Boolean).map((key) => key.slice("hook.".length, key.lastIndexOf("."))))) {
    out[`GIT_CONFIG_KEY_${count}`] = `hook.${name}.enabled`;
    out[`GIT_CONFIG_VALUE_${count}`] = "false";
    count += 1;
  }
  if (count) out.GIT_CONFIG_COUNT = String(count);
  return out;
}

/** Remove ambient repository and identity overrides before a bounded Git operation. */
export function sanitizedGitEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
    "GIT_CONFIG_COUNT",
    "GIT_CONFIG_PARAMETERS",
  ]) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)) delete env[key];
  }
  return { ...withCallSettings(env), ...overrides };
}

/**
 * Git is told never to guess who is writing (the identity contract, rule 3: a tool writes who someone is
 * only from what was witnessed). Put before the verb of every Git call of the CLI that can make a commit:
 * with no name set, Git stops instead of signing with the machine's account and host name.
 * `src/test/git-never-guesses.test.ts` fails on a commit site that leaves it out.
 */
export const NEVER_GUESS: readonly string[] = ["-c", "user.useConfigOnly=true"];

/** What a person does to have their work signed, in the CLI's own verbs. */
export const SIGN_HOW =
  "Have the person who owns this folder set how their changes are signed, then try again. Signing your work does not require sharing it.";

/** What a person reads when a save stops because nothing says who they are. No word of Git. */
export function notSigned(what = "this wasn't saved to history"): string {
  return `Your changes aren't signed yet, so ${what}. Nothing is signed with a guessed name. ${SIGN_HOW}`;
}

/** Ask Git whether both signing identities are usable; inspect status, never translated diagnostics.
 * Called after a signing operation fails, so unsigned fast-forward reads remain allowed.
 */
export function signingIdentityMissing(cwd = process.cwd()): boolean {
  return ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"].some(identity => {
    const result = spawnSync(gitBinary(), [...NEVER_GUESS, "var", identity], { cwd, encoding: "utf8", env: sanitizedGitEnvironment() });
    return result.status !== 0;
  });
}

/** Per-OS install hint, surfaced whenever git is missing from PATH. */
export const GIT_MISSING_HINT =
  "git not found — install it and retry (macOS: `brew install git`; Windows: `winget install Git.Git`; Linux: your package manager).";

/** Repair hint for an executable that exists but cannot run successfully. */
export const GIT_UNUSABLE_HINT =
  "git is present but unusable — on macOS, run `xcode-select --install`; otherwise repair or reinstall Git, then retry.";

export type GitAvailability =
  | { state: "usable"; version: string; path?: string }
  | { state: "absent"; hint: string; path?: string }
  | { state: "unusable"; hint: string; detail: string; exitCode: number | null; path?: string };

/**
 * Distinguish a working Git from an absent executable and a present-but-broken
 * one such as the macOS Command Line Tools shim before its tools are installed.
 */
export function gitAvailability(): GitAvailability {
  const bin = gitBinary();
  const isCustom = bin !== "git";
  const result = spawnSync(bin, ["--version"], { encoding: "utf-8" });
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      const hint = isCustom
        ? `git executable not found at ${bin} — verify the path or check your --git-bin / IDEASPACES_GIT_BIN setting.`
        : GIT_MISSING_HINT;
      return { state: "absent", hint, ...(isCustom ? { path: bin } : {}) };
    }
    return {
      state: "unusable",
      hint: isCustom ? `git at ${bin} could not run: ${result.error.message}` : GIT_UNUSABLE_HINT,
      detail: result.error.message,
      exitCode: result.status,
      ...(isCustom ? { path: bin } : {}),
    };
  }
  if (result.status !== 0) {
    return {
      state: "unusable",
      hint: isCustom ? `git at ${bin} exited with status ${result.status}` : GIT_UNUSABLE_HINT,
      detail:
        (result.stderr ?? "").trim() ||
        (result.stdout ?? "").trim() ||
        `git --version exited ${result.status ?? "without a status"}`,
      exitCode: result.status,
      ...(isCustom ? { path: bin } : {}),
    };
  }
  return { state: "usable", version: (result.stdout ?? "").trim(), ...(isCustom ? { path: bin } : {}) };
}

/** True only when `git --version` exits successfully. */
export function gitAvailable(): boolean {
  return gitAvailability().state === "usable";
}

function git(args: string[], cwd?: string): { ok: boolean; out: string; err: string } {
  const bin = gitBinary();
  const isCustom = bin !== "git";
  const r = spawnSync(bin, args, { encoding: "utf-8", cwd, env: withCallSettings({ ...process.env, GIT_CONFIG_PARAMETERS: undefined }) });
  // ENOENT & friends — git not on PATH. spawnSync sets r.error and leaves
  // status null; surface the actionable hint instead of a blank "git … failed".
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      out: "",
      err: code === "ENOENT"
        ? (isCustom ? `git not found at ${bin} — verify the path or check your --git-bin / IDEASPACES_GIT_BIN setting.` : GIT_MISSING_HINT)
        : `git could not run: ${r.error.message}`,
    };
  }
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

/** Exit code of a git invocation (for `--quiet` diff probes). -1 on spawn error. */
function gitExit(args: string[], cwd?: string, forOne = (env: NodeJS.ProcessEnv) => env): number {
  const r = spawnSync(gitBinary(), args, { encoding: "utf-8", cwd, env: forOne(withCallSettings({ ...process.env, GIT_CONFIG_PARAMETERS: undefined })) });
  return r.status ?? -1;
}

function gitOrThrow(args: string[], cwd?: string): string {
  const r = git(args, cwd);
  if (!r.ok) throw new GitError(r.err || r.out || `git ${args.join(" ")} failed`);
  return r.out;
}

/** As gitOrThrow, for a call that signs: a stop for want of a name is said in the person's words. */
function signedOrThrow(args: string[], cwd?: string, what?: string): string {
  const r = git(args, cwd);
  if (!r.ok && signingIdentityMissing(cwd)) throw new UnsignedError(notSigned(what));
  if (!r.ok) throw new GitError(r.err || r.out || `git ${args.join(" ")} failed`);
  return r.out;
}

/** Clone `url` into `dir`. The git credential helper supplies auth. */
export function cloneRepo(url: string, dir: string): void {
  gitOrThrow(["clone", url, dir]);
}

/**
 * True if `cwd` is inside a git work tree — including a *subdirectory* of one.
 *
 * This answers "am I somewhere under a repo?", NOT "is this dir a repo root".
 * Do not gate `git init` on it: it returns true for any nested path, so an
 * init decision keyed off it would skip init and write into the parent repo.
 * For "should I create a repo here", compare `repoRoot(dir)` to `dir` instead.
 */
export function isInsideWorkTree(cwd?: string): boolean {
  const r = git(["rev-parse", "--is-inside-work-tree"], cwd);
  return r.ok && r.out === "true";
}

/** The `origin` remote URL for a repo, or null if unset / not a repo. */
export function originUrl(cwd?: string): string | null {
  const r = git(["remote", "get-url", "origin"], cwd);
  return r.ok ? r.out || null : null;
}

/**
 * Canonical `host/path` key for a git remote URL, for comparing two URLs that
 * point at the same repo through different forms. Strips the scheme, embedded
 * credentials, a trailing `.git`, and trailing slashes; lowercases the host
 * (case-insensitive) but preserves the path (namespace/slug are case-sensitive).
 * Accepts both `https://host/ns/slug.git` and scp-style `git@host:ns/slug.git`.
 * Returns null when the input can't be parsed as a remote URL.
 */
export function normalizeRepoUrl(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  // scp-like syntax (`git@host:ns/slug`) → ssh URL so URL() can parse it.
  const scp = /^[^/@]+@([^:/]+):(.+)$/.exec(s);
  if (scp) s = `ssh://${scp[1]}/${scp[2]}`;
  let host: string;
  let path: string;
  try {
    const u = new URL(s);
    host = u.hostname;
    path = u.pathname;
  } catch {
    return null;
  }
  path = path.replace(/^\/+/, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!host || !path) return null;
  return `${host.toLowerCase()}/${path}`;
}

/** Read a repo-local git config value, or null if unset. */
export function localConfig(key: string, cwd?: string): string | null {
  const r = git(["config", "--local", key], cwd);
  return r.ok ? r.out || null : null;
}

/** Set a repo-local git config value. */
export function setLocalConfig(key: string, value: string, cwd?: string): void {
  gitOrThrow(["config", "--local", key, value], cwd);
}

/** Absolute git toplevel for `cwd` (or process cwd). Throws if not in a repo. */
export function repoRoot(cwd?: string): string {
  const r = git(["rev-parse", "--show-toplevel"], cwd);
  if (!r.ok) throw new GitError("not inside a git repository");
  return realpathSync.native(r.out);
}

export function headSha(cwd?: string): string {
  return gitOrThrow(["rev-parse", "HEAD"], cwd);
}

/** Repo-relative paths tracked at `ref` (default HEAD); empty on an unborn HEAD. */
export function trackedAt(ref = "HEAD", cwd?: string): Set<string> {
  const r = git(["ls-tree", "-r", "--name-only", "-z", ref], cwd);
  if (!r.ok || !r.out) return new Set();
  return new Set(r.out.split("\0").filter(Boolean));
}

/** `git add` the given paths. No-op for an empty list. */
export function stagePaths(paths: string[], cwd?: string): void {
  if (!paths.length) return;
  gitOrThrow(["add", "--", ...paths], cwd);
}

/**
 * Commit **only** the given paths. Uses the explicit pathspec form
 * (`git commit -m <msg> -- <p1> <p2>`), so anything else the user has staged
 * is left untouched. Refuses an empty path list — never a bare commit.
 *
 * Named paths commit in whatever state the tree holds — content, rename, or
 * deletion. Only paths that exist in the worktree are staged: `git add`
 * matches worktree ∪ index and exits fatal on a vanished path (a `git mv`'d
 * source or `git rm`'d file lives only in HEAD), while the commit pathspec
 * matches HEAD too, so renames and deletions commit without staging. The add
 * exists for the one case commit pathspecs reject: untracked new files. A
 * never-existed path still refuses the whole commit at the commit step.
 */
export function commitPaths(message: string, paths: string[], cwd?: string): string {
  if (!paths.length) throw new GitError("refusing to commit with no paths");
  const base = cwd ?? process.cwd();
  const present = paths.filter((p) => existsSync(resolve(base, p)));
  if (present.length) gitOrThrow(["add", "--", ...present], cwd);
  signedOrThrow([...NEVER_GUESS, "commit", "-q", "-m", message, "--", ...paths], cwd);
  return headSha(cwd);
}

/**
 * The subset of `paths` git would refuse to stage because a `.gitignore` rule
 * covers them and nothing tracks them yet.
 *
 * Two exit codes are both answers here: `check-ignore` exits 1 for "nothing
 * matched", which is not a failure. And an ignore rule over an *already
 * tracked* path is inert — `git add` honors the index over `.gitignore` — so
 * those are filtered out rather than reported as refusals that would not happen.
 */
export function ignoredPaths(paths: string[], cwd?: string): string[] {
  if (!paths.length) return [];
  const matched = git(["check-ignore", "--", ...paths], cwd)
    .out.split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (!matched.length) return [];
  const tracked = new Set(
    git(["ls-files", "--", ...matched], cwd)
      .out.split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
  );
  return matched.filter((path) => !tracked.has(path));
}

/**
 * Content blob sha of a file (`git hash-object`), or null if it doesn't exist.
 *
 * This is the optimistic-concurrency token: it depends only on file content,
 * not on commits, so it works for staged-but-uncommitted captures. `is_write`
 * returns it; `if_match` compares against it.
 */
export function blobSha(path: string, cwd?: string): string | null {
  const r = git(["hash-object", "--", path], cwd);
  return r.ok ? r.out : null;
}

export interface PathStatus {
  path: string;
  exists: boolean;
  /** Content blob sha, or null when the file is absent. */
  sha: string | null;
  /** Staged in the index. */
  inIndex: boolean;
  /** Has unstaged modifications. */
  modified: boolean;
  /** In the git index (staged or committed) — `ls-files --error-unmatch`. */
  inTracked: boolean;
}

/** Single-path git state — the `if_match` token source for first updates. */
export function pathStatus(path: string, cwd?: string): PathStatus {
  const sha = blobSha(path, cwd);
  // Use diff exit codes rather than porcelain columns — the git() helper trims
  // output, which would destroy the leading-space that separates the staged (X)
  // and worktree (Y) columns. `--quiet` exits 1 when there are differences.
  return {
    path,
    exists: sha !== null,
    sha,
    inIndex: gitExit(["diff", "--cached", "--quiet", "--", path], cwd) === 1,
    modified: gitExit([...READ_ONLY, "diff", "--quiet", "--", path], cwd, (env) => namedStepsOff(env, cwd)) === 1,
    inTracked: git(["ls-files", "--error-unmatch", "--", path], cwd).ok,
  };
}

export interface PorcelainEntry {
  /** Two-char XY status from `git status --porcelain`. */
  status: string;
  path: string;
}

/** Parsed `git status --porcelain` entries. */
export function statusEntries(cwd?: string): PorcelainEntry[] {
  const out = gitOrThrow(["status", "--porcelain"], cwd);
  if (!out) return [];
  return out.split("\n").map((line) => ({
    status: line.slice(0, 2),
    path: line.slice(3),
  }));
}

/** True if any tracked file has staged or unstaged modifications. */
export function isDirty(cwd?: string): boolean {
  return statusEntries(cwd).some((e) => !e.status.startsWith("??"));
}

/**
 * Paths currently staged in the index (repo-relative). Uses
 * `git diff --cached --name-only` — clean path output, no porcelain-column
 * parsing (the git() helper trims, which would corrupt status columns).
 */
export function stagedPaths(cwd?: string): string[] {
  const r = git(["diff", "--cached", "--name-only"], cwd);
  if (!r.ok || !r.out) return [];
  return r.out.split("\n").filter(Boolean);
}

/**
 * Shared protocol path: Markdown, `_agent/` context, or an extension payload
 * such as `_assets/`. The protocol's classifier, so `commit --all`, `push`,
 * `pull`, and `status` agree with MCP and Pi on what a capture is; the CLI
 * used to keep its own two-rule copy that left `_assets/` behind.
 */
export { isIdeaspacePath };

/**
 * Repo-relative paths of tracked + untracked-but-not-ignored files. Uses
 * `git ls-files` so `.gitignore` and `.git/` are honoured for free — the set
 * local search walks. Returns [] outside a repo or on error.
 */
export function listFiles(cwd?: string): string[] {
  const r = git(["ls-files", "--cached", "--others", "--exclude-standard"], cwd);
  if (!r.ok || !r.out) return [];
  return r.out.split("\n").filter(Boolean);
}

/** Staged shared protocol paths: Markdown, `_agent/`, or extension payload such as `_assets/`. */
export function stagedIdeaspacePaths(cwd?: string): string[] {
  return stagedPaths(cwd).filter(isIdeaspacePath);
}

export interface FileTimes {
  /** Repo-relative path (POSIX separators). */
  path: string;
  /** First commit that added the file — epoch ms (commit time). */
  created_at: number;
  /** Most recent commit that touched the file — epoch ms. */
  updated_at: number;
}

/**
 * Per-markdown-file created/updated times from git history — the meaningful
 * dates the filesystem can't give (a clone's mtime/birthtime are all the
 * checkout moment). One `git log` pass, newest commit first: the first time a
 * path appears is its newest commit (updated); the last time, its oldest
 * (created). `--no-renames`, so a renamed file's "created" is its rename commit
 * (follow-across-renames is a deliberate non-goal — it needs a pass per file).
 * Returns [] outside a repo / on error / for an empty history.
 */
export function fileTimes(cwd?: string): FileTimes[] {
  const r = git(["log", "--format=%ct", "--name-only", "--no-renames"], cwd);
  if (!r.ok || !r.out) return [];
  const created = new Map<string, number>();
  const updated = new Map<string, number>();
  let ms = 0;
  for (const line of r.out.split("\n")) {
    if (/^\d+$/.test(line)) {
      ms = Number(line) * 1000; // %ct is epoch seconds
      continue;
    }
    const path = line.trim();
    if (!path || !(path.endsWith(".md") || path.endsWith(".markdown"))) continue;
    if (!updated.has(path)) updated.set(path, ms); // newest commit wins (first seen)
    created.set(path, ms); // oldest commit wins (last seen, walking into history)
  }
  return [...updated.keys()].map((path) => ({
    path,
    created_at: created.get(path) ?? updated.get(path)!,
    updated_at: updated.get(path)!,
  }));
}

export interface RemoteState {
  /** Upstream ref (e.g. `origin/main`), or null if none configured. */
  upstream: string | null;
  ahead: number;
  behind: number;
}

/**
 * Newest common ancestor of HEAD and its upstream, or null when there is none.
 *
 * This — not local HEAD — is the commit to ask the server about. A clone that
 * is both ahead and behind holds commits the server has never seen, so asking
 * "what changed since my HEAD" would name a commit the server cannot resolve.
 * The merge base is the last point both sides agree on, which is exactly the
 * question "what happened while I was away" means.
 */
export function mergeBaseWithUpstream(cwd?: string): string | null {
  const r = git(["merge-base", "HEAD", "@{upstream}"], cwd);
  return r.ok && r.out ? r.out : null;
}

/** Commits on HEAD that the upstream does not have, newest first. */
export function commitsAheadOfUpstream(cwd?: string): Array<{ sha: string; subject: string }> {
  const r = git(["log", "--format=%H%x00%s", "@{upstream}..HEAD"], cwd);
  if (!r.ok || !r.out) return [];
  return r.out.split("\n").flatMap((line) => {
    const [sha, subject] = line.split("\0");
    return sha ? [{ sha, subject: subject ?? "" }] : [];
  });
}

/** Paths those unpushed commits touch, deduplicated. */
export function pathsAheadOfUpstream(cwd?: string): string[] {
  const r = git(["diff", "--name-only", "@{upstream}...HEAD"], cwd);
  if (!r.ok || !r.out) return [];
  return [...new Set(r.out.split("\n").map((p) => p.trim()).filter(Boolean))];
}

/**
 * Of `shas`, the ones not already reachable from HEAD — what is genuinely
 * incoming rather than what we happen to be told about.
 *
 * The hosted trail answers "the Space's most recent commits", which is not the
 * same question as "what I do not have": a clone one commit behind is told
 * about twenty, nineteen of them its own. Only the local repo can tell the
 * difference, and it can — after a fetch it holds the objects.
 *
 * Returns null when git cannot answer at all. One unknown or ambiguous sha
 * fails the whole invocation, and the trail speaks in abbreviations, so this is
 * a real case: callers show the unfiltered list rather than nothing.
 */
export function commitsNotInHistory(shas: string[], cwd?: string): Set<string> | null {
  if (!shas.length) return new Set();
  // These come from a network response and are spliced into argv. spawnSync
  // rules out a shell, but git parses any argument starting with `-` as an
  // option, and rev-list's option surface includes `--output=<file>` — so an
  // unvalidated "sha" turns a read into a file write. A commit id is hex;
  // anything else means we cannot answer, which is already a state callers
  // handle.
  if (!shas.every((sha) => /^[0-9a-f]{4,40}$/i.test(sha))) return null;
  const r = git(["rev-list", "--no-walk", ...shas, "--not", "HEAD"], cwd);
  if (!r.ok) return null;
  const full = r.out.split("\n").map((s) => s.trim()).filter(Boolean);
  // rev-list answers in full shas; the trail asked in abbreviated ones.
  return new Set(shas.filter((sha) => full.some((f) => f.startsWith(sha))));
}

/** Fetch from the upstream remote. Throws on failure (e.g. no network). */
export function fetch(cwd?: string): void {
  gitOrThrow(["fetch"], cwd);
}

/** Ahead/behind vs upstream after a fetch. `upstream: null` when unset. */
export function remoteState(cwd?: string): RemoteState {
  const up = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], cwd);
  if (!up.ok || !up.out) return { upstream: null, ahead: 0, behind: 0 };
  const counts = git(["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], cwd);
  if (!counts.ok) return { upstream: up.out, ahead: 0, behind: 0 };
  const [behind, ahead] = counts.out.split(/\s+/).map((n) => parseInt(n, 10) || 0);
  return { upstream: up.out, ahead, behind };
}

const NOT_TAKEN_IN = "the new changes weren't taken in";

/**
 * Rebase onto upstream. Throws (leaving git's state) on conflict. A stop for want of a name is not a
 * conflict: Git has already begun, so it is put back as it was before the person's sentence is thrown.
 */
export function rebaseOntoUpstream(cwd?: string): void {
  try {
    signedOrThrow([...NEVER_GUESS, "rebase", "@{upstream}"], cwd, NOT_TAKEN_IN);
  } catch (error) {
    if (error instanceof UnsignedError && !git(["rebase", "--abort"], cwd).ok) {
      throw new UnsignedError("The changes could not be taken in, and the interrupted attempt could not be put back. Your files are still here; ask the person who manages this folder for help.");
    }
    throw error;
  }
}

/** Merge upstream (non-rebase integration). Stopped for want of a name, Git has changed nothing. */
export function mergeUpstream(cwd?: string): void {
  signedOrThrow([...NEVER_GUESS, "merge", "--no-edit", "@{upstream}"], cwd, NOT_TAKEN_IN);
}

const PRIVATE_THREADS_MARKER = "ideaspaces-private-threads";

/** Mark the linked worktree's Git metadata, not its mount path or shared repo. */
export function markPrivateThreadsWorktree(cwd: string): void {
  const dir = gitOrThrow(["rev-parse", "--absolute-git-dir"], cwd);
  const common = gitOrThrow(["rev-parse", "--git-common-dir"], cwd);
  if (realpathSync(dir) === realpathSync(resolve(cwd, common))) {
    throw new GitError("Private Threads require a separate linked Git worktree.");
  }
  writeFileSync(join(dir, PRIVATE_THREADS_MARKER), "private threads branch\n", { flag: "wx", mode: 0o600 });
}

export interface GitHistoryEntry {
  sha: string;
  message: string;
  date: string;
  author: string;
  op?: string;
  conversation_id?: string;
  turn?: number;
  co_authored_by?: string[];
  change_id?: string;
}

export interface FileHistoryDetails {
  entries: GitHistoryEntry[];
  total: number;
  created: string | null;
}

const HISTORY_LOG_FORMAT =
  "%H%x1f%s%x1f%ai%x1f%an%x1f" +
  "%(trailers:key=Op,valueonly,separator=%x1e)%x1f" +
  "%(trailers:key=Conversation,valueonly,separator=%x1e)%x1f" +
  "%(trailers:key=Turn,valueonly,separator=%x1e)%x1f" +
  "%(trailers:key=Co-authored-by,valueonly,separator=%x1e)%x1f" +
  "%(trailers:key=Change-Id,valueonly,separator=%x1e)";

export function parseHistoryLogLine(line: string): GitHistoryEntry | null {
  const parts = line.split("\x1f");
  if (parts.length < 4) return null;
  const sha = parts[0]?.trim();
  const message = parts[1] ?? "";
  const date = parts[2]?.trim();
  const author = parts[3]?.trim();
  if (!sha || !date || !author) return null;

  const entry: GitHistoryEntry = {
    sha,
    message,
    date,
    author,
  };

  const op = parts[4]?.trim();
  if (op) entry.op = op.split("\x1e")[0]?.trim() || undefined;

  const conversationId = parts[5]?.trim();
  if (conversationId) entry.conversation_id = conversationId.split("\x1e")[0]?.trim() || undefined;

  const turnStr = parts[6]?.trim();
  if (turnStr) {
    const rawTurn = turnStr.split("\x1e")[0]?.trim() || "";
    const turn = parseInt(rawTurn, 10);
    if (!Number.isNaN(turn)) entry.turn = turn;
  }

  const coAuthoredBy = parts[7]?.trim();
  if (coAuthoredBy) {
    const authors = coAuthoredBy
      .split("\x1e")
      .map((a) => a.trim())
      .filter(Boolean);
    if (authors.length > 0) entry.co_authored_by = authors;
  }

  const changeId = parts[8]?.trim();
  if (changeId) entry.change_id = changeId.split("\x1e")[0]?.trim() || undefined;

  return entry;
}

/**
 * Get git commit history for a specific file, newest commits first.
 *
 * Tracks across file renames (--follow).
 */
export function getFileHistory(
  relPath: string,
  options?: { maxEntries?: number; cwd?: string },
): GitHistoryEntry[] {
  const cwd = options?.cwd;
  const head = git(["rev-parse", "--verify", "-q", "HEAD"], cwd);
  if (!head.ok) return [];

  const maxEntries = options?.maxEntries ?? 20;
  const r = git(
    [
      "log",
      "--follow",
      `--max-count=${maxEntries}`,
      `--format=${HISTORY_LOG_FORMAT}`,
      "--",
      relPath,
    ],
    cwd,
  );
  if (!r.ok) {
    throw new GitError(r.err || r.out || `git log failed for ${relPath}`);
  }
  if (!r.out) return [];
  const entries: GitHistoryEntry[] = [];
  for (const line of r.out.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const entry = parseHistoryLogLine(trimmed);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * Get git commit history for a specific file along with total commit count and created date.
 *
 * Tracks across file renames (--follow).
 */
export function getFileHistoryDetails(
  relPath: string,
  options?: { maxEntries?: number; cwd?: string },
): FileHistoryDetails {
  const maxEntries = options?.maxEntries ?? 20;
  const cwd = options?.cwd;
  const entries = getFileHistory(relPath, { maxEntries, cwd });

  let total: number;
  let created: string | null = null;

  if (entries.length < maxEntries) {
    total = entries.length;
    created = entries.length > 0 ? (entries[entries.length - 1]?.date ?? null) : null;
  } else {
    const r = git(["log", "--follow", "--format=%ai", "--", relPath], cwd);
    if (!r.ok) {
      throw new GitError(r.err || r.out || `git log failed for ${relPath}`);
    }
    const dates = r.out
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    total = dates.length;
    created = dates.length > 0 ? dates[dates.length - 1]! : (entries[entries.length - 1]?.date ?? null);
  }

  return {
    entries,
    total,
    created,
  };
}

export function push(cwd?: string): void {
  // Marker lives in the linked worktree's gitdir. `git worktree move` preserves
  // it even when the checkout is renamed away from `_threads/`.
  const branch = git(["branch", "--show-current"], cwd).out;
  const gitDir = git(["rev-parse", "--absolute-git-dir"], cwd);
  if (branch === "threads" && gitDir.ok && existsSync(join(gitDir.out, PRIVATE_THREADS_MARKER))) {
    throw new GitError("Private threads branch: use `ideaspaces threads push --remote <team-remote>`; generic push is refused.");
  }
  gitOrThrow(["push"], cwd);
}
