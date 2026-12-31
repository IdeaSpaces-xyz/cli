// Every local Git call starts with the CLI's own settings, so every folder is read the same way.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accessSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { checkBoards } from "../commands/board.js";
import { LOCAL_READ, pathStatus, READ_ONLY, READING_COMMAND, sanitizedGitEnvironment, stagePaths, withCallSettings } from "../git.js";
import { inspectLocalRootIdentity } from "../root-identity.js";
import { commitDate, movedSincePin, readCheckoutAt } from "../local/map-resolve.js";
import { appendPost, createThread } from "../local/threads.js";

const CLI = resolve("bundle/ideaspaces.js");
const NAMED = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "n_bbbbbbbbbbbbbbbbbbbbbbbb";
const posix = process.platform !== "win32";

let tmp: string;
let marker: string;
let program: string;

/** The first Git on PATH that takes the settings it is started with. An agent's shell can have one first that sets its own. */
function plainGit(): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const file = join(dir, process.platform === "win32" ? "git.exe" : "git");
    try { accessSync(file, constants.X_OK); } catch { continue; }
    const asked = spawnSync(file, ["config", "--get", "test.setting"], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "test.setting", GIT_CONFIG_VALUE_0: "taken" } });
    if (asked.stdout?.trim() === "taken") return dir;
  }
  return undefined;
}
// These tests are about the CLI's own settings, so the same Git answers every call, also the protocol's, which asks PATH.
const before = { PATH: process.env.PATH, IDEASPACES_GIT_BIN: process.env.IDEASPACES_GIT_BIN };
beforeAll(() => {
  const dir = plainGit();
  if (!dir) throw new Error("No Git on PATH takes the settings it is started with, so these tests can't tell anything here.");
  process.env.PATH = [dir, before.PATH].join(delimiter);
  delete process.env.IDEASPACES_GIT_BIN;
});
afterAll(() => {
  for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
});

const run = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
function git(cwd: string, ...args: string[]): string {
  const r = run(cwd, ...args);
  if (r.status !== 0) throw new Error(r.stderr || `git ${args.join(" ")} failed`);
  return r.stdout.trim();
}
const marked = () => { const was = existsSync(marker); rmSync(marker, { force: true }); return was; };

