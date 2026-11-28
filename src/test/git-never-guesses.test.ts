// Git never guesses who is writing (the identity contract, rule 3).
// Every commit the CLI makes is made with user.useConfigOnly: with no name set, the commit stops and the
// CLI says so in a person's words. No commit goes out under the machine's name.
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { commitPaths, GitError, mergeUpstream, rebaseOntoUpstream, notSigned } from "../git.js";
import { commitPost, createThread, appendPost } from "../local/threads.js";
import { commitBlocker } from "../local/first-thread.js";
import { createCommand } from "../commands/create.js";
import { commitCommand } from "../commands/commit.js";

const temp: string[] = [];
const saved: Record<string, string | undefined> = {};
afterEach(() => {
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; delete saved[key]; }
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const commits = (cwd: string) => spawnSync("git", ["rev-list", "--count", "--all"], { cwd, encoding: "utf8" }).stdout.trim() || "0";

/** What a person reads when a save stops for want of a name. Pinned word for word. */
const NOT_SIGNED = "Your changes aren't signed yet, so this wasn't saved to history. Nothing is signed with a guessed name. " +
  "Have the person who owns this Space set how their changes are signed, then try again. Signing your work does not require sharing it.";

const NOT_TAKEN_IN = NOT_SIGNED.replace("this wasn't saved to history", "the new changes weren't taken in");

/**
 * A repository whose Git has no name of its own, on a machine where Git could guess one: EMAIL is the
 * guess Git takes when nothing is configured, so a commit made without user.useConfigOnly succeeds here
 * on every platform, and the test is red for the right reason.
 */
function unsigned(): string {
  const dir = mkdtempSync(join(tmpdir(), "is-never-guess-")); temp.push(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "commit.gpgsign", "false");
  saved.EMAIL = process.env.EMAIL; process.env.EMAIL = "guessed@machine.example";
  return dir;
}

describe("Git never guesses on the CLI's commits", { timeout: 20_000 }, () => {
  it("the control: without the CLI, Git signs this repository with a guess", () => {
    const dir = unsigned();
    writeFileSync(join(dir, "a.md"), "a\n"); git(dir, "add", "a.md");
    const made = spawnSync("git", ["commit", "-q", "-m", "guess"], { cwd: dir, encoding: "utf8" });
    // Where the machine gives Git no name to guess at all, the control can't run; the cases below still hold.
    if (made.status === 0) expect(git(dir, "log", "-1", "--format=%ae")).toBe("guessed@machine.example");
  });

  it("commitPaths stops, says so in a person's words, and makes no commit", () => {
    const dir = unsigned();
    writeFileSync(join(dir, "note.md"), "# Note\n");
    let thrown: unknown;
    try { commitPaths("Save", ["note.md"], dir); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(GitError);
    expect((thrown as Error).message).toBe(NOT_SIGNED);
    expect(commits(dir)).toBe("0");
  });

  it("commitPaths signs with the name the repository holds, and only that", () => {
    const dir = unsigned();
    git(dir, "config", "user.name", "Ann Lee"); git(dir, "config", "user.email", "ann@example.org");
    writeFileSync(join(dir, "note.md"), "# Note\n");
    commitPaths("Save", ["note.md"], dir);
    expect(git(dir, "log", "-1", "--format=%an <%ae>")).toBe("Ann Lee <ann@example.org>");
  });

  it("a post is written, not committed, and the reason is the person's sentence", () => {
    const dir = unsigned();
    mkdirSync(join(dir, "_agent")); writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Fixture\nsummary: Test\n---\n");
    const thread = createThread("t", "T", dir);
    const { path } = appendPost(thread.path, { body: "Hello", author: "Tester" });
    const outcome = commitPost(path, "Thread t: post");
    expect(outcome).toEqual({ committed: false, unsigned: true, reason: NOT_SIGNED });
    expect(existsSync(path)).toBe(true);
    expect(commits(dir)).toBe("0");
    expect(git(dir, "diff", "--cached", "--name-only")).toBe("");
  });

  it("a new Thread is told, before its first post, that posts here won't be saved to history", () => {
    const dir = unsigned();
    expect(commitBlocker(dir)).toBe(
      "Your changes aren't signed yet, so posts here are written but not saved to history. Nothing is signed with a guessed name. " +
      "Have the person who owns this Space set how their changes are signed, then try again. Signing your work does not require sharing it.");
  });

  it("create makes the Space and leaves it unsaved, with the person's sentence", async () => {
    const dir = unsigned(); rmSync(join(dir, ".git"), { recursive: true, force: true });
    saved.HOME = process.env.HOME; process.env.HOME = dir; // no sign-in here
    const old = process.cwd(); process.chdir(dir);
    const write = process.stdout.write; const errWrite = process.stderr.write; let out = "";
    process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      const code = await createCommand.run(["space"], { yes: true }, { json: false, quiet: false, yes: true, help: false });
      expect(code).toBe(0);
    } finally { process.stdout.write = write; process.stderr.write = errWrite; process.chdir(old); }
    expect(existsSync(join(dir, "space", "_agent", "agreement.md"))).toBe(true);
    expect(commits(join(dir, "space"))).toBe("0");
    expect(out).toContain("Working locally: the Space is made. Your changes aren't signed yet, so the new Space wasn't saved to history. Nothing is signed with a guessed name. " +
      "Have the person who owns this Space set how their changes are signed, then try again. Signing your work does not require sharing it.");
    expect(out).not.toMatch(/tell me who you are|user\.name|user\.email|auto-detection|git init|git add/i);
  });

  it("the save verb refuses in the person's words, and names its own two flags", async () => {
    const dir = unsigned();
    writeFileSync(join(dir, "note.md"), "# Note\n");
    const old = process.cwd(); process.chdir(dir);
    const write = process.stdout.write; const errWrite = process.stderr.write; let out = "";
    process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
    process.stderr.write = ((s: string) => { out += s; return true; }) as typeof process.stderr.write;
    let code: number;
    try { code = await commitCommand.run(["note.md"], { m: "Save" }, { json: false, quiet: false, yes: false, help: false }); }
    finally { process.stdout.write = write; process.stderr.write = errWrite; process.chdir(old); }
    expect(code).toBe(1);
    expect(out).toContain(`${NOT_SIGNED} Or name yourself for this one save with --author-name and --author-email.`);
    expect(out).not.toMatch(/git config|user\.name|user\.email|Git identity/);
    expect(commits(dir)).toBe("0");
  });

  /** Two sides that both moved, so taking the other side in has to sign something. */
  function bothMoved(): string {
    const origin = unsigned();
    git(origin, "config", "user.name", "Origin"); git(origin, "config", "user.email", "origin@example.org");
    writeFileSync(join(origin, "a.md"), "a\n"); git(origin, "add", "a.md"); git(origin, "commit", "-q", "-m", "a");
    const clone = mkdtempSync(join(tmpdir(), "is-never-guess-clone-")); temp.push(clone);
    git(clone, "clone", "-q", origin, "c"); const dir = join(clone, "c");
    git(dir, "config", "commit.gpgsign", "false");
    // Both sides move, so taking the other side in needs a commit of its own.
    writeFileSync(join(origin, "b.md"), "b\n"); git(origin, "add", "b.md"); git(origin, "commit", "-q", "-m", "b");
    writeFileSync(join(dir, "c.md"), "c\n"); git(dir, "add", "c.md");
    git(dir, "-c", "user.name=Local", "-c", "user.email=local@example.org", "commit", "-q", "-m", "c");
    git(dir, "fetch", "-q");
    return dir;
  }

  function german(): void {
    for (const key of ["LC_ALL", "LANG", "LANGUAGE"]) { saved[key] = process.env[key]; process.env[key] = key === "LANGUAGE" ? "de" : "de_DE.UTF-8"; }
  }
  it("recognizes an unsigned save independently of the language", () => {
    const dir = unsigned(); german();
    writeFileSync(join(dir, "note.md"), "Note");
    expect(() => commitPaths("Save", ["note.md"], dir)).toThrow(NOT_SIGNED);
    expect(commits(dir)).toBe("0");
  });
  it("puts an unsigned replay back in another language", () => {
    const dir = bothMoved(); german();
    const before = git(dir, "rev-parse", "HEAD");
    expect(() => rebaseOntoUpstream(dir)).toThrow(NOT_TAKEN_IN);
    expect(git(dir, "rev-parse", "HEAD")).toBe(before);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(existsSync(join(dir, ".git", "rebase-merge"))).toBe(false);
  });

  it.each([["joining", mergeUpstream], ["replaying", rebaseOntoUpstream]] as const)("taking in someone's changes by %s stops too, and leaves everything as it was", (_how, takeIn) => {
    const dir = bothMoved();
    const before = git(dir, "rev-parse", "HEAD");
    let thrown: unknown;
    try { takeIn(dir); } catch (error) { thrown = error; }
    expect(thrown).toBeInstanceOf(GitError);
    expect((thrown as Error).message).toBe(NOT_TAKEN_IN);
    expect(git(dir, "rev-parse", "HEAD")).toBe(before);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(readdirSync(join(dir, ".git")).filter((name) => /^(MERGE_HEAD|rebase-merge|rebase-apply)$/.test(name))).toEqual([]);
  });
});

/** Implementation words that must not leak into the new signing guidance. */
const GIT_WORDS = /\b(commit(?:ted|s)?|push(?:ed)?|merge[ds]?|branch(?:es)?|rebase|worktree|uncommitted|HEAD|origin\/main|repo(?:sitory)?|checkout|git|sha|config|staged|index|user\.name|user\.email|useConfigOnly)\b/i;

describe("the sentence a person reads carries no word of Git", () => {
  it("holds for the pinned sentence", () => {
    expect(NOT_SIGNED).not.toMatch(GIT_WORDS);
    expect(NOT_TAKEN_IN).not.toMatch(GIT_WORDS);
  });
});

describe("every Git call in src/ that can make a commit is told never to guess", () => {
  // A source guard: a new commit site that forgets NEVER_GUESS fails here, by file and line.
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? (entry.name === "test" ? [] : files(join(dir, entry.name)))
      : /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [join(dir, entry.name)] : []);
  // A Git verb that signs, as an argument followed by one of its own: "commit", "-q" or "rebase", "@{upstream}".
  // The same word as a command's name, a plan's step or an error's phase has no Git argument after it.
  // Putting a half-done one back ("--abort") signs nothing.
  const SIGNS = /"(commit|merge|rebase|cherry-pick|revert|am)"\s*,\s*"(?!--abort")(?:-|@\{)/;
  it("names NEVER_GUESS on the same line, or on the line the argument list opens", () => {
    const src = join(__dirname, "..");
    const missing: string[] = [];
    let sites = 0;
    for (const file of files(src)) {
      if (file.endsWith(join("agent-tools", "data.ts"))) continue; // the catalog's own data, no Git call
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, at) => {
        if (!SIGNS.test(line) || /^\s*(\/\/|\*)/.test(line)) return;
        sites++;
        if (!line.includes("NEVER_GUESS") && !(lines[at - 1] ?? "").includes("NEVER_GUESS")) missing.push(`${file.slice(src.length + 1)}:${at + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(missing).toEqual([]);
    expect(sites).toBeGreaterThanOrEqual(9); // the guard still finds the sites it was written over
  });
  it("and the runner the protocol's own writes go through adds it to every call", async () => {
    const { localEffectGitRunner } = await import("../local-effects-adapter.js");
    const dir = mkdtempSync(join(tmpdir(), "is-never-guess-runner-")); temp.push(dir);
    git(dir, "init", "-q");
    const answer = await localEffectGitRunner(dir, ["config", "--get", "user.useConfigOnly"]);
    expect(answer.stdout.trim()).toBe("true");
  });
});

it("missing signing details never tells a person to share their local work", () => {
  expect(notSigned()).not.toMatch(/publish|login|link/);
});

it("ignores injected settings in every signing runner", async () => {
  const dir = unsigned();
  saved.GIT_CONFIG_PARAMETERS = process.env.GIT_CONFIG_PARAMETERS;
  process.env.GIT_CONFIG_PARAMETERS = "'user.name=Impostor' 'user.email=impostor@example.test'";
  const { sanitizedGitEnvironment } = await import("../git.js");
  const { localEffectGitRunner } = await import("../local-effects-adapter.js");
  expect(sanitizedGitEnvironment().GIT_CONFIG_PARAMETERS).toBeUndefined();
  expect((await localEffectGitRunner(dir, ["config", "--get", "user.name"])).ok).toBe(false);
  writeFileSync(join(dir, "note.md"), "Note");
  expect(() => commitPaths("Save", ["note.md"], dir)).toThrow(NOT_SIGNED);
  expect(commits(dir)).toBe("0");
});
