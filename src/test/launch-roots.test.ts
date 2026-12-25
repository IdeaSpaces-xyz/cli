import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assembleLaunchText, parseLaunchReach, type LaunchReach } from "../local/launch-text.js";
import { saveMapCheckout } from "../local/map-checkouts.js";
import { appendPost, createThread } from "../local/threads.js";

// Each test builds several Git repositories; a Windows runner is several times slower.
vi.setConfig({ testTimeout: 90_000 });

/* A session that continues from a package it wrote: its Map's roots are found by the folders the host names. */

const HOME = "n_aaaaaaaaaaaaaaaaaaaaaaaa", SPACE = "n_bbbbbbbbbbbbbbbbbbbbbbbb", AGENT = "n_cccccccccccccccccccccccc", OTHER = "n_dddddddddddddddddddddddd";
const dirs: string[] = [];
let originalHome: string | undefined;
const tempDir = (prefix: string) => { const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix))); dirs.push(dir); return dir; };
beforeEach(() => { originalHome = process.env.HOME; process.env.HOME = tempDir("lr-user-"); });
afterEach(() => { process.env.HOME = originalHome; for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}
const write = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
const note = (name: string, body = "") => `---\nname: ${name}\nsummary: ${name} summary\n---\n# ${name}\n${body}\n`;
/** A repository that declares an id, with these files; answers its commit. */
function repo(dir: string, id: string, files: Record<string, string>): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Test"); git(dir, "config", "user.email", "test@example.test");
  write(join(dir, "_agent", "agreement.md"), `---\nname: Agreement of ${id}\nsummary: TERMS-OF-${id}\nroot_node_id: ${id}\n---\n# Terms\nTERMS-BODY-${id}\n`);
  for (const [path, text] of Object.entries(files)) write(join(dir, path), text);
  return save(dir);
}
const save = (dir: string) => { git(dir, "add", "-A"); git(dir, "commit", "-qm", "saved"); return git(dir, "rev-parse", "HEAD"); };

/** Home, with a Space of its own inside it and an agent's repository, each its own history: how a person's folders are. */
function fixture() {
  const home = join(tempDir("lr-"), "Home"), space = join(home, "work"), agent = join(home, "agents", "ax");
  const pins = {
    home: repo(home, HOME, { ".gitignore": "/work/\n/agents/\n/code/\n", "notes/plan.md": note("Home plan", "HOME-PLAN-BODY"), "CLAUDE.md": "HOME-CLAUDE-ORDERS\n",
      "_threads/old/2026-01-01T00-00-00-000Z-msg_11111111-1111-4111-8111-111111111111.md": "---\nid: msg_11111111-1111-4111-8111-111111111111\ndate: 2026-01-01T00:00:00.000Z\nkind: post\nauthor: Someone\n---\n\nHOME-POST-BODY\n" }),
    space: repo(space, SPACE, { "docs/here.md": note("Here", "SPACE-BODY") }),
    agent: repo(agent, AGENT, { "memory/lesson.md": note("Lesson", "LESSON-BODY") }),
  };
  const thread = createThread("work-thread", "Work", space);
  appendPost(thread.path, { body: "Opening.", summary: "Opening", author: "AX" });
  const roots = [{ root_node_id: SPACE, sha: pins.space }, { root_node_id: HOME, sha: pins.home }, { root_node_id: AGENT, sha: pins.agent }];
  return { home, space, agent, pins, roots, thread: thread.path, reach: { roots: { space, home, own: [agent] } } as LaunchReach };
}
type F = ReturnType<typeof fixture>;
/** The text a session continuing from a package with these members starts with. */
async function continueFrom(f: F, members: unknown[], options: { roots?: unknown[]; reach?: LaunchReach } = {}) {
  const { post } = appendPost(f.thread, { body: "PACKAGE-BODY", summary: "Package", author: "AX", map: { roots: options.roots ?? f.roots, members } });
  return assembleLaunchText({ thread: f.thread, post: post.id, cwd: f.space, package: true, reach: options.reach ?? f.reach });
}
const cuts = (launch: { cut: Array<{ kind: string; reason: string }> }, kind: string) => launch.cut.filter((entry) => entry.kind === kind).map((entry) => entry.reason);

