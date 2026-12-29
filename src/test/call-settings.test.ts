// Every local Git call starts with the CLI's own settings, so every folder is read the same way.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { sanitizedGitEnvironment, stagePaths, withCallSettings } from "../git.js";
import { inspectLocalRootIdentity } from "../root-identity.js";
import { movedSincePin, readCheckoutAt } from "../local/map-resolve.js";

const CLI = resolve("bundle/ideaspaces.js");
const NAMED = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER = "n_bbbbbbbbbbbbbbbbbbbbbbbb";
const posix = process.platform !== "win32";

let tmp: string;
let marker: string;
let program: string;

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
    expect(env).toMatchObject({ GIT_CONFIG_COUNT: "3", GIT_CONFIG_VALUE_0: "x", GIT_CONFIG_VALUE_1: "A", GIT_CONFIG_KEY_2: "core.fsmonitor", GIT_CONFIG_VALUE_2: "false" });
    expect(withCallSettings(env)).toEqual(env);
  });
  it("are in the cleaned environment too, which drops the caller's", () => {
    expect(sanitizedGitEnvironment()).toMatchObject({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" });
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
});

// The whole command, as it is started: the protocol's own reads are in it too.
describe.skipIf(!posix)("the commands that read, on a Space with such folders below it", () => {
  let space: string;
  beforeEach(() => {
    space = join(tmp, "space");
    repo(space, "n_cccccccccccccccccccccccc");
    const pin = repo(join(space, "code", "named"), NAMED);
    repo(join(space, "code", "other"), OTHER);
    writeFileSync(join(space, "home.map.md"), `---\nname: Map\nsummary: A map.\nmap:\n  roots:\n    - root_node_id: ${NAMED}\n      sha: ${pin}\n  members:\n    - root: 0\n      position: note.md\n      depth: full\n---\n`);
    writeFileSync(join(space, ".gitignore"), "/code/\n");
    git(space, "add", "."); git(space, "commit", "-q", "-m", "map");
    withoutContent(join(space, "code", "other"), join(space, "code", "copy"));
    withoutContent(join(space, "code", "other"), join(space, "code", "copy-2"), "tree:0");
    for (const dir of [space, join(space, "code", "named"), join(space, "code", "other")]) ownSettings(dir);
  });
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: space, encoding: "utf8", env: { ...process.env, HOME: tmp, IDEASPACES_NO_UPDATE_CHECK: "1" } });

  it.each(["map", "map home.map.md", "navigate", "look note.md", "status", "search note"])("%s", (line) => {
    const answer = cli(...line.split(" "));
    expect(answer.status, answer.stderr).toBe(0);
    expect(marked()).toBe(false);
  });
  it("the map still finds the folder it names", () => {
    expect(cli("map", "home.map.md").stdout).toContain(NAMED);
  });
});
