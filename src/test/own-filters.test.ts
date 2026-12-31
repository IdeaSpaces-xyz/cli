// A filter that a folder's own settings name isn't run by a read, and always by what goes into history.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathCompared, pathStatus, readDifferences } from "../git.js";
import { localCard, renderCard } from "../local/link-card.js";
import { movedSincePin } from "../local/map-resolve.js";

const CLI = resolve("bundle/ideaspaces.js");
const posix = process.platform !== "win32";
let tmp: string;
let space: string;
let marker: string;
let filter: string;
let post: string;

const env = () => ({ ...process.env, HOME: tmp, GIT_CONFIG_GLOBAL: join(tmp, "global"), IDEASPACES_NO_UPDATE_CHECK: "1" });
const run = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: env() });
function git(cwd: string, ...args: string[]): string {
  const r = run(cwd, ...args);
  if (r.status !== 0) throw new Error(r.stderr || `git ${args.join(" ")} failed`);
  return r.stdout.trim();
}
const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: space, encoding: "utf8", env: env() });
const marked = () => { const was = existsSync(marker); rmSync(marker, { force: true }); return was; };
const note = (body: string) => `---\nname: Note\nsummary: A note.\n---\n\n${body}\n`;
/** The files look older than the index says, as after an unpacking, so Git compares what they hold. */
function stale(): void {
  const at = new Date(Date.now() - 86_400_000 * (1 + Math.random()));
  for (const file of git(space, "ls-files").split("\n")) utimesSync(join(space, file), at, at);
  marked();
}
function ownFilter(kind: "clean" | "process"): void {
  // `clean` keeps the file in another form, as one that encrypts does. `process` stops before it answers.
  writeFileSync(filter, `#!/bin/sh\necho ran >> "${marker}"\n${kind === "clean" ? "sed s/plain/kept/" : "exit 1"}\n`); chmodSync(filter, 0o755);
  writeFileSync(join(space, ".git", "info", "attributes"), "*.md filter=own=one\n");
  git(space, "config", `filter.own=one.${kind}`, filter);
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "is-own-filters-")));
  marker = join(tmp, "marker"); filter = join(tmp, "filter.sh"); space = join(tmp, "space");
  writeFileSync(join(tmp, "global"), "[user]\n\tname = Test\n\temail = test@example.com\n");
  for (const dir of ["_agent", "notes"]) mkdirSync(join(space, dir), { recursive: true });
  git(tmp, "init", "-q", "-b", "main", space);
  writeFileSync(join(space, "_agent", "agreement.md"), "---\nname: Test\nsummary: Test.\nroot_node_id: n_cccccccccccccccccccccccc\n---\n\n# Test\n");
  writeFileSync(join(space, "note.md"), note("plain 1"));
  writeFileSync(join(space, "notes", "two.md"), note("plain 1"));
  // The top is a board too: one page, whose text is note.md.
  writeFileSync(join(space, "index.html"), "<p>plain</p>\n");
  writeFileSync(join(space, "README.md"), note("[Page](index.html), [as text](note.md)"));
  git(space, "add", "."); git(space, "commit", "-q", "-m", "initial");
  const opened = cli("threads", "new", "work", "--about", "Work", "--summary", "Begin.");
  if (opened.status !== 0) throw new Error(opened.stderr);
  if (git(space, "status", "--porcelain")) { git(space, "add", "."); git(space, "commit", "-q", "-m", "thread"); }
  post = git(space, "ls-files", "_threads").split("\n").find((file) => file.includes("-msg_"))!;
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** Git goes by the language it runs in, so these rows set it themselves. Where a machine doesn't have one, Git takes `C`. */
const LANGUAGES = process.platform === "darwin" ? ["C", "en_US.UTF-8"] : ["C", "C.UTF-8"];
const inLanguage = (language: string) => { beforeEach(() => { vi.stubEnv("LC_ALL", language); }); afterEach(() => { vi.unstubAllEnvs(); }); };