function repo(dir: string, id: string): string {
  mkdirSync(join(dir, "_agent"), { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test"); git(dir, "config", "user.email", "test@example.com");
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Test\nsummary: Test.\nroot_node_id: ${id}\n---\n\n# Test\n`);
  writeFileSync(join(dir, "note.md"), "---\nname: Note\nsummary: A note.\n---\n\n# Note\n");
  git(dir, "add", "."); git(dir, "commit", "-q", "-m", "initial");
  return git(dir, "rev-parse", "HEAD");
}
/** A folder with a setting of its own. */
function ownSettings(dir: string): void {
  git(dir, "config", "core.fsmonitor", program);
  git(dir, "status", "--porcelain");
  marked();
}
/** A folder whose files look newer than its index says, as after an unpacking, and which has a step of its own after a write. */
function unpacked(dir: string): void {
  const hook = join(dir, ".git", "hooks", "post-index-change");
  mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\nexec "${program}"\n`); chmodSync(hook, 0o755);
  stale(dir);
}
function stale(dir: string): void {
  const at = new Date(Date.now() - 86_400_000 * (1 + Math.random()));
  for (const file of git(dir, "ls-files").split("\n")) utimesSync(join(dir, file), at, at);
  marked();
}
/** A folder whose last commit carries a signature, and which has a program of its own for them. Returns the commit. */
function signed(dir: string): string {
  const [head, ...rest] = git(dir, "cat-file", "commit", "HEAD").split("\n\n");
  const made = spawnSync("git", ["-C", dir, "hash-object", "-t", "commit", "-w", "--stdin"], { encoding: "utf8",
    input: `${head}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\n${rest.join("\n\n")}\n` });
  const sha = made.stdout.trim();
  git(dir, "update-ref", "HEAD", sha);
  git(dir, "config", "log.showSignature", "true"); git(dir, "config", "gpg.program", program);
  marked();
  return sha;
}
/** A copy made without the files' content. */
function withoutContent(from: string, to: string, filter = "blob:none"): void {
  git(from, "config", "uploadpack.allowFilter", "true");
  git(tmp, "clone", "-q", "--no-checkout", `--filter=${filter}`, `file://${from}`, to);
  git(to, "config", "remote.origin.url", "ssh://nowhere.invalid/x");
  git(to, "config", "core.sshCommand", program);
  marked();
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "is-call-settings-")));
  marker = join(tmp, "marker");
  program = join(tmp, "program.sh");
  writeFileSync(program, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`); chmodSync(program, 0o755);
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("the settings", () => {
  it("come after the caller's own, which stay, and are added once", () => {
    const env = withCallSettings({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "x", GIT_CONFIG_KEY_1: "user.name", GIT_CONFIG_VALUE_1: "A" });
    expect(env).toMatchObject({ GIT_CONFIG_COUNT: "4", GIT_CONFIG_VALUE_0: "x", GIT_CONFIG_VALUE_1: "A", GIT_CONFIG_KEY_2: "core.fsmonitor", GIT_CONFIG_VALUE_2: "false", GIT_CONFIG_KEY_3: "log.showSignature", GIT_CONFIG_VALUE_3: "false" });
    expect(withCallSettings(env)).toEqual(env);
  });
  it("are in the cleaned environment too, which drops the caller's", () => {
    expect(sanitizedGitEnvironment()).toMatchObject({ GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false", GIT_CONFIG_KEY_1: "log.showSignature", GIT_CONFIG_VALUE_1: "false" });
  });
});

describe.skipIf(!posix)("a folder with settings of its own", () => {
  let dir: string;
  let sha: string;
  beforeEach(() => { dir = join(tmp, "folder"); sha = repo(dir, NAMED); ownSettings(dir); });

  it("the control: plain Git uses them", () => {
    git(dir, "status", "--porcelain");
    expect(marked()).toBe(true);
    git(dir, "show", ":_agent/agreement.md");
    expect(marked()).toBe(true);
  });
  it("its identity is read without them", () => {
    expect(inspectLocalRootIdentity(dir).root_node_id).toBe(NAMED);
    rmSync(join(dir, "_agent", "agreement.md"));
    expect(inspectLocalRootIdentity(dir).root_node_id).toBe(NAMED);
    expect(marked()).toBe(false);
  });
  it("what moved since a pin is read without them", () => {
    writeFileSync(join(dir, "note.md"), "changed\n");
    expect(movedSincePin(dir, sha, [{ key: 0, gitPath: "note.md" }]).get(0)).toMatchObject({ state: "moved", disk: true });
    expect(marked()).toBe(false);
  });
  it("a file is staged without them", () => {
    writeFileSync(join(dir, "note.md"), "changed\n");
    stagePaths(["note.md"], dir);
    expect(git(dir, "-c", "core.fsmonitor=false", "diff", "--cached", "--name-only")).toBe("note.md");
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("a folder that was unpacked", () => {
  let dir: string;
  beforeEach(() => {
    dir = join(tmp, "folder"); repo(dir, NAMED);
    git(dir, "mv", "_agent/agreement.md", "_agent/foundation.md"); git(dir, "commit", "-q", "-m", "older");
    unpacked(dir);
  });

  it("the control: plain Git writes the index back", () => {
    git(dir, "status", "--porcelain");
    expect(marked()).toBe(true);
  });
  it("its identity is read, and nothing is written back", () => {
    const index = readFileSync(join(dir, ".git", "index"));
    inspectLocalRootIdentity(dir);
    expect(marked()).toBe(false);
    expect(readFileSync(join(dir, ".git", "index")).equals(index)).toBe(true);
  });
  it("what moved since a pin is read the same way, and an unchanged file is not listed", () => {
    expect(movedSincePin(dir, git(dir, "rev-parse", "HEAD"), [{ key: 0, gitPath: "note.md" }]).get(0)).toEqual({ state: "unchanged" });
    expect(marked()).toBe(false);
  });
  it("one file's state is read the same way", () => {
    expect(pathStatus("note.md", dir)).toMatchObject({ exists: true, modified: false, inTracked: true });
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("a board check, called without the command around it", () => {
  const board = (dir: string) => { writeFileSync(join(dir, "index.html"), "<p>\n"); writeFileSync(join(dir, "README.md"), "---\nname: Board\nsummary: A board.\n---\n"); };

  it.each(["blob:none", "tree:0"])("stays in a copy made without its content (%s)", (filter) => {
    repo(join(tmp, "full"), NAMED);
    const dir = join(tmp, "copy"); withoutContent(join(tmp, "full"), dir, filter); board(dir);
    run(dir, "show", "HEAD:note.md");
    expect(marked()).toBe(true); // the control
    expect(checkBoards(dir).boards).toMatchObject([{ to_know: expect.arrayContaining([expect.objectContaining({ code: "order_unknown" })]) }]);
    expect(marked()).toBe(false);
  });
  it("starts every one of its reads the same way", () => {
    const dir = join(tmp, "folder"); repo(dir, NAMED); board(dir);
    git(dir, "add", "index.html"); git(dir, "commit", "-q", "-m", "page"); git(dir, "add", "."); git(dir, "commit", "-q", "-m", "text");
    git(dir, "config", "hook.own=one.command", program); git(dir, "config", "filter.own.clean", program);
    const asked = join(tmp, "asked"); const recording = join(tmp, "recording-git");
    writeFileSync(recording, `#!/bin/sh\n{ printf '%s|' "$@"; env | grep '^GIT_' | tr '\\n' ' '; echo; } >> "${asked}"\nexec git "$@"\n`); chmodSync(recording, 0o755);
    process.env.IDEASPACES_GIT_BIN = recording;
    try {
      expect(checkBoards(dir).boards).toMatchObject([{ to_know: expect.arrayContaining([expect.objectContaining({ code: "text_after_page" })]) }]);
    } finally { delete process.env.IDEASPACES_GIT_BIN; }
    const calls = readFileSync(asked, "utf8").trim().split("\n");
    for (const call of calls) for (const setting of Object.entries(LOCAL_READ)) expect(call).toContain(setting.join("="));
    const reads = calls.filter((call) => !/^(?:-C\|[^|]*\|)?(?:config|check-attr)\|/.test(call));
    expect(reads.map((call) => /\|(rev-parse|ls-files|status|log|rev-list)\|/.exec(call)?.[1]).sort()).toEqual(["log", "log", "ls-files", "rev-list", "rev-parse", "rev-parse", "status"]);
    for (const read of reads) {
      expect(read.startsWith(`--literal-pathspecs|${READ_ONLY.join("|")}|`), read).toBe(true);
      expect(read).toContain("=hook.own=one.enabled");
    }
    expect(marked()).toBe(false);
  });
});

