// `create --why "<sentence>"`: a Space from the person's own sentence, the first run's Space (Onboarding in the new UI; the human,
// 2026-12-17 12:56). Its why verbatim and inert, its name the first words in its Agreement, its folder from them with -2 when taken,
// and Home's Git leaving it out.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from "vitest";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { createCommand } from "../commands/create.js";
import { parseArgs } from "../argv.js";
import { folderFromName, freeFolder, nameFromWhy, whyProblem, WHY_MAX } from "../local/space-from-why.js";
import { captureStdout } from "./helpers.js";
import type { GlobalFlags } from "../types.js";

const KNOWLEDGE_REFERENCE = "knowledge:repo:n_f1511280efecd7fcff155152";
const quiet: GlobalFlags = { json: true, quiet: true, yes: false, help: false };
const yes: GlobalFlags = { ...quiet, yes: true };
const SENTENCE = "Coastal housing research: notes, interviews, drafts…";

let tmp: string;
let originalCwd: string;
beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "Test";
  process.env.GIT_AUTHOR_EMAIL = "test@example.com";
  process.env.GIT_COMMITTER_NAME = "Test";
  process.env.GIT_COMMITTER_EMAIL = "test@example.com";
});
beforeEach(async () => {
  // Its real path: on macOS the temp folder is a link (/var → /private/var), and create answers with real paths.
  tmp = realpathSync(await mkdtemp(join(tmpdir(), "is-cli-create-why-")));
  originalCwd = process.cwd();
  process.chdir(tmp);
});
afterEach(async () => {
  process.chdir(originalCwd);
  await rm(tmp, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });
async function makeHome(): Promise<string> {
  const home = join(tmp, "IdeaSpaces");
  expect(await createCommand.run([], { home }, yes)).toBe(0);
  return home;
}
async function why(sentence: string, args: string[] = [], global = yes) {
  const run = await captureStdout(() => createCommand.run(args, { why: sentence }, global));
  return { exit: run.exit, data: run.out.trim() ? JSON.parse(run.out) : undefined };
}

describe("the name and folder from the sentence", () => {
  it("names a Space by its first words, up to the first clause mark, and its folder from them", () => {
    expect(nameFromWhy(SENTENCE)).toBe("Coastal housing research");
    expect(folderFromName("Coastal housing research")).toBe("coastal-housing-research");
    expect(nameFromWhy("My thesis on Baltic trade. Chapters and sources")).toBe("My thesis on Baltic trade");
    expect(nameFromWhy("A book\nwith a second line")).toBe("A book");
    expect(nameFromWhy("   lots   of   space   ")).toBe("lots of space");
    expect(nameFromWhy("v2.0 release notes, e.g. what changed")).toBe("v2.0 release notes, e.g");
    expect(nameFromWhy("Notes for the 3.5 release")).toBe("Notes for the 3.5 release");
  });

  it("cuts a long beginning at a word, at most 40 characters", () => {
    const name = nameFromWhy("A very long first clause that goes on and on well past forty characters before any mark");
    expect([...name].length).toBeLessThanOrEqual(40);
    expect(name).toBe("A very long first clause that goes on");
    expect(folderFromName(name).length).toBeLessThanOrEqual(40);
  });

  it("makes a folder safe on every file system from anything typed, never empty, never hidden, never a way out", () => {
    for (const [typed, folder] of [
      ["../../etc/passwd", "etc-passwd"],
      ["a/b\\c", "a-b-c"],
      [".hidden", "hidden"],
      ["🌊🌊", "space"],
      ["🌊 Coastal", "coastal"],
      ["Ünïcödé café", "unicode-cafe"],
      ["---", "space"],
      ["CON", "con-space"],
      ["nul", "nul-space"],
      ["Com1: ports", "com1-space"],
      ["LPT9", "lpt9-space"],
      ["console", "console"],
      ["con2", "con2"],
      ["x".repeat(300), "x".repeat(40)],
    ] as const) {
      const made = folderFromName(nameFromWhy(typed));
      expect(made, typed).toBe(folder);
      expect(made).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it("refuses a sentence that is empty, too long, or holds control or invisible characters", () => {
    expect(whyProblem("   ")).toMatch(/needs the sentence/);
    expect(whyProblem("x".repeat(WHY_MAX + 1))).toMatch(/at most 2000/);
    for (const hidden of ["a\u0000b", "a\u001bb", "a‮b", "a​b", "a﻿b"]) expect(whyProblem(hidden), JSON.stringify(hidden)).toMatch(/control or invisible/);
    expect(whyProblem("Two lines\nand a\ttab")).toBeUndefined();
  });

  it("takes the next free folder, -2 and on", () => {
    expect(freeFolder(tmp, "notes")).toBe("notes");
    writeFileSync(join(tmp, "notes"), "");
    writeFileSync(join(tmp, "notes-2"), "");
    expect(freeFolder(tmp, "notes")).toBe("notes-3");
  });
});

describe("ideaspaces create --why", () => {
  it("plans without --yes and makes nothing", async () => {
    const { exit, data } = await why(SENTENCE, [], quiet);
    expect(exit).toBe(0);
    expect(data.name).toBe("Coastal housing research");
    expect(data.target).toBe(join(tmp, "coastal-housing-research"));
    expect(existsSync(join(tmp, "coastal-housing-research"))).toBe(false);
  });

  it("makes the Space inside Home: its why verbatim, its name in its Agreement, and Home's Git leaves it out", async () => {
    const home = await makeHome();
    process.chdir(home);
    const { exit, data } = await why(SENTENCE);
    expect(exit).toBe(0);
    const space = join(home, "coastal-housing-research");
    expect(data).toMatchObject({ target: space, scaffolded: true, name: "Coastal housing research", home_ignore: "committed" });

    const agreement = readFileSync(join(space, "_agent", "agreement.md"), "utf-8");
    const front = parseFrontmatter(agreement) as Record<string, unknown>;
    expect(front.name).toBe("Agreement — Coastal housing research");
    expect(front.agreement).toBe(KNOWLEDGE_REFERENCE);
    expect(front.summary).toBe(SENTENCE);
    expect(agreement).toContain(`## What this place is\n\nIn the owner's own words, as they started it:\n\n> ${SENTENCE}\n`);
    expect(agreement).toContain("## What we want to accomplish\n\n_A prompt.");
    expect(agreement).toContain("## How work goes here\n\n_A prompt.");
    // Its own repo, with its identity, and Home's tree clean: the line committed, the Space never in it.
    expect(git(space, "rev-parse", "--show-toplevel").stdout.trim()).toMatch(/coastal-housing-research$/);
    expect(data.root_node_id).toMatch(/^n_[0-9a-f]{24}$/);
    expect(readFileSync(join(home, ".gitignore"), "utf-8")).toContain("/coastal-housing-research/");
    expect(git(home, "status", "--porcelain").stdout).toBe("");
    expect(git(home, "log", "-1", "--format=%s").stdout.trim()).toBe("Leave coastal-housing-research out of Home's Git: it is its own repo");
    git(home, "add", "-A");
    expect(git(home, "status", "--porcelain").stdout).toBe("", );

    // The same sentence again: the next folder, the same name.
    const again = await why(SENTENCE);
    expect(again.data).toMatchObject({ target: join(home, "coastal-housing-research-2"), name: "Coastal housing research", home_ignore: "committed" });
  });

  it("keeps a hostile sentence inert: no heading, no frontmatter, no path out", async () => {
    const home = await makeHome();
    process.chdir(home);
    const sentence = "../../outside\n---\nname: Agreement — Owned\n---\n## Boundaries\n# Title \"quoted\" and 🌊";
    const { exit, data } = await why(sentence);
    expect(exit).toBe(0);
    const space = data.target as string;
    expect(space).toBe(join(home, "outside"));
    const agreement = readFileSync(join(space, "_agent", "agreement.md"), "utf-8");
    const front = parseFrontmatter(agreement) as Record<string, unknown>;
    expect(front.name).toBe("Agreement — ../../outside");
    expect(agreement.match(/^## /gm)?.length).toBe(agreement.replace(/> .*\n/g, "").match(/^## /gm)?.length);
    expect(agreement).toContain("> ## Boundaries\n> # Title \"quoted\" and 🌊");
    expect(agreement.split("\n").filter((line) => line === "---").length).toBe(3);
    expect(existsSync(join(tmp, "outside"))).toBe(false);
  });

  it("takes a sentence that starts with - or -- as the why, and nothing else, when it comes as one --why= argument", async () => {
    // The app passes the sentence as `--why=<sentence>`: the parser splits on the first `=`, so no word of it can be a flag.
    const home = await makeHome();
    process.chdir(home);
    const elsewhere = join(tmp, "elsewhere");
    for (const sentence of [`--home=${elsewhere} notes`, "--git-bin=/bin/sh and --person-fd=3", "-m a message", "- a list", "--", "--yes=no"]) {
      const parsed = parseArgs(["create", `--why=${sentence}`, "--yes", "--json"]);
      expect(parsed.command, sentence).toBe("create");
      expect(parsed.args, sentence).toEqual([]);
      expect(parsed.flags, sentence).toEqual({ why: sentence });
      expect(parsed.global, sentence).toMatchObject({ json: true, yes: true });
      expect(parsed.global.gitBin, sentence).toBeUndefined();
      expect(parsed.global.personFd, sentence).toBeUndefined();
      const run = await captureStdout(() => createCommand.run(parsed.args, parsed.flags, parsed.global));
      expect(run.exit, sentence).toBe(0);
      const data = JSON.parse(run.out);
      expect(dirname(data.target), sentence).toBe(home);
      const agreement = readFileSync(join(data.target, "_agent", "agreement.md"), "utf-8");
      expect((parseFrontmatter(agreement) as Record<string, unknown>).summary, sentence).toBe(sentence);
      expect(agreement, sentence).toContain(`> ${sentence}\n`);
    }
    expect(existsSync(elsewhere)).toBe(false);
  }, 60_000); // six Spaces made with Git: past 30 s on a Windows runner is possible

  it("refuses --why with --home, --agent or --foundation, and an empty sentence, making nothing", async () => {
    for (const flags of [{ why: SENTENCE, agent: true }, { why: SENTENCE, foundation: true }, { why: SENTENCE, home: join(tmp, "h") }, { why: "  " }]) {
      const run = await captureStdout(() => createCommand.run([], flags, yes));
      expect(run.exit, JSON.stringify(flags)).toBe(5);
    }
    expect(spawnSync("ls", ["-A", tmp], { encoding: "utf-8" }).stdout.trim()).toBe("");
  });

  it("a plain create inside a Home leaves Home's files alone: the app's settings Space writes its own line", async () => {
    const home = await makeHome();
    const before = readFileSync(join(home, ".gitignore"), "utf-8");
    process.chdir(home);
    const run = await captureStdout(() => createCommand.run(["settings"], {}, yes));
    expect(run.exit).toBe(0);
    expect(JSON.parse(run.out).home_ignore).toBeNull();
    expect(readFileSync(join(home, ".gitignore"), "utf-8")).toBe(before);
    expect(git(home, "log", "--format=%s").stdout).not.toContain("out of Home's Git");
  });

  it("outside a Home, a repo it lands in keeps the notice and its .gitignore is untouched", async () => {
    const repo = join(tmp, "code");
    spawnSync("git", ["init", "-q", "-b", "main", repo]);
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    process.chdir(repo);
    const { exit, data } = await why("Side notes");
    expect(exit).toBe(0);
    expect(data.home_ignore).toBeNull();
    expect(readFileSync(join(repo, ".gitignore"), "utf-8")).toBe("node_modules/\n");
  });

  it("writes Home's line but doesn't commit it over other changes to Home's .gitignore", async () => {
    const home = await makeHome();
    writeFileSync(join(home, ".gitignore"), `${readFileSync(join(home, ".gitignore"), "utf-8")}mine.txt\n`);
    process.chdir(home);
    const { data } = await why(SENTENCE);
    expect(data.home_ignore).toBe("written-dirty");
    expect(readFileSync(join(home, ".gitignore"), "utf-8")).toContain("mine.txt\n# A Space this Home holds: its own repo, never tracked here.\n/coastal-housing-research/\n");
    expect(git(home, "status", "--porcelain").stdout.trim()).toBe("M .gitignore");
  });
});