const READS = [
  "map", "map .", "map . --kind threads", "navigate", "look .", "look note.md", "look notes", "look _threads/THREAD", "status", "search plain",
  "catalog", "threads list", "threads open _threads/THREAD", "threads open _threads/THREAD --since 2020-01-01", "threads check",
  "board check",
];

describe.skipIf(!posix).each(["clean", "process"] as const)("a folder whose own settings name a filter (%s)", (kind) => {
  beforeEach(() => { ownFilter(kind); stale(); });

  it("the control: plain Git runs it", () => {
    run(space, "status", "--porcelain");
    expect(marked()).toBe(true);
  });
  it.each(READS)("%s, without it", (line) => {
    // The same size, so only the filter could tell whether it changed.
    writeFileSync(join(space, "note.md"), note("plain 2"));
    writeFileSync(join(space, post), readFileSync(join(space, post), "utf8").replace("Begin.", "Begun."));
    const index = readFileSync(join(space, ".git", "index"));
    const answer = cli(...line.replace("THREAD", post.split("/")[1]!).split(" "));
    expect(marked()).toBe(false);
    expect(`${answer.stderr}${answer.stdout}`).not.toMatch(/dirty|differs|not yet in history|were changed|was changed|in_index|not in history(?! yet)/);
    expect(readFileSync(join(space, ".git", "index")).equals(index)).toBe(true);
    if (!line.startsWith("threads check")) expect(answer.status, answer.stderr).toBe(0);
  });
});