/** From 2.54 a folder's settings can name a step themselves. Older Git doesn't know them, so the rows would show nothing. */
const [major = 0, minor = 0] = (spawnSync("git", ["--version"], { encoding: "utf8" }).stdout?.match(/\d+/g) ?? []).map(Number);
const named = posix && (major > 2 || (major === 2 && minor >= 54));
/** Such a step after the index is written and around each reference, under a name Git allows. */
function namesAStep(dir: string): void {
  git(dir, "config", "hook.own=one.command", program);
  git(dir, "config", "hook.own=one.event", "post-index-change");
  git(dir, "config", "--add", "hook.own=one.event", "reference-transaction");
  stale(dir);
}

describe.skipIf(!named)("a folder whose settings name a step", () => {
  let dir: string;
  beforeEach(() => { dir = join(tmp, "folder"); repo(dir, NAMED); namesAStep(dir); });

  it("the control: plain Git runs it", () => {
    git(dir, "status", "--porcelain");
    expect(marked()).toBe(true);
  });
  it("one file's state is read without it", () => {
    expect(pathStatus("note.md", dir)).toMatchObject({ exists: true, modified: false, inTracked: true });
    expect(marked()).toBe(false);
  });
  it("what moved since a pin is read without it", () => {
    expect(movedSincePin(dir, git(dir, "rev-parse", "HEAD"), [{ key: 0, gitPath: "note.md" }]).get(0)).toEqual({ state: "unchanged" });
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("a folder whose commit is signed", () => {
  let dir: string;
  let sha: string;
  beforeEach(() => { dir = join(tmp, "folder"); repo(dir, NAMED); sha = signed(dir); });

  it("the control: plain Git checks it", () => {
    run(dir, "show", "-s", "HEAD");
    expect(marked()).toBe(true);
  });
  it("its commit's date is read as in every folder", () => {
    expect(commitDate(dir, sha)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("a copy made without the files' content", () => {
  let dir: string;
  let sha: string;
  beforeEach(() => { sha = repo(join(tmp, "full"), NAMED); dir = join(tmp, "copy"); withoutContent(join(tmp, "full"), dir); });

  it("the control: plain Git goes and gets it", () => {
    run(dir, "show", "HEAD:_agent/agreement.md");
    expect(marked()).toBe(true);
  });
  it("a read stays in the folder, and says what is missing", () => {
    expect(inspectLocalRootIdentity(dir).root_node_id).toBeNull();
    expect(readCheckoutAt(dir, sha, "note.md")).toEqual({ status: "git_error", reason: `note.md is in commit ${sha}, but the checkout at ${dir} was made without its content. Fetch it there with Git, then try again.` });
    expect(readCheckoutAt(dir, sha, "never.md")).toMatchObject({ status: "missing_path" });
    expect(marked()).toBe(false);
  });
  it("an older Git, which doesn't know the setting, stays in the folder too", () => {
    const older = join(tmp, "older-git");
    writeFileSync(older, `#!/bin/sh\nunset GIT_NO_LAZY_FETCH\nexec git "$@"\n`); chmodSync(older, 0o755);
    git(dir, "config", "protocol.ssh.allow", "always");
    process.env.IDEASPACES_GIT_BIN = older;
    try {
      spawnSync(older, ["-C", dir, "show", "HEAD:_agent/agreement.md"], { env: { ...process.env, GIT_NO_LAZY_FETCH: "1" } });
      expect(marked()).toBe(true); // the control
      expect(inspectLocalRootIdentity(dir).root_node_id).toBeNull();
      expect(readCheckoutAt(dir, sha, "note.md")).toMatchObject({ status: "git_error" });
    } finally { delete process.env.IDEASPACES_GIT_BIN; }
    expect(marked()).toBe(false);
  });
});

// The whole command, as it is started: the protocol's own reads are in it too.
describe.skipIf(!posix)("the commands that read, on a Space with such folders below it", () => {
  let space: string;
  beforeEach(() => {
    space = join(tmp, "space");
    repo(space, "n_cccccccccccccccccccccccc");
    repo(join(space, "code", "named"), NAMED);
    const pin = signed(join(space, "code", "named"));
    repo(join(space, "code", "other"), OTHER);
    writeFileSync(join(space, "home.map.md"), `---\nname: Map\nsummary: A map.\nmap:\n  roots:\n    - root_node_id: ${NAMED}\n      sha: ${pin}\n  members:\n    - root: 0\n      position: note.md\n      depth: full\n---\n`);
    writeFileSync(join(space, ".gitignore"), "/code/\n");
    // The top is a board too.
    writeFileSync(join(space, "index.html"), "<p>\n"); writeFileSync(join(space, "README.md"), "---\nname: Board\nsummary: A board.\n---\n");
    git(space, "add", "."); git(space, "commit", "-q", "-m", "map");
    withoutContent(join(space, "code", "other"), join(space, "code", "copy"));
    withoutContent(join(space, "code", "other"), join(space, "code", "copy-2"), "tree:0");
    for (const dir of [space, join(space, "code", "named"), join(space, "code", "other")]) ownSettings(dir);
    // Below the Space, and named by nothing.
    const older = join(space, "code", "older");
    repo(older, "n_dddddddddddddddddddddddd"); git(older, "mv", "_agent/agreement.md", "_agent/foundation.md"); git(older, "commit", "-q", "-m", "older");
    signed(space);
    for (const dir of [older, space]) unpacked(dir);
  });
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: space, encoding: "utf8", env: { ...process.env, HOME: tmp, IDEASPACES_NO_UPDATE_CHECK: "1" } });

  it.each(["map", "map home.map.md", "map home.map.md --orientation", "navigate", "look note.md", "status", "search note", "board check"])("%s", (line) => {
    const answer = cli(...line.split(" "));
    expect(answer.status, answer.stderr).toBe(0);
    expect(marked()).toBe(false);
  });
  it.each(["copy", "copy-2"])("board check in a copy made without its content (%s)", (name) => {
    const copy = join(space, "code", name);
    for (const file of ["index.html", "README.md"]) writeFileSync(join(copy, file), "---\nname: Board\nsummary: A board.\n---\n");
    run(copy, "show", "HEAD:note.md");
    expect(marked()).toBe(true); // the control
    const answer = cli("board", "check", copy);
    expect(answer.status, answer.stderr).toBe(0);
    expect(answer.stdout).toContain("Can't tell whether the text changed after “index.html”");
    expect(marked()).toBe(false);
  });
  it("threads launch-text, from a post whose Map pins a file in an unpacked folder", () => {
    const thread = createThread("work", "Work", space).path;
    const older = join(space, "code", "older");
    const { post } = appendPost(thread, { body: "The work.", author: "Test", map: { roots: [{ root_node_id: "n_dddddddddddddddddddddddd", sha: git(older, "rev-parse", "HEAD") }], members: [{ root: 0, position: "note.md", depth: "full" }] } });
    for (const dir of [older, space]) stale(dir);
    const answer = cli("threads", "launch-text", thread, "--post", post.id, "--chosen");
    expect(answer.status, answer.stderr).toBe(0);
    expect(answer.stdout).toContain("n_dddddddddddddddddddddddd");
    expect(answer.stdout).toContain("Moved since the pin: none");
    expect(marked()).toBe(false);
  });
  it("navigate --mark-seen marks what was seen, the same way in every folder", () => {
    const step = join(space, ".git", "hooks", "reference-transaction");
    writeFileSync(step, `#!/bin/sh\nexec "${program}"\n`); chmodSync(step, 0o755);
    run(space, "update-ref", "refs/test/control", "HEAD");
    expect(marked()).toBe(true); // the control
    const answer = cli("navigate", "--mark-seen");
    expect(answer.status, answer.stderr).toBe(0);
    expect(marked()).toBe(false);
    expect(git(space, "rev-parse", "refs/ideaspaces/seen")).toBe(git(space, "rev-parse", "HEAD"));
  });
  it.skipIf(!named).each(["map home.map.md", "navigate", "look note.md", "status", "search note", "navigate --mark-seen", "board check"])("%s, where the settings name a step", (line) => {
    namesAStep(space);
    run(space, "update-ref", "refs/test/control", "HEAD");
    expect(marked()).toBe(true); // the control
    stale(space);
    const answer = cli(...line.split(" "));
    expect(answer.status, answer.stderr).toBe(0);
    expect(marked()).toBe(false);
  });
  it("catalog --fetch and a look at the remote can still reach it", () => {
    // The commands that only read leave the transports open; one read of a folder closes them.
    expect(READING_COMMAND).not.toHaveProperty("GIT_ALLOW_PROTOCOL");
    expect(LOCAL_READ).toMatchObject({ ...READING_COMMAND, GIT_ALLOW_PROTOCOL: "none" });
    expect(readFileSync(resolve("src/main.ts"), "utf8")).toContain("? READING_COMMAND : {}");
  });
  it("the map still finds the folder it names", () => {
    expect(cli("map", "home.map.md").stdout).toContain(NAMED);
  });
});
