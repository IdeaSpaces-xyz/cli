import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAID_FORBIDDEN_WORDS } from "@ideaspaces/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lookCommand } from "../commands/look.js";
import { mapCommand } from "../commands/map.js";
import { postCommand } from "../commands/post.js";
import { writeCommand } from "../commands/write.js";
import { appendPost, createThread } from "../local/threads.js";
import { commandHelp } from "../router.js";
import type { CommandDef, GlobalFlags } from "../types.js";

// The four verbs, `map`, `look`, `post` and `write`, on a folder on this computer or a hosted Thread
// (protocol 0.36.0, schema/verbs.md). The text route speaks the person's words; `--json` keeps its fields.

const FIXTURES = join(__dirname, "fixtures", "hosted-threads");
const fixture = (name: string): any => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));
const T = "x_0123456789abcdef0123456789abcdef";
const SERVICE = "https://api.ideaspaces.test";
const JSON_FLAGS: GlobalFlags = { json: true, quiet: false, yes: false, help: false };
const TEXT: GlobalFlags = { json: false, quiet: false, yes: false, help: false };

let root: string;
let home: string;
let cwd: string;
let calls: Array<{ method: string; path: string; body?: string }>;
let head: Record<string, unknown>;

const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

async function run(command: CommandDef, args: string[], flags: Record<string, string | boolean> = {}, global: GlobalFlags = TEXT) {
  let out = "";
  let err = "";
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((s: string) => { err += s; return true; }) as typeof process.stderr.write;
  let exit: number;
  try { exit = await command.run(args, flags, global); } finally { process.stdout.write = stdout; process.stderr.write = stderr; }
  return { exit, out, err, all: out + err, data: global.json && out ? JSON.parse(out) : undefined };
}

/** What a reader sees may name no part of what keeps the history underneath. Paths and ids are left out. */
function plainly(text: string) {
  // A `repo:n_…` address is the service's own id for a thing, echoed back; not a word said about it.
  const read = text.split(root).join("<space>").split(home).join("<home>").replace(/\brepo:n_[0-9a-f]+/g, "<address>").replace(/https:\/\/ideaspaces\.xyz\/repos\/n_[0-9a-f]+/g, "<address>");
  // `repo` and `repos` are the person's words for a folder of Markdown (protocol PR 130 drops them from the list); the installed package still has them.
  for (const word of SAID_FORBIDDEN_WORDS.filter((w) => w !== "repo" && w !== "repos")) {
    expect(read, `"${word}" in:\n${read}`).not.toMatch(new RegExp(`(?<![\\w-])${word}(?![\\w-])|--[\\w-]*${word}\\b`, "i"));
  }
}

const subjects = () => git("log", "--format=%s").split("\n");

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "is-verbs-")));
  home = realpathSync(mkdtempSync(join(tmpdir(), "is-verbs-home-")));
  cwd = process.cwd();
  process.chdir(root);
  vi.stubEnv("HOME", home);
  vi.stubEnv("IDEASPACES_AUTH", "");
  vi.stubEnv("IS_API_KEY", "");
  vi.stubEnv("IS_API_URL", "");
  mkdirSync(join(home, ".ideaspaces"), { mode: 0o700 });
  writeFileSync(join(home, ".ideaspaces", "credentials.json"), JSON.stringify({ api_url: SERVICE, api_key: "not-a-secret", username: "ada" }), { mode: 0o600 });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "verbs@example.test");
  git("config", "user.name", "Verbs Test");
  mkdirSync(join(root, "_agent"));
  writeFileSync(join(root, "_agent", "agreement.md"), "---\nname: Agreement — Space\nsummary: Space terms.\n---\n# Space\n");
  git("add", "-A");
  git("commit", "-q", "-m", "space");
  calls = [];
  head = fixture("thread-head");
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    const body = method === "GET" && url.pathname === `/api/v1/threads/${T}` ? head
      : method === "GET" && url.pathname === `/api/v1/threads/${T}/posts` ? fixture("thread-posts-latest")
      : undefined;
    return new Response(JSON.stringify(body ?? { detail: "unrouted" }), { status: body ? 200 : 500, headers: { "Content-Type": "application/json" } });
  }));
});

afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("help", () => {
  it.each([mapCommand, lookCommand, postCommand, writeCommand])("$name speaks plainly", (command) => {
    plainly(commandHelp(command, [])!);
  });
});

describe("write", () => {
  it("saves a Note and says it is not in history yet", async () => {
    const saved = await run(writeCommand, ["a.md"], { name: "A plan", content: "# A plan" });
    expect(saved.exit, saved.err).toBe(0);
    expect(saved.out).toContain("Saved A plan on this computer, not in history yet.");
    plainly(saved.all);
    expect(subjects()).toEqual(["space"]);
  });

  it("--history saves and adds that one file, and nothing else waiting", async () => {
    writeFileSync(join(root, "other.md"), "other\n");
    git("add", "other.md");
    const saved = await run(writeCommand, ["a.md"], { name: "A plan", content: "# A plan", history: true, message: "The plan" });
    expect(saved.exit, saved.err).toBe(0);
    expect(saved.out).toContain("Saved A plan and added it to history, not shared yet.");
    plainly(saved.all);
    expect(subjects()).toEqual(["The plan", "space"]);
    expect(git("show", "--name-only", "--format=", "HEAD")).toBe("a.md");
    expect(git("diff", "--cached", "--name-only")).toBe("other.md");
  });

  it("--history with only paths adds exactly those", async () => {
    writeFileSync(join(root, "a.md"), "a\n");
    writeFileSync(join(root, "b.txt"), "b\n");
    writeFileSync(join(root, "c.md"), "c\n");
    const saved = await run(writeCommand, ["a.md", "b.txt"], { history: true }, JSON_FLAGS);
    expect(saved.exit, saved.err).toBe(0);
    expect(saved.data).toMatchObject({ history: true, paths: ["a.md", "b.txt"] });
    expect(git("show", "--name-only", "--format=", "HEAD").split("\n")).toEqual(["a.md", "b.txt"]);
    const one = await run(writeCommand, ["c.md"], { history: true });
    expect(one.out).toContain("Added 1 file to history, not shared yet.");
    plainly(one.all);
  });

  it("--history with no name to save under keeps the file and says to tell the person", async () => {
    git("config", "--unset", "user.name");
    git("config", "--unset", "user.email");
    git("config", "user.useConfigOnly", "true");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(home, "none"));
    vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
    for (const name of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) vi.stubEnv(name, undefined as unknown as string);
    const saved = await run(writeCommand, ["a.md"], { content: "# A", history: true });
    expect(saved.exit).toBe(1);
    expect(saved.all).toContain("this Space doesn't have the person's name to save it under yet, so tell the person");
    plainly(saved.all);
    expect(existsSync(join(root, "a.md"))).toBe(true);
    expect(subjects()).toEqual(["space"]);
  });

  it.each([`thread:${T}`, "repo:n_0123456789abcdef01234567", `https://ideaspaces.xyz/t/${T}`])("refuses %s, naming post, and writes nothing", async (address) => {
    const refused = await run(writeCommand, [address], { content: "x" });
    expect(refused.exit).toBe(1);
    expect(refused.err).toContain("write changes only this computer");
    expect(refused.err).toContain("ideaspaces post");
    plainly(refused.all);
    expect(git("status", "--porcelain")).toBe("");
    expect(calls).toEqual([]);
  });

  it("refuses to change an entry of any folder that keeps time, naming the correction", async () => {
    mkdirSync(join(root, "memory", "_agent"), { recursive: true });
    writeFileSync(join(root, "memory", "_agent", "agreement.md"), "---\nname: Memory\nsummary: Lessons.\nkeeps_time: true\n---\n");
    // As a person types it, from the Space: Windows spells a temp folder two ways, and Git only one.
    const entry = join("memory", "2026-01-01T00-00-00-000Z-msg_lesson.md");
    const text = "---\nid: msg_lesson\ndate: 2026-01-01T00:00:00.000Z\nkind: post\n---\n\nA lesson.\n";
    writeFileSync(entry, text);
    const refused = await run(writeCommand, [entry], { content: "changed", force: true });
    expect(refused.exit).toBe(1);
    expect(refused.err).toContain("posts aren't changed");
    expect(refused.err).toContain("--kind correction --supersedes msg_lesson");
    plainly(refused.all);
    expect(readFileSync(entry, "utf8")).toBe(text);
  });

  it("says plainly when the file is there already, changed since it was read, or outside the Space", async () => {
    writeFileSync(join(root, "a.md"), "a\n");
    const there = await run(writeCommand, ["a.md"], { content: "b" });
    const moved = await run(writeCommand, ["a.md"], { content: "b", "if-match": "0".repeat(40) });
    const outside = await run(writeCommand, [join(home, "z.md")], { content: "b" });
    process.chdir(home);
    const nowhere = await run(writeCommand, ["z.md"], { content: "b" });
    for (const refused of [there, moved, outside, nowhere]) {
      expect(refused.exit).not.toBe(0);
      plainly(refused.all);
    }
  });
});

