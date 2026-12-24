// The default name is nobody (Security's S1 on task 7; the identity contract, rule 3).
// A writer that states no author is no longer signed with the person's name, and that name is no longer
// counted as the person where asks are read. The CLI works out who is writing: an agent from its folder's
// Agreement, written as written_by beside the person; the person at a terminal, from the name they set.
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseThreadPost } from "@ideaspaces/protocol";
import { threadsCommand } from "../commands/threads.js";
import { commitCommand } from "../commands/commit.js";
import { postCommand } from "../commands/post.js";
import { buildCatalog } from "../agent-tools/catalog.js";
import { whoCanBeAsked } from "../local/who-can-be-asked.js";
import { appendPost } from "../local/threads.js";
import { whoIsWriting } from "../local/who-is-writing.js";
import { catalogFlagError } from "../agent-tools/flags.js";

const PILOT = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
const temp: string[] = [];
const MARKERS = ["IDEASPACES_AUTH", "IDEASPACES_READER", "IDEASPACES_RUN_ID", "IDEASPACES_PARENT_ID", "IDEASPACES_PARENT_RUN_ID", "PI_SESSION_ID", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CI"];
const saved: Record<string, string | undefined> = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, ...Object.fromEntries(MARKERS.map((key) => [key, process.env[key]])) };
const tty = { out: process.stdout.isTTY, err: process.stderr.isTTY };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  process.stdout.isTTY = tty.out; process.stderr.isTTY = tty.err;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

/** The caller is a person at a terminal: a terminal is attached, and no agent's host has marked the shell. */
function atTerminal(yes: boolean): void {
  for (const key of MARKERS) delete process.env[key];
  process.stdout.isTTY = yes; process.stderr.isTTY = yes;
}

function agent(dir: string, folder: string, name: string, id?: string): string {
  const at = join(dir, "agents", folder);
  mkdirSync(join(at, "_agent"), { recursive: true });
  writeFileSync(join(at, "_agent", "agreement.md"),
    `---\nname: Agreement — ${name}\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: ${name} works here.\n${id ? `root_node_id: ${id}\n` : ""}---\n`);
  return at;
}

/** A Space whose person set the name Ann Lee, with the agents Pilot and d-pm, and the Thread lane. */
async function space(name: string | null = "Ann Lee", inAgent = false): Promise<{ dir: string; pilot: string; lane: string }> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-writer-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  atTerminal(false);
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: n_0123456789abcdef01234567\n---\n");
  const pilot = agent(dir, "pilot", "Pilot", PILOT); agent(dir, "d-pm", "d-pm");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "user.name", "Ann Lee"); git(dir, "config", "user.email", "ann@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  expect((await run(threadsCommand, inAgent ? pilot : dir, ["new", "lane"], { about: "Lane" })).code).toBe(0);
  if (name === null) git(dir, "config", "--unset", "user.name");
  return { dir, pilot, lane: join(inAgent ? pilot : dir, "_threads", "lane") };
}