describe.skipIf(!posix)("what is said of a file with such a filter", () => {
  const json = (...args: string[]) => { const answer = JSON.parse(cli(...args, "--json").stdout); return answer.data ?? answer; };
  beforeEach(() => { ownFilter("clean"); stale(); writeFileSync(join(space, "note.md"), note("plain 2")); marked(); });

  it("neither changed nor unchanged", () => {
    expect(json("status")).toMatchObject({ dirty: false, undetermined: ["note.md"] });
    expect(cli("status").stdout).toContain("working tree: couldn't tell for 1 file with a filter of this repository");
    expect(json("look", "note.md")).toMatchObject({ dirty: false, portable: false, undetermined: ["note.md"], if_match: null, if_match_from: "ideaspaces status --path note.md", history: { state: "in_history", waiting: 0, undetermined: 1 } });
    const looked = cli("look", "note.md").stdout;
    expect(looked).toContain("couldn't tell for 1 file");
    expect(looked).toContain("if-match: ask ideaspaces status --path note.md");
    expect(json("look", ".")).toMatchObject({ history: { waiting: 0, undetermined: 1 } });
    expect(json("map")).toMatchObject({ dirty: false, portable: false, undetermined: ["note.md"] });
    expect(cli("map").stdout).toContain("State: couldn't tell for 1 file");
    expect(json("search", "plain")).toMatchObject({ dirty: false, map_status: "projection_pending", undetermined: ["note.md"] });
  });
  it("board check can't tell whether that text came after its page, and still says it of another", () => {
    const unknown = "Can't tell whether the text changed after “index.html”: this repo has a Git filter of its own for one of them, and a check doesn't run it.";
    expect(json("board", "check")).toMatchObject({ ok: true, boards: [{ to_know: expect.arrayContaining([expect.objectContaining({ code: "order_unknown", message: unknown })]) }] });
    writeFileSync(join(space, "two.html"), "<p>plain</p>\n"); writeFileSync(join(space, "two.txt"), "1\n");
    git(space, "add", "two.html", "two.txt"); git(space, "commit", "-q", "-m", "two", "--", "two.html", "two.txt");
    writeFileSync(join(space, "two.md"), "plain\n"); marked();
    const said = json("board", "check").boards[0].to_know;
    expect(said).toContainEqual(expect.objectContaining({ code: "text_after_page", page: "two.html", text: "two.md" }));
    // Staged is a change, whatever the filter does.
    git(space, "add", "note.md"); marked();
    expect(json("board", "check").boards[0].to_know).toContainEqual(expect.objectContaining({ code: "text_after_page", page: "index.html", text: "note.md" }));
    expect(marked()).toBe(false);
  });
  it("the threads check doesn't say it was made", () => {
    writeFileSync(join(space, post), readFileSync(join(space, post), "utf8").replace("Begin.", "Begun."));
    expect(json("threads", "check")).toMatchObject({ checked: false, modified: [] });
    expect(cli("threads", "check").stdout + cli("threads", "check").stderr).toContain("couldn't tell for 1 file");
    expect(cli("threads", "open", `_threads/${post.split("/")[1]}`).stdout).toContain("whether a post changed after commit: couldn't tell for 1 file");
  });
  it("another file is still said to be changed, beside it", () => {
    writeFileSync(join(space, "plain.txt"), "1\n"); git(space, "add", "plain.txt"); git(space, "commit", "-q", "-m", "plain", "--", "plain.txt");
    writeFileSync(join(space, "plain.txt"), "2\n"); marked();
    expect(json("status")).toMatchObject({ dirty: true, undetermined: ["note.md"] });
    expect(json("map")).toMatchObject({ dirty: true, undetermined: ["note.md"] });
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("one file, one item and what moved since a pin", () => {
  beforeEach(() => { ownFilter("clean"); stale(); writeFileSync(join(space, "note.md"), note("plain 2")); marked(); });

  it("a file's comparison is made without it, and its id with it", () => {
    expect(pathCompared("note.md", space)).toEqual({ inIndex: false, modified: false, undetermined: true, inTracked: true });
    expect(marked()).toBe(false);
    expect(pathStatus("note.md", space).sha).toBe(git(space, "hash-object", "--", "note.md"));
    rmSync(join(space, "note.md"));
    expect(pathCompared("note.md", space)).toEqual({ inIndex: false, modified: true, inTracked: true });
  });
  it("what moved since a pin is unknown for it, and unchanged where nothing looks different", () => {
    const pin = git(space, "rev-parse", "HEAD");
    git(space, "config", "filter.own=one.clean", ""); run(space, "update-index", "--refresh"); ownFilter("clean");
    marked();
    const moved = movedSincePin(space, pin, [{ key: 0, gitPath: "note.md" }, { key: 1, gitPath: "notes" }]);
    expect(marked()).toBe(false);
    expect(moved.get(0)).toMatchObject({ state: "unknown", reason: expect.stringContaining("filter") });
    expect(moved.get(1)).toEqual({ state: "unchanged" });
  });
  it("an item's card doesn't call it changed", () => {
    const card = localCard("@n_cccccccccccccccccccccccc//note.md", { id: "n_cccccccccccccccccccccccc", position: "note.md" }, space);
    expect(marked()).toBe(false);
    expect(card).toMatchObject({ changed_since: false, undetermined: ["note.md"] });
    expect(renderCard(card)).toContain("couldn't tell for 1 file");
  });
});

describe.skipIf(!posix).each(LANGUAGES.flatMap((language) => [[language, "clean"], [language, "process"]] as const))("a filter whose name isn't UTF-8 (%s, %s)", (language, kind) => {
  inLanguage(language);
  const odd = Buffer.from([0x6f, 0xff, 0x6e]);
  beforeEach(() => {
    ownFilter(kind);
    git(space, "config", "--unset-all", `filter.own=one.${kind}`);
    const config = join(space, ".git", "config");
    writeFileSync(config, Buffer.concat([readFileSync(config), Buffer.from('[filter "'), odd, Buffer.from(`"]\n\t${kind} = ${filter}\n`)]));
    writeFileSync(join(space, ".git", "info", "attributes"), Buffer.concat([Buffer.from("*.md filter="), odd, Buffer.from("\n")]));
    stale();
  });

  it("the control: plain Git runs it", () => {
    run(space, "status", "--porcelain");
    expect(marked()).toBe(true);
  });
  it.each(READS)("%s, without it, and never as unchanged", (line) => {
    const answer = cli(...line.replace("THREAD", post.split("/")[1]!).split(" "));
    expect(marked()).toBe(false);
    expect(`${answer.stderr}${answer.stdout}`).not.toMatch(/\bclean\b|unchanged|is made|were made/);
    expect(answer.stdout).not.toContain("keeps no history");
    if (answer.status !== 0) expect(answer.stderr).toMatch(/isn't UTF-8|couldn't tell/);
  });
  it("board check compares nothing, and says so", () => {
    const answer = cli("board", "check");
    expect(answer.status, answer.stderr).toBe(0);
    expect(answer.stdout).toContain("Can't tell whether the text changed after “index.html”: this repo's Git settings couldn't all be read, so nothing was compared.");
    expect(marked()).toBe(false);
  });
  it("a look still says where the file is in history, and that it can't tell the rest", () => {
    const look = (at: string) => { const answer = JSON.parse(cli("look", at, "--json").stdout); return answer.data ?? answer; };
    expect(look("note.md")).toMatchObject({ history: { state: "in_history", waiting: 0, undetermined: 1 }, if_match: null, if_match_from: "ideaspaces status --path note.md" });
    expect(look("notes")).toMatchObject({ history: { state: "in_history", waiting: 0, undetermined: 1 } });
    expect(cli("look", "note.md").stdout).toContain("couldn't tell");
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("what moved since a pin, for the whole folder", () => {
  const moved = () => movedSincePin(space, git(space, "rev-parse", "HEAD"), [{ key: 0, gitPath: "." }, { key: 1, gitPath: "note.md" }]);
  const index = () => readFileSync(join(space, ".git", "index"));

  it("writes nothing down, so Git still finds a change afterwards", () => {
    // In history before the filter: the file is as it was, and a commit would now change it.
    ownFilter("clean"); stale();
    const before = index();
    expect(moved().get(1)).toEqual({ state: "unchanged" });
    expect(marked()).toBe(false);
    expect(index().equals(before)).toBe(true);
    expect(run(space, "status", "--porcelain").stdout).toContain(" M note.md");
  });
  it("nor does the comparison of the whole folder, whoever asks for it", () => {
    ownFilter("clean"); stale();
    const before = index();
    expect(readDifferences(space)).toEqual({ different: false, undetermined: [] });
    expect(marked()).toBe(false);
    expect(index().equals(before)).toBe(true);
    expect(run(space, "status", "--porcelain").stdout).toContain(" M note.md");
  });
  it("what is staged or gone is still said", () => {
    ownFilter("clean"); stale();
    writeFileSync(join(space, "note.md"), note("plain 2")); git(space, "add", "note.md");
    rmSync(join(space, "notes", "two.md")); marked();
    const since = movedSincePin(space, git(space, "rev-parse", "HEAD"), [{ key: 0, gitPath: "note.md" }, { key: 1, gitPath: "notes" }, { key: 2, gitPath: "_agent" }]);
    expect(since.get(0)).toMatchObject({ state: "moved", disk: true });
    expect(since.get(1)).toMatchObject({ state: "moved", disk: true });
    expect(since.get(2)).toEqual({ state: "unchanged" });
    expect(marked()).toBe(false);
  });
  it("is unknown where a filter's name isn't UTF-8", () => {
    const config = join(space, ".git", "config");
    ownFilter("clean"); git(space, "config", "--unset-all", "filter.own=one.clean");
    writeFileSync(config, Buffer.concat([readFileSync(config), Buffer.from('[filter "'), Buffer.from([0xff]), Buffer.from(`"]\n\tclean = ${filter}\n`)]));
    writeFileSync(join(space, ".git", "info", "attributes"), Buffer.concat([Buffer.from("*.md filter="), Buffer.from([0xff, 0x0a])]));
    stale();
    expect(moved().get(0)).toMatchObject({ state: "unknown", reason: expect.stringContaining("isn't UTF-8") });
    expect(marked()).toBe(false);
  });
});

describe.skipIf(!posix)("a submodule", () => {
  it("counts by the commit it is at; the files inside aren't read", () => {
    const inner = join(space, "inner");
    git(tmp, "init", "-q", "-b", "main", inner);
    writeFileSync(join(inner, "a.md"), "plain\n"); git(inner, "add", "."); git(inner, "commit", "-q", "-m", "inner");
    run(space, "-c", "advice.addEmbeddedRepo=false", "add", "inner");
    writeFileSync(join(space, ".gitmodules"), '[submodule "inner"]\n\tpath = inner\n\turl = ./inner\n');
    git(space, "add", ".gitmodules"); git(space, "commit", "-q", "-m", "with inner");
    git(space, "config", "submodule.inner.ignore", "none"); git(space, "config", "diff.ignoreSubmodules", "none");
    ownFilter("clean");
    git(space, "config", "--unset-all", "filter.own=one.clean");
    writeFileSync(join(inner, ".git", "info", "attributes"), "*.md filter=own=one\n"); git(inner, "config", "filter.own=one.clean", filter);
    writeFileSync(join(inner, "a.md"), "other\n");
    run(space, "status", "--porcelain");
    expect(marked()).toBe(true); // the control
    for (const line of ["status", "map", "look .", "navigate", "search plain", "board check"]) {
      const answer = cli(...line.split(" "), "--json");
      expect(marked(), line).toBe(false);
      expect(answer.stdout, line).not.toContain('"dirty": true');
    }
    // The same where the folder itself names a filter too.
    for (const both of [false, true]) {
      if (both) git(space, "config", "filter.other.clean", "cat");
      writeFileSync(join(inner, "a.md"), "other\n");
      const pin = git(space, "rev-parse", "HEAD"); marked();
      expect(movedSincePin(space, pin, [{ key: 0, gitPath: "." }]).get(0)).toEqual({ state: "unchanged" });
      expect(marked()).toBe(false);
    }
    git(inner, "config", "--unset", "filter.own=one.clean"); git(inner, "commit", "-q", "-am", "moved on");
    expect(movedSincePin(space, git(space, "rev-parse", "HEAD"), [{ key: 0, gitPath: "." }]).get(0)).toMatchObject({ state: "moved", disk: true });
  });
});

describe.skipIf(!posix)("what goes into history has gone through the filter, also right after a read", () => {
  const kept = (path: string) => git(space, "show", `HEAD:${path}`);
  beforeEach(() => { ownFilter("clean"); stale(); for (const line of ["status", "look note.md", "map"]) cli(...line.split(" ")); });

  it("commit", () => {
    writeFileSync(join(space, "note.md"), note("plain 2"));
    git(space, "add", "note.md");
    const answer = cli("commit", "-m", "saved", "--all");
    expect(answer.status, answer.stderr).toBe(0);
    expect(kept("note.md")).toContain("kept 2");
  });
  it("write, with the id that status gives, then commit", () => {
    const said = JSON.parse(cli("status", "--path", "note.md", "--json").stdout);
    const { sha } = said.data ?? said;
    const wrote = cli("write", "note.md", "--content", "plain 3\n", "--if-match", sha);
    expect(wrote.status, wrote.stderr).toBe(0);
    const answer = cli("write", "note.md", "--history", "--message", "saved");
    expect(answer.status, answer.stderr).toBe(0);
    expect(kept("note.md")).toContain("kept 3");
  });
  it("a Note that a Thread starts from", () => {
    writeFileSync(join(space, "note.md"), note("plain 2"));
    const opened = cli("threads", "new", "from", "--from-note", "note.md");
    expect(opened.status, opened.stderr).toBe(0);
    expect(kept("note.md")).toContain("kept 2");
  });
  it("a post", () => {
    const thread = `_threads/${post.split("/")[1]}`;
    const posted = cli("threads", "post", thread, "--message", "plain words");
    expect(posted.status, posted.stderr).toBe(0);
    if (git(space, "ls-files", "--others", "--exclude-standard")) throw new Error("the post isn't in history");
    expect(git(space, "grep", "-h", "kept words", "HEAD", "--", "_threads")).toContain("kept words");
    expect(run(space, "grep", "-h", "plain words", "HEAD", "--", "_threads").stdout).toBe("");
  });
});

/** With a filter of its own a comparison leaves files out, and with an odd name none is made: each asks Git in another way. */
const SITUATIONS = ["plain", "with a filter of its own", "with a filter whose name isn't UTF-8"] as const;
describe.skipIf(!posix).each([...LANGUAGES, ...(process.platform === "darwin" ? ["ja_JP.SJIS"] : [])].flatMap((language) => SITUATIONS.map((situation) => [language, situation] as const)))("a folder that names a program wherever a setting can (%s, %s)", (language, situation) => {
  inLanguage(language);
  let program: string;
  let filtered: string;
  beforeEach(() => {
    program = join(tmp, "program.sh"); filtered = join(tmp, "filtered");
    writeFileSync(program, `#!/bin/sh\necho ran >> "${marker}"\nexit 1\n`); chmodSync(program, 0o755);
    writeFileSync(filter, `#!/bin/sh\necho ran >> "${filtered}"\ncat\n`); chmodSync(filter, 0o755);
    writeFileSync(join(space, "notes", "staged.md"), note("plain 1")); git(space, "add", "."); git(space, "commit", "-q", "-m", "one more");
    writeFileSync(join(space, "notes", "staged.md"), note("plain 2")); git(space, "add", ".");
    writeFileSync(join(space, "notes", "two.md"), note("plain 2"));
  });
  const settings = () => {
    for (const key of ["core.fsmonitor", "core.editor", "sequence.editor", "core.pager", "pager.log", "pager.diff", "pager.status", "core.askPass", "core.sshCommand", "core.gitProxy", "core.alternateRefsCommand", "credential.helper",
      "diff.external", "diff.own.command", "diff.own.textconv", "difftool.own.cmd", "mergetool.own.cmd", "merge.own.driver", "gpg.program", "gpg.ssh.program", "gpg.x509.program", "gpg.ssh.defaultKeyCommand",
      "interactive.diffFilter", "trailer.own.command", "trailer.own.cmd", "uploadpack.packObjectsHook", "remote.origin.uploadpack", "remote.origin.vcs", "browser.own.cmd", "tar.own.command"]) git(space, "config", key, program);
    for (const [key, value] of [["diff.trustExitCode", "true"], ["diff.own.trustExitCode", "true"], ["diff.tool", "own"], ["merge.tool", "own"], ["web.browser", "own"], ["log.showSignature", "true"], ["commit.gpgSign", "true"],
      ["alias.status", `!${program}`], ["alias.diff", `!${program}`], ["remote.origin.url", `ext::${program}`], ["protocol.ext.allow", "always"], ["status.submoduleSummary", "true"]] as const) git(space, "config", key, value);
    const steps = join(tmp, "steps"); mkdirSync(steps); git(space, "config", "core.hooksPath", steps);
    for (const step of ["post-index-change", "reference-transaction", "pre-auto-gc", "post-checkout"]) {
      writeFileSync(join(steps, step), `#!/bin/sh\nexec "${program}"\n`); chmodSync(join(steps, step), 0o755);
      git(space, "config", `hook.ć-${step}.command`, program); git(space, "config", `hook.ć-${step}.event`, step);
    }
  };
  const last = (attributes: string) => {
    const name = situation === SITUATIONS[1] ? Buffer.from("own") : situation === SITUATIONS[2] ? Buffer.from([0x6f, 0xff, 0x6e]) : undefined;
    const config = join(space, ".git", "config");
    if (name) writeFileSync(config, Buffer.concat([readFileSync(config), Buffer.from('[filter "'), name, Buffer.from(`"]\n\tclean = ${filter}\n`)]));
    writeFileSync(join(space, ".git", "info", "attributes"), Buffer.concat([Buffer.from(`*.md ${attributes}`), ...(name ? [Buffer.from(" filter="), name] : []), Buffer.from("\n")]));
    const at = new Date(Date.now() - 86_400_000); utimesSync(join(space, "note.md"), at, at);
    rmSync(filtered, { force: true }); marked();
  };

  it("reads it without any of them", () => {
    settings(); last("diff=own merge=own");
    run(space, "diff", "--cached", "--quiet");
    expect(marked()).toBe(true); // the control
    rmSync(filtered, { force: true });
    for (const line of [...READS, "status --no-fetch", "threads inbox", "map notes", "look notes/staged.md"]) {
      cli(...line.replace("THREAD", post.split("/")[1]!).split(" "));
      expect(marked(), line).toBe(false);
      expect(existsSync(filtered), line).toBe(false);
    }
  }, 60_000);
  it.each([["diff.external", "-diff"], ["diff.own.command", "diff=own"], ["diff.own.textconv", "diff=own"]])("compares one file without %s", (key, attributes) => {
    git(space, "config", key, program); git(space, "config", "diff.trustExitCode", "true"); git(space, "config", "diff.own.trustExitCode", "true");
    last(attributes);
    run(space, "diff", "--cached", "--quiet");
    expect(marked()).toBe(true); // the control
    rmSync(filtered, { force: true });
    if (situation === SITUATIONS[2]) expect(() => pathCompared("notes/staged.md", space)).toThrow("isn't UTF-8");
    else {
      expect(pathCompared("notes/staged.md", space)).toMatchObject({ inIndex: true });
      expect(pathCompared("notes/two.md", space)).toMatchObject(situation === SITUATIONS[0] ? { inIndex: false, modified: true } : { inIndex: false, undetermined: true });
    }
    expect(marked()).toBe(false);
    expect(existsSync(filtered)).toBe(false);
  });
});

describe.skipIf(!posix)("a filter from the person's own settings", () => {
  it("still runs for a read, and its answer counts", () => {
    ownFilter("clean");
    git(space, "config", "--unset-all", "filter.own=one.clean");
    git(space, "config", "--global", "filter.own=one.clean", filter);
    stale();
    const answer = cli("status");
    expect(marked()).toBe(true);
    expect(answer.stdout).not.toContain("couldn't tell");
  });
  it.each(["extension", "Extension"])("isn't run where the folder names steps for it (%s)", (word) => {
    ownFilter("clean");
    git(space, "config", "--unset-all", "filter.own=one.clean");
    git(space, "config", "--global", "filter.own=one.clean", filter);
    git(space, "config", `lfs.${word}.one.clean`, "true");
    stale();
    writeFileSync(join(space, "note.md"), note("plain 2"));
    for (const line of ["status", "map", "look note.md", "navigate"]) {
      const answer = cli(...line.split(" "));
      expect(marked(), line).toBe(false);
      expect(answer.stdout, line).toContain("couldn't tell for 1 file");
    }
  });
});

describe.skipIf(!posix)("settings that can't be read in full", () => {
  it("stop the read; the filter isn't run", () => {
    ownFilter("clean"); stale();
    const real = spawnSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
    const slow = join(tmp, "slow"); mkdirSync(slow);
    writeFileSync(join(slow, "git"), `#!/bin/sh\nfor a in "$@"; do [ "$a" = --show-scope ] && exec sleep 8; done\nexec "${real}" "$@"\n`); chmodSync(join(slow, "git"), 0o755);
    const path = process.env.PATH;
    process.env.PATH = `${slow}:${path}`;
    try {
      expect(() => pathCompared("note.md", space)).toThrow("couldn't be read in full");
    } finally { process.env.PATH = path; }
    expect(marked()).toBe(false);
  }, 30_000);
});