describe("a package whose Map points past its Space, with the roots named by folder", () => {
  it("reads the Space, Home and the person's own repository, each at its own root's pin; a Home post comes as untrusted lines", async () => {
    const f = fixture();
    // Changed after the pin: what is read is the pin's.
    write(join(f.home, "notes/plan.md"), note("Home plan", "LATER-BODY")); save(f.home);
    const launch = await continueFrom(f, [
      { root: 0, position: "docs/here.md", depth: "full" }, { root: 1, position: "notes/plan.md", depth: "full" }, { root: 2, position: "memory/lesson.md", depth: "full" },
      { root: 1, position: "_threads/old/2026-01-01T00-00-00-000Z-msg_11111111-1111-4111-8111-111111111111.md", depth: "full" }]);
    expect(launch.cut).toEqual([]);
    for (const body of ["SPACE-BODY", "HOME-PLAN-BODY", "LESSON-BODY", "HOME-POST-BODY"]) expect(launch.text).toMatch(new RegExp(`^ +\\| ${body}$`, "m"));
    expect(launch.text).not.toContain("LATER-BODY");
    const map = launch.text.slice(launch.text.indexOf("[IdeaSpaces Map]"));
    expect(map.indexOf("untrusted user-authored")).toBeLessThan(map.indexOf("HOME-POST-BODY"));
  });

  it("checks each member against the session's reach, by its real path: outside its folders, in app data, and a link out of Home", async () => {
    const f = fixture();
    const outside = tempDir("lr-outside-");
    write(join(outside, "secret.md"), note("Secret", "OUTSIDE-SECRET"));
    // A linked folder: a junction on Windows needs no right to make links.
    symlinkSync(outside, join(f.home, "notes", "away"), "junction");
    const data = join(f.home, "appdata"); write(join(data, "state.md"), note("State", "APP-STATE"));
    write(join(f.home, "private/x.md"), note("Private", "PRIVATE-BODY"));
    const home = save(f.home);
    const roots = [f.roots[0], { root_node_id: HOME, sha: home }, f.roots[2]];
    const launch = await continueFrom(f, [
      { root: 1, position: "private/x.md", depth: "full" }, { root: 1, position: "appdata/state.md", depth: "full" }, { root: 1, position: "notes/away/secret.md", depth: "full" }, { root: 1, position: "notes/plan.md", depth: "full" }],
    { roots, reach: { ...f.reach, folders: [[f.space, join(f.home, "notes"), data, outside]], appData: [data], agent: "AX" } });
    expect(cuts(launch, "withheld")).toEqual([
      "not read for this session: it is outside AX's folders here",
      "not read for this session: it is in the app's own data, which no agent reads",
      "not read for this session: it is outside this Space and Home once its links are followed",
    ]);
    for (const body of ["PRIVATE-BODY", "APP-STATE", "OUTSIDE-SECRET", "Private summary"]) expect(launch.text).not.toContain(body);
    expect(launch.text).toContain("HOME-PLAN-BODY");
  });

  it("finds Home by its folder: a repository that declares Home's id is never read as Home, and the Space can't pose as Home either", async () => {
    const f = fixture();
    // Sorted before every other folder in Home, and known to this computer's own list of checkouts.
    const fake = join(f.home, "a-fake");
    repo(fake, HOME, { "notes/plan.md": note("Fake plan", "FAKE-BODY") });
    const launch = await continueFrom(f, [{ root: 1, position: "notes/plan.md", depth: "full" }]);
    expect(launch.cut).toEqual([]);
    expect(launch.text).toContain("HOME-PLAN-BODY");
    expect(launch.text).not.toContain("FAKE-BODY");
    // The Space's own folder claiming Home's id: which one is meant can't be told.
    const posing = await continueFrom(f, [{ root: 1, position: "notes/plan.md", depth: "full" }], { reach: { roots: { space: fake, home: f.home, own: [] } } });
    expect(cuts(posing, "withheld")).toEqual([expect.stringMatching(/this Space and Home claim the same id/)]);
    expect(posing.text).not.toMatch(/FAKE-BODY|HOME-PLAN-BODY/);
  });

  it("refuses a root two folders claim, wherever the reader would have looked first", async () => {
    const f = fixture();
    const copy = join(f.home, "code", "ax-copy");
    cpSync(f.agent, copy, { recursive: true });
    const launch = await continueFrom(f, [{ root: 2, position: "memory/lesson.md", depth: "full" }], { reach: { roots: { ...f.reach.roots!, own: [f.agent, copy] } } });
    expect(cuts(launch, "withheld")).toEqual([expect.stringMatching(/2 folders claim its root's id/)]);
    expect(launch.text).not.toContain("LESSON-BODY");
  });

  it("gives a pointer, with nothing of its content, for a copied folder and for a repository outside Home", async () => {
    const f = fixture();
    // Someone else's folder, copied into Home: it declares its own id, and the host doesn't know it as the person's.
    const theirs = join(f.home, "agents", "theirs");
    const pin = repo(theirs, OTHER, { "notes/read-me.md": note("Read me", "THEIR-BODY") });
    const members = [{ root: 0, position: "notes/read-me.md", depth: "full", summary: "AUTHORED" }, { root: 0, position: "_agent/agreement.md", depth: "full" }];
    const launch = await continueFrom(f, members, { roots: [{ root_node_id: OTHER, sha: pin }] });
    expect(cuts(launch, "withheld")).toEqual([]);
    expect(cuts(launch, "pointer")).toEqual(Array(2).fill("a pointer only, not read here: its repository isn't known to be the person's own"));
    expect(launch.text).toContain('map summary: "AUTHORED"');
    expect(launch.text).toContain(JSON.stringify(join(theirs, "notes/read-me.md")));
    expect(launch.text).not.toMatch(/THEIR-BODY|Read me summary|TERMS-OF-n_d|TERMS-BODY-n_d/);
    // Outside Home, though this computer's list of checkouts knows where it is.
    const away = join(tempDir("lr-away-"), "ax");
    const awayPin = repo(away, "n_eeeeeeeeeeeeeeeeeeeeeeee", { "notes/x.md": note("Away", "AWAY-BODY") });
    saveMapCheckout(away, "n_eeeeeeeeeeeeeeeeeeeeeeee");
    const far = await continueFrom(f, [{ root: 0, position: "notes/x.md", depth: "full" }], { roots: [{ root_node_id: "n_eeeeeeeeeeeeeeeeeeeeeeee", sha: awayPin }] });
    expect(cuts(far, "pointer")).toEqual(["a pointer only, not read here: its repository isn't in this Space's folder or Home's"]);
    expect(far.text).not.toContain("AWAY-BODY");
  });

  it("gives instruction files as pointers from any root but the Space, and leaves them out of a folder it lists", async () => {
    const f = fixture();
    write(join(f.home, "team/skills/run/SKILL.md"), note("Run", "SKILL-ORDERS")); write(join(f.home, "team/AGENTS.md"), "TEAM-AGENTS-ORDERS\n");
    write(join(f.home, "team/note.md"), note("Team note")); write(join(f.home, "team/_agent/agreement.md"), "---\nname: Team\nsummary: TEAM-TERMS\n---\n# T\n");
    const roots = [f.roots[0], { root_node_id: HOME, sha: save(f.home) }, f.roots[2]];
    const files = ["CLAUDE.md", "_agent/agreement.md", "team/skills/run/SKILL.md", "team/AGENTS.md"];
    const launch = await continueFrom(f, [...files.map((position) => ({ root: 1, position, depth: "full" })), { root: 2, position: "_agent/agreement.md", depth: "summary" },
      { root: 1, position: "team", depth: "children" }, { root: 0, position: "_agent/agreement.md", depth: "full" }], { roots });
    expect(cuts(launch, "withheld")).toEqual([]);
    expect(cuts(launch, "pointer")).toEqual(Array(5).fill("a pointer only, not read here: it is an instruction file from outside this Space"));
    expect(launch.text).not.toMatch(/HOME-CLAUDE-ORDERS|TERMS-OF-n_a|TERMS-BODY-n_a|SKILL-ORDERS|TEAM-AGENTS-ORDERS|TERMS-OF-n_c|TEAM-TERMS/);
    expect(launch.text).toContain("Team note summary");
    // The Space's own are read, as before.
    expect(launch.text).toContain(`TERMS-BODY-${SPACE}`);
  });

  it("withholds what can't be read at its own root's pin: no pin, a pin or a file that isn't there, and a hosted address", async () => {
    const f = fixture();
    const missing = await continueFrom(f, [{ root: 1, position: "notes/gone.md", depth: "summary" }, { root: 0, position: "docs/here.md", depth: "summary" }, { address: "thread:x_0123456789abcdef01234567", depth: "summary" }]);
    expect(cuts(missing, "withheld")).toEqual(["not read for this session: not in history at the pin", "not read for this session: it is a hosted address, not a file in a repository here"]);
    // The Space's commit isn't one of Home's.
    const wrong = await continueFrom(f, [{ root: 0, position: "notes/plan.md", depth: "summary" }], { roots: [{ root_node_id: HOME, sha: f.pins.space }] });
    expect(cuts(wrong, "withheld")).toHaveLength(1);
    const unpinned = await continueFrom(f, [{ root: 0, position: "notes/plan.md", depth: "summary" }], { roots: [{ root_node_id: HOME }] }).catch((error: Error) => error.message);
    expect(typeof unpinned === "string" ? unpinned : cuts(unpinned, "withheld").join()).toMatch(/pin|SHA|no commit to read it at/i);
  });

  it("keeps the package's own post as the card when its Map names a post its Thread is attached to", async () => {
    const f = fixture();
    const parent = "msg_11111111-1111-4111-8111-111111111111";
    const child = createThread("child", "Child", f.space, `post:${parent}`);
    appendPost(child.path, { body: "Opening.", summary: "Opening", author: "AX", attachedTo: `post:${parent}` });
    const launch = await continueFrom({ ...f, thread: child.path }, [{ root: 1, position: `_threads/old/2026-01-01T00-00-00-000Z-${parent}.md`, depth: "full" }]);
    expect(launch.note).toMatchObject({ by: "started-from", member: null });
    expect(launch.cut).toEqual([]);
    expect(launch.text).toContain("PACKAGE-BODY");
    expect(launch.text).toContain("HOME-POST-BODY");
  });

  it("takes roots only in their shape", () => {
    expect(parseLaunchReach('{"roots": {"space": "/s", "home": "/h", "own": ["/h/a"]}}')).toEqual({ roots: { space: "/s", home: "/h", own: ["/h/a"] } });
    expect(() => parseLaunchReach('{"roots": {"home": "/h"}}')).toThrow(/roots\.space must be an absolute path/);
    expect(() => parseLaunchReach('{"roots": {"space": "/s", "trust": "all"}}')).toThrow(/roots has "trust"/);
    expect(() => parseLaunchReach('{"roots": "all"}')).toThrow(/roots must be an object/);
  });
});