async function run(command: typeof threadsCommand | typeof postCommand | typeof commitCommand, cwd: string, args: string[], options: Record<string, string | boolean>, json = true) {
  const before = process.cwd(); process.chdir(cwd);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "", err = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { err += chunk; return true; }) as typeof process.stderr.write;
  try {
    const code = await command.run(args, options, { json, quiet: false, yes: false, help: false });
    return { code, json: json && code === 0 && out ? JSON.parse(out) : undefined, out, err };
  } catch (error) {
    return { code: 1, json: undefined, out, err: err + (error instanceof Error ? error.message : String(error)) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
const header = (path: string) => (parseThreadPost(readFileSync(path, "utf8"), path) as any).post.frontmatter as Record<string, unknown>;
const NOBODY = "No name is on this post: nothing here says who is writing, and no name is guessed. An agent is named by its own folder: post from there, naming the Thread by its absolute folder. A person's posts carry the name they sign their work with.";

/** Git's words, as in git-never-guesses.test.ts. */
const GIT_WORDS = /\b(commit(?:ted|s)?|push(?:ed)?|merge[ds]?|branch(?:es)?|rebase|worktree|uncommitted|HEAD|origin\/main|repo(?:sitory)?|checkout|git|sha|config|staged|index|user\.name|user\.email)\b/i;

describe("who is writing a post", { timeout: 20_000 }, () => {
  it("a writer that states no author is nobody: not signed with the person's name, and says so", async () => {
    const { dir, lane } = await space();
    const posted = await run(threadsCommand, dir, ["post", "lane"], { message: "Added the Note." });
    expect(posted.code, posted.err).toBe(0);
    expect(header(posted.json.path).author).toBeUndefined();
    expect(readFileSync(posted.json.path, "utf8")).not.toContain("Ann Lee");
    expect(posted.err).toContain(NOBODY);
    expect(NOBODY).not.toMatch(GIT_WORDS);
    // The save of the post is still signed by the person: who did it is in history, not in a guessed line.
    expect(git(dir, "log", "-1", "--format=%an", "--", lane)).toBe("Ann Lee");
  });

  it("the post verb is the same", async () => {
    const { dir } = await space();
    const posted = await run(postCommand, dir, ["lane"], { message: "Added the Note." });
    expect(posted.code, posted.err).toBe(0);
    expect(header(posted.json.path).author).toBeUndefined();
    expect(posted.err).toContain(NOBODY);
  });

  it("an agent is written from its folder's Agreement as written_by, beside the person", async () => {
    const { pilot, lane } = await space("Ann Lee", true);
    const posted = await run(threadsCommand, pilot, ["post", lane], { message: "Draft two is in." });
    expect(posted.code, posted.err).toBe(0);
    expect(header(posted.json.path)).toMatchObject({ author: "Ann Lee", written_by: { agent: `agent:${PILOT}`, name: "Pilot" } });
    expect(readFileSync(posted.json.path, "utf8")).toContain(`\nauthor: Ann Lee\nwritten_by:\n  agent: agent:${PILOT}\n  name: Pilot\n`);
    expect(posted.err).not.toContain("No name is on this post");
    const opened = await run(threadsCommand, pilot, ["open", lane], { depth: "full" }, false);
    expect(opened.out).toContain("claimed by Pilot, Ann Lee's agent");
  });

  it("an agent whose Agreement gives no id keeps its name as the author: nothing is made up for it", async () => {
    const { dir, lane } = await space();
    const legacy = join(dir, "agents", "d-pm");
    await run(threadsCommand, legacy, ["new", "legacy"], { about: "Legacy" });
    const posted = await run(threadsCommand, legacy, ["post", "legacy"], { message: "Next." });
    expect(header(posted.json.path).author).toBe("d-pm");
    expect(header(posted.json.path).written_by).toBeUndefined();
  });

  it("an agent posts from its own folder into a Thread named by its absolute folder, and is signed (d-pm's walk, item 3)", async () => {
    const { dir } = await space();
    const legacy = join(dir, "agents", "d-pm");
    const absolute = join(dir, "_threads", "lane");
    const posted = await run(threadsCommand, legacy, ["post", absolute], { message: "From my own folder." });
    expect(posted.code, posted.err).toBe(0);
    expect(header(posted.json.path).author).toBe("d-pm");
    expect(posted.err).not.toContain("No name is on this post");
    // A relative path still means this folder's own Threads, and a folder that isn't a Thread is refused, nothing written.
    expect((await run(threadsCommand, legacy, ["post", join(dir, "agents")], { message: "No." })).err).toContain("is not an immediate child of a _threads/ folder");
    expect((await run(threadsCommand, legacy, ["open", absolute], { depth: "name" })).code).toBe(0);
    // A Thread-shaped folder with no Space Agreement above it is refused too, and nothing is written.
    const loose = join(dir, "loose");
    mkdirSync(join(loose, "_threads", "t"), { recursive: true });
    writeFileSync(join(loose, "_threads", "t", "README.md"), "---\nname: t\n---\n");
    const refused = await run(threadsCommand, legacy, ["post", join(loose, "_threads", "t")], { message: "No." });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("No Space Agreement above this Thread");
  });

  it("an agent with nobody to write beside is written alone", async () => {
    const { pilot, lane } = await space(null, true);
    const posted = await run(threadsCommand, pilot, ["post", lane], { message: "Draft two is in.", "no-commit": true });
    expect(header(posted.json.path).author).toBeUndefined();
    expect(header(posted.json.path).written_by).toEqual({ agent: `agent:${PILOT}`, name: "Pilot" });
  });

  it("a person at a terminal is signed with the name they set", async () => {
    const { dir } = await space();
    atTerminal(true);
    const posted = await run(threadsCommand, dir, ["post", "lane"], { message: "Blue." });
    expect(header(posted.json.path).author).toBe("Ann Lee");
    expect(header(posted.json.path).written_by).toBeUndefined();
    expect(posted.err).not.toContain("No name is on this post");
  });

  it("a terminal inside an agent's shell is not a person at a terminal", async () => {
    const { dir } = await space();
    atTerminal(true); process.env.CLAUDECODE = "1";
    const posted = await run(threadsCommand, dir, ["post", "lane"], { message: "Blue." });
    expect(header(posted.json.path).author).toBeUndefined();
    atTerminal(true); process.env.IDEASPACES_AUTH = "host";
    expect(header((await run(threadsCommand, dir, ["post", "lane"], { message: "Blue." })).json.path).author).toBeUndefined();
  });

  it("a person at a terminal who set no name is nobody too, and is told what to do", async () => {
    const { dir } = await space(null);
    atTerminal(true);
    const posted = await run(threadsCommand, dir, ["post", "lane"], { message: "Blue.", "no-commit": true });
    expect(header(posted.json.path).author).toBeUndefined();
    const words = "No name is on this post: your work isn't signed yet. Have the person who owns this folder set how their changes are signed, then try again. Signing your work does not require sharing it. Or say who you are on this one post with --author <name>.";
    expect(posted.err).toContain(words);
    expect(words).not.toMatch(GIT_WORDS);
  });

  it("the flag stays for whoever types who they are", async () => {
    const { dir } = await space();
    const posted = await run(threadsCommand, dir, ["post", "lane"], { message: "Blue.", author: "Ben Okri" });
    expect(header(posted.json.path)).toMatchObject({ author: "Ben Okri" });
    expect(header(posted.json.path).written_by).toBeUndefined();
  });
});

describe("who an ask waits for", { timeout: 20_000 }, () => {
  const inbox = async (cwd: string, options: Record<string, string | boolean> = {}) => (await run(threadsCommand, cwd, ["inbox"], options));
  const ask = async (dir: string, to: string, author = "d-pm") => appendPost(join(dir, "_threads", "lane"), { body: "Which colour?", author, to: to.split(",") }).post;

  it("without --as, the reader is worked out: the Space's person is human, never the name a writer got by default", async () => {
    const { dir } = await space();
    const asked = await ask(dir, "human");
    const read = await inbox(dir);
    expect(read.code).toBe(0);
    expect(read.json.as).toEqual(["human"]);
    expect(read.json.asks.map((row: any) => row.post.id)).toEqual([asked.id]);
  });

  it("an entry nobody signed does not end an ask to the person (S1)", async () => {
    const { dir } = await space();
    const asked = await ask(dir, "human");
    // The app's line, or an agent with no folder: it states no author, and replies to the ask.
    await run(threadsCommand, dir, ["post", "lane"], { message: "Added the Note: Colours.", "reply-to": asked.id });
    expect((await inbox(dir)).json.asks.map((row: any) => row.post.id)).toEqual([asked.id]);
  });

  it("a post an agent wrote beside the person is the agent's, not the person's, whatever names the reader types", async () => {
    const { pilot, lane } = await space("Ann Lee", true);
    const dir = pilot;
    const asked = await ask(dir, "human,Ann Lee");
    await run(threadsCommand, pilot, ["post", lane], { message: "Ann is away until Thursday.", "reply-to": asked.id });
    const read = await inbox(dir, { as: "human,Ann Lee" });
    expect(read.json.asks.map((row: any) => row.post.id)).toEqual([asked.id]);
    // Another claimed writer does not stand in for the person.
    await run(threadsCommand, dir, ["post", "lane"], { message: "Blue.", author: "Reviewer", "reply-to": asked.id });
    expect((await inbox(dir, { as: "human,Ann Lee" })).json.asks.map((row: any) => row.post.id)).toEqual([asked.id]);
  });

  it("in an agent's folder the reader is that agent, by its name and its address, and its own reply ends its ask", async () => {
    const { pilot, lane } = await space("Ann Lee", true);
    const dir = pilot;
    // Pilot's own ask first: since 0.35.0's one rule, anything Pilot writes after an ask to it ends that ask.
    await run(threadsCommand, pilot, ["post", lane], { message: "Ann, may I send it?", to: "human" });
    const asked = await ask(dir, "pilot");
    let read = await inbox(pilot);
    expect(read.json.as).toEqual(["Pilot", `agent:${PILOT}`]);
    expect(read.json.asks.map((row: any) => row.post.id)).toEqual([asked.id]);
    await run(threadsCommand, pilot, ["post", lane], { message: "Thursday.", "reply-to": asked.id });
    read = await inbox(pilot);
    expect(read.json.asks).toEqual([]);
    // The agent's own ask to the person is the person's to answer, and shows who wrote it.
    const mine = await inbox(dir, { as: "human" });
    expect(mine.json.asks.map((row: any) => [row.post.author, row.post.written_by])).toEqual([["Ann Lee", { agent: `agent:${PILOT}`, name: "Pilot" }]]);
    const text = await run(threadsCommand, dir, ["inbox"], { as: "human" }, false);
    expect(text.out).toContain("claimed by Pilot, Ann Lee's agent · to human");
  });

  it("the help no longer gives the person's default name as the person, and --as is no longer required of a tool", () => {
    const help = [threadsCommand.usage, ...Object.values(threadsCommand.subcommands ?? {}), ...(threadsCommand.examples ?? [])].join("\n");
    expect(help).not.toContain("--as human,er");
    const catalog = buildCatalog({ version: "test", commit: "test" }, { version: "test", commit: "test" });
    const entry = catalog.entries.find((item) => item.id === "threads.inbox")!;
    expect(entry.parameters.required ?? []).not.toContain("as");
  });
});

 it("agent tools cannot type the writer, but terminal flags stay accepted", () => {
  const catalog = buildCatalog({ version: "test", commit: "test" }, { version: "test", commit: "test" });
  for (const entry of catalog.entries) {
    for (const key of ["author", "author_name", "author_email", "co_author", ...(entry.id === "threads.inbox" ? ["as"] : [])]) {
      expect(entry.parameters.properties?.[key], `${entry.id}.${key}`).toBeUndefined();
      expect(entry.cli?.flags[key]).toBeUndefined();
    }
  }
  expect(catalogFlagError("threads", ["post"], { author: "Ann Lee" })).toBeUndefined();
  expect(catalogFlagError("threads", ["inbox"], { as: "human" })).toBeUndefined();
  expect(catalogFlagError("commit", [], { "author-name": "Ann Lee", "author-email": "ann@example.test", "co-author": "Pilot" })).toBeUndefined();
});

it("an agent uses its caller's signing name, not the destination owner's", async () => {
  const { dir, pilot, lane } = await space();
  git(pilot, "init", "-q");
  git(pilot, "config", "user.name", "Ben Okri");
  expect(whoIsWriting(undefined, lane, pilot, false)).toMatchObject({ author: "Ben Okri", writtenBy: { name: "Pilot" } });
  expect(git(dir, "config", "user.name")).toBe("Ann Lee");
});

describe("an agent cannot stand in for the person", () => {
  it("refuses a typed person from an agent folder or an automatic caller", async () => {
    const { dir, pilot } = await space("Ann Lee", true);
    for (const author of ["human", "HUMAN", "ann lee"]) {
      const result = await run(threadsCommand, pilot, ["post", "lane"], { message: "Not the person", author });
      expect(result.code, result.err).toBe(1);
      expect(result.err).toContain("Only a person at a terminal can name the person writing.");
    }
    expect(() => whoIsWriting("human", dir, dir, false)).toThrow("Only a person at a terminal");
    expect(whoIsWriting("human", dir, dir, true).author).toBe("human");
  });

  it("a typed author never drops the folder's agent", async () => {
    const { pilot, lane } = await space("Ann Lee", true);
    const result = await run(threadsCommand, pilot, ["post", lane], { message: "Draft", author: "Reviewer" });
    expect(result.code, result.err).toBe(0);
    expect(header(result.json.path)).toMatchObject({ author: "Reviewer", written_by: { agent: `agent:${PILOT}`, name: "Pilot" } });
  });

  it.each(["human", "HUMAN", "person", "agent", "everyone", "Ann Lee"])("refuses the agent name %s, with or without an id", async (name) => {
    const { dir, pilot, lane } = await space("Ann Lee", true);
    for (const id of [PILOT, undefined]) {
      agent(dir, "pilot", name, id);
      expect(() => whoIsWriting(undefined, lane, pilot, false)).toThrow("An agent needs its own name");
    }
  });

  it("a stored agent claim never supplies the person's names, even when malformed", async () => {
    const { writerNames } = await import("../local/who-is-writing.js");
    expect(writerNames({ author: "human", written_by: { agent: `agent:${PILOT}`, name: "human" } })).not.toContain("human");
    expect(writerNames({ author: "human", written_by: {} })).toEqual([]);
  });
});

 it("offers one-time signing details only to a terminal person", async () => {
  const { dir, pilot } = await space(null);
  writeFileSync(join(dir, "note.md"), "Note");
  writeFileSync(join(pilot, "note.md"), "Note");
  const runSave = (where: string) => run(commitCommand, where, ["note.md"], { message: "Save" }, false);
  atTerminal(false);
  expect((await runSave(dir)).err).not.toContain("--author-name");
  atTerminal(true);
  expect((await runSave(dir)).err).toContain("Or name yourself for this one save with --author-name and --author-email.");
  expect((await runSave(pilot)).err).not.toContain("--author-name");
  process.env.CLAUDECODE = "1";
  expect((await runSave(dir)).err).not.toContain("--author-name");
});


describe("one badly named agent does not stop everyone asking", () => {
  const reason = "Agents named with a role or the person's name are left out; give them a name of their own.";
  async function fixture() {
    const fixture = await space();
    const assistant = agent(fixture.dir, "assistant", "Assistant", "n_cccccccccccccccccccccccc");
    return { ...fixture, assistant };
  }
  it("the well-named agent can ask despite Assistant", async () => {
    const { dir, pilot, lane } = await fixture();
    const result = await run(postCommand, pilot, [lane], { message: "Which colour?", to: "human" });
    expect(result.code, result.err).toBe(0);
    expect(header(result.json.path).written_by).toEqual({ agent: `agent:${PILOT}`, name: "Pilot" });
    expect(whoCanBeAsked(lane).map(row => row.name)).not.toContain("Assistant");
    // A person's name is excluded too, without removing the person's own addressee.
    agent(dir, "assistant", "Ann Lee", "n_cccccccccccccccccccccccc");
    expect(whoCanBeAsked(lane).map(row => row.name)).toEqual(["human", "d-pm", "Pilot"]);
  });
  it("the person at a terminal can ask despite Assistant", async () => {
    const { dir, lane } = await fixture(); atTerminal(true);
    const result = await run(threadsCommand, dir, ["post", lane], { message: "Which colour?", to: "Pilot" });
    expect(result.code, result.err).toBe(0);
    expect(header(result.json.path).author).toBe("Ann Lee");
    expect(result.json.to).toEqual(["Pilot"]);
  });
  it("Assistant's own post stays refused", async () => {
    const { assistant, lane } = await fixture();
    const before = git(assistant, "status", "--porcelain");
    const result = await run(postCommand, assistant, [lane], { message: "I am the writer." });
    expect(result.code).toBe(1);
    expect(result.err).toContain("An agent needs its own name, not a role or the person's name. Nothing was written.");
    expect(git(assistant, "status", "--porcelain")).toBe(before);
  });
  it("asking Assistant is an unmatched name with an explanation", async () => {
    const { dir, lane } = await fixture(); atTerminal(true);
    const before = git(dir, "status", "--porcelain");
    const result = await run(threadsCommand, dir, ["post", lane], { message: "Which colour?", to: "Assistant" });
    expect(result.code).toBe(1);
    expect(result.err).toContain('Nobody here goes by "Assistant", so nothing was written.');
    expect(result.err).toContain(reason);
    expect(result.err).not.toMatch(GIT_WORDS);
    expect(git(dir, "status", "--porcelain")).toBe(before);
  });
});

// Security, 2026-12-24 (W23): beside an agent the app named, the person is who the app says signs now, in every folder.
describe("the person beside an agent the app named is who the app says signs now", () => {
  const keep = { agent: process.env.IDEASPACES_AGENT, signs: process.env.IDEASPACES_SIGNS_AS };
  afterEach(() => {
    keep.agent === undefined ? delete process.env.IDEASPACES_AGENT : process.env.IDEASPACES_AGENT = keep.agent;
    keep.signs === undefined ? delete process.env.IDEASPACES_SIGNS_AS : process.env.IDEASPACES_SIGNS_AS = keep.signs;
  });
  const named = () => { process.env.IDEASPACES_AGENT = JSON.stringify({ name: "Pilot", agent: `agent:${PILOT}` }); };

  it("signs the same in a folder with another name and in one with none, so its mark ends its own ask", async () => {
    const { dir, pilot, lane } = await space();
    git(pilot, "init", "-q"); git(pilot, "config", "user.name", "Ben Okri");
    const bare = realpathSync.native(mkdtempSync(join(tmpdir(), "is-writer-bare-"))); temp.push(bare);
    mkdirSync(join(bare, "_agent")); writeFileSync(join(bare, "_agent", "agreement.md"), "---\nname: Agreement — Bare\nsummary: Bare.\n---\n");
    git(bare, "init", "-q");
    named(); process.env.IDEASPACES_SIGNS_AS = "Ernests Stals";
    for (const where of [pilot, dir, bare]) expect([where, whoIsWriting(undefined, lane, where, false)]).toEqual([where, expect.objectContaining({ author: "Ernests Stals", writtenBy: { agent: `agent:${PILOT}`, name: "Pilot" } })]);
    // A typed author still wins, and can't be the person the app names.
    expect(whoIsWriting("Reviewer", lane, pilot, false).author).toBe("Reviewer");
    expect(() => whoIsWriting("ernests stals", lane, pilot, false)).toThrow("Only a person at a terminal");
  });

  it("takes nothing from the app's signer without an agent the app named with an id, or from a name that isn't one", async () => {
    const { pilot, lane } = await space();
    process.env.IDEASPACES_SIGNS_AS = "Ernests Stals";
    expect(whoIsWriting(undefined, lane, pilot, false).author).toBe("Ann Lee");
    // An agent the app names with no id keeps its own name as the author, as before.
    process.env.IDEASPACES_AGENT = JSON.stringify({ name: "Pilot" });
    expect(whoIsWriting(undefined, lane, pilot, false)).toMatchObject({ author: "Pilot", how: "agent" });
    expect(whoIsWriting(undefined, lane, pilot, false).writtenBy).toBeUndefined();
    named();
    for (const bad of ["", "human", "Two\nLines", "x".repeat(121)]) {
      process.env.IDEASPACES_SIGNS_AS = bad;
      expect([bad, whoIsWriting(undefined, lane, pilot, false).author]).toEqual([bad, "Ann Lee"]);
    }
    // The agent can't take the name the app signs with.
    process.env.IDEASPACES_SIGNS_AS = "Pilot";
    expect(() => whoIsWriting(undefined, lane, pilot, false)).toThrow("An agent needs its own name");
  });
});