describe("post", () => {
  const thread = () => {
    const t = createThread("topic", "A topic", root);
    appendPost(t.path, { body: "Opening", name: "A topic", summary: "A topic", author: "Scout" });
    git("add", "-A");
    git("commit", "-q", "-m", "topic");
    return t;
  };

  it("says where the post went", async () => {
    thread();
    const posted = await run(postCommand, ["topic"], { message: "Done.", author: "Tester" });
    expect(posted.exit, posted.err).toBe(0);
    expect(posted.out).toContain("Posted to A topic and added to history, not shared yet.");
    plainly(posted.all);
  });

  it.each(["no-history", "no-commit"])("--%s leaves it out of history", async (flag) => {
    thread();
    const posted = await run(postCommand, ["topic"], { message: "Draft.", author: "Tester", [flag]: true });
    expect(posted.out).toContain("Posted to A topic on this computer, not in history yet.");
    plainly(posted.all);
    expect(subjects()[0]).toBe("topic");
  });

  it("opens a Thread and says so", async () => {
    const opened = await run(postCommand, [], { new: "next", name: "Next", author: "Tester" });
    expect(opened.exit, opened.err).toBe(0);
    expect(opened.out).toContain("Opened the Thread Next on this computer, not shared yet.");
    plainly(opened.all);
  });

  it("says plainly what is wrong with a request", async () => {
    thread();
    mkdirSync(join(root, "plain"));
    for (const flags of [{ message: "x", kind: "shout" }, { message: "x", parent: "nowhere" }, { message: "x", closed: "maybe" }]) {
      const refused = await run(postCommand, ["topic"], { ...flags, author: "Tester" });
      expect(refused.exit).toBe(1);
      plainly(refused.all);
    }
    plainly((await run(postCommand, ["plain"], { message: "x", author: "Tester" })).all);
  });

  it.each([T, `thread:${T}`, `https://ideaspaces.xyz/t/${T}`])("takes the hosted Thread as %s", async (target) => {
    const posted = await run(postCommand, [target], { message: "Hi", "reply-to": "msg_reply_one" });
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([`POST /api/v1/threads/${T}/posts`]);
    plainly(posted.all);
  });

  it("does not take a link to somewhere else as a hosted Thread", async () => {
    const refused = await run(postCommand, [`https://elsewhere.test/t/${T}`], { message: "Hi", "reply-to": "msg_reply_one" });
    expect(refused.exit).toBe(1);
    expect(calls).toEqual([]);
  });
});

describe("look at a hosted Thread", () => {
  it.each([T, `thread:${T}`, `https://ideaspaces.xyz/t/${T}`])("reads %s at summary", async (target) => {
    const looked = await run(lookCommand, [target]);
    expect(looked.exit, looked.err).toBe(0);
    expect(looked.out).toContain("Launch plan");
    expect(looked.out).toContain("What ships");
    expect(looked.out).not.toContain("First reply.");
    plainly(looked.all);
  });

  it("gives one line a post at children and the whole text at full", async () => {
    const children = await run(lookCommand, [`thread:${T}`], { depth: "children" });
    expect(children.out).toContain("msg_reply_one");
    expect(children.out).toContain("@ada");
    const full = await run(lookCommand, [`thread:${T}`], { depth: "full" }, JSON_FLAGS);
    expect(full.data).toMatchObject({ source: "ideaspaces", kind: "thread", depth: "full", thread: { id: T, name: "Launch plan" } });
    expect(full.data.posts).toHaveLength(2);
    expect(full.data.text).toContain("I claim to be someone else.");
    // Who wrote it is the service's record, never the post's own frontmatter.
    expect(full.data.posts[1].author).toBe("@ada");
  });

  it("refuses what it can't read there yet, before any call", async () => {
    for (const [target, flags] of [[`thread:${T}`, { post: "msg_reply_one" }], ["repo:n_0123456789abcdef01234567", {}], ["ideaspaces", {}]] as const) {
      const refused = await run(lookCommand, [target], { ...flags });
      expect(refused.exit).toBe(1);
      plainly(refused.all);
    }
    expect(calls).toEqual([]);
  });
});

describe("map", () => {
  it("at a local Thread gives its current Map, who is here and its subthreads", async () => {
    const t = createThread("topic", "A topic", root);
    writeFileSync(join(root, "why.md"), "# Why\n");
    const opening = appendPost(t.path, { body: "Opening", name: "A topic", summary: "A topic", author: "Scout", to: ["@anna"], map: { roots: [], members: [{ address: "person:@anna" }] } as never });
    const child = createThread("child", "A smaller topic", root);
    appendPost(child.path, { body: "Under it", name: "A smaller topic", summary: "x", author: "Scout", parent: `post:${opening.post.id}`, attachedTo: `post:${opening.post.id}` });
    const mapped = await run(mapCommand, ["_threads/topic"]);
    expect(mapped.exit, mapped.err).toBe(0);
    expect(mapped.out).toContain("person:@anna");
    expect(mapped.out).toContain("Scout");
    expect(mapped.out).toContain("A smaller topic");
    plainly(mapped.all);
    const data = (await run(mapCommand, [t.path], {}, JSON_FLAGS)).data;
    expect(data).toMatchObject({ kind: "thread-map", current_map: { post: opening.post.id }, subthreads: [{ name: "A smaller topic" }] });
    expect(data.who.map((who: { name: string }) => who.name)).toContain("Scout");
  });

  it("at a hosted Thread gives who is in it, by handle only", async () => {
    head = { ...head,
      participants: [{ handle: "ada", display_name: "Ada Example", grade: "Editor" }, { handle: null, display_name: "Bo Private", grade: "Viewer" }],
      pending_invites: [{ email: "carol@example.test", invite_id: "inv_1" }] };
    const mapped = await run(mapCommand, [`thread:${T}`]);
    expect(mapped.exit, mapped.err).toBe(0);
    expect(mapped.out).toContain("@ada");
    expect(mapped.out).toContain("someone without an account");
    expect(mapped.out).toContain("1 invitation not yet accepted");
    expect(mapped.all).not.toMatch(/Bo Private|Ada Example|carol@/);
    plainly(mapped.all);
    const data = (await run(mapCommand, [T], {}, JSON_FLAGS)).data;
    expect(JSON.stringify(data)).not.toMatch(/Bo Private|Ada Example|carol@/);
    expect(data).toMatchObject({ kind: "thread-map", source: "ideaspaces", pending: 1 });
  });

  it("reads what is on this computer first, whatever it is called", async () => {
    for (const name of ["x_notes", "ideaspaces"]) {
      mkdirSync(join(home, name));
      process.chdir(home);
      writeFileSync(join(home, name, "a.md"), "# A\n");
      const looked = await run(lookCommand, [name]);
      expect(looked.exit, looked.err).toBe(0);
    }
    expect(calls).toEqual([]);
  });

  it("says plainly what it can't map", async () => {
    mkdirSync(join(root, "inside"));
    for (const target of ["inside", "nowhere", home, "repo:n_0123456789abcdef01234567", "ideaspaces"]) {
      const refused = await run(mapCommand, [target]);
      expect(refused.exit, target).toBe(1);
      plainly(refused.all);
    }
    expect(calls).toEqual([]);
  });

  it("maps this Space's folder plainly", async () => {
    writeFileSync(join(root, "new.md"), "# New\n");
    plainly((await run(mapCommand, ["."])).all);
  });
});
