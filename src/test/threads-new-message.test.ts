// A Thread opened with the writer's own words: `threads new --message` writes them as
// the opening post, signed as `threads post` signs, asking whom `--to` names. The app passes the person's press as a witness
// for one more act, the opening: the Thread is the folder `threads new` makes, `reply_to` is `new`, and the kind is `post`.
// Without --message the opening is the title, unsigned, as before. Every refusal comes before the folder is made.
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseThreadPost } from "@ideaspaces/protocol";
import { allowedFlags } from "../agent-tools/flags.js";

const BUNDLE = resolve("bundle/ideaspaces.js");
/** --person-fd is the macOS app's witness, read from a socket; the app never runs it on Windows. */
const WINDOWS = process.platform === "win32";
const PILOT = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

/** The app's environment for the CLI: no terminal, no agent's marks, its own home and an empty Git config. */
function appEnv(dir: string, more: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: join(dir, "no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1", IDEASPACES_AUTH: "host", ...more };
}

interface Run { code: number; out: string; err: string; json?: Record<string, any> }
/** The bundle, as the app starts it, with `witness` written on fd 3 when given. */
function cli(cwd: string, args: string[], env: NodeJS.ProcessEnv, witness?: string): Promise<Run> {
  const child = spawn(process.execPath, [BUNDLE, ...args], { cwd, env, stdio: ["ignore", "pipe", "pipe", ...(witness !== undefined ? ["pipe" as const] : [])] });
  let out = "", err = "";
  child.stdout!.on("data", (d) => { out += d; });
  child.stderr!.on("data", (d) => { err += d; });
  if (witness !== undefined) { const pipe = child.stdio[3] as NodeJS.WritableStream; pipe.on("error", () => undefined); pipe.end(witness); }
  return new Promise((done) => child.on("close", (code) => {
    let json: Record<string, any> | undefined;
    try { json = JSON.parse(out); } catch { /* not JSON */ }
    done({ code: code ?? -1, out, err, json });
  }));
}

/** A Space whose person set the name Ann Lee, with the agent Pilot (its own id), committed. */
function space(): { dir: string; pilot: string } {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-new-message-"))); temp.push(dir);
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: n_0123456789abcdef01234567\n---\n");
  const pilot = join(dir, "agents", "pilot");
  mkdirSync(join(pilot, "_agent"), { recursive: true });
  writeFileSync(join(pilot, "_agent", "agreement.md"), `---\nname: Agreement — Pilot\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: Pilot works here.\nroot_node_id: ${PILOT}\n---\n`);
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "user.name", "Ann Lee"); git(dir, "config", "user.email", "ann@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  // A first Thread, so the ones under test open with their title, not the place's line.
  mkdirSync(join(dir, "_threads", "earlier"), { recursive: true });
  return { dir, pilot };
}

/** The app's witness for a new Thread's opening words. */
function opening(person: string, act: { thread: string; body: string; to?: string[]; reply_to?: string; kind?: string }, expires = Date.now() + 60_000): string {
  return JSON.stringify({ person, act: { thread: act.thread, reply_to: act.reply_to ?? "new", kind: act.kind ?? "post", body_sha256: sha(act.body), ...(act.to ? { to: act.to } : {}) }, expires });
}
const postsIn = (thread: string) => readdirSync(thread).filter((name) => name.endsWith(".md") && name !== "README.md");
const header = (path: string) => (parseThreadPost(readFileSync(path, "utf8"), path) as any).post.frontmatter as Record<string, unknown>;
const bodyOf = (path: string) => (parseThreadPost(readFileSync(path, "utf8"), path) as any).post.body as string;
const make = (slug: string, more: string[]) => ["threads", "new", slug, "--about", "Plan the week", ...more, "--json"];

describe.skipIf(!existsSync(BUNDLE) || WINDOWS)("threads new --message: the opening in the writer's own words (requires npm run build)", { timeout: 60_000 }, () => {
  it("the app's call: one opening post, the person's words, by the person, asking whom --to names", async () => {
    const { dir } = space();
    const words = "What should we ship first?\n\nI lean to the reply bar.";
    const thread = join(dir, "_threads", "week");
    const ran = await cli(dir, make("week", ["--message", words, "--to", "Pilot", "--person-fd", "3"]), appEnv(dir), opening("Ann Lee", { thread, body: words, to: ["Pilot"] }));
    expect(ran.code, ran.err).toBe(0);
    expect(ran.json).toMatchObject({ path: thread, slug: "week", author: "Ann Lee", to: ["Pilot"] });
    expect(ran.json!.written_by).toBeUndefined();
    const files = postsIn(thread);
    expect(files).toHaveLength(1); // no title post before the words
    const path = join(thread, files[0]!);
    expect(header(path)).toMatchObject({ author: "Ann Lee", to: "Pilot", name: "Plan the week" }); // one addressee is written as a string
    expect(header(path).written_by).toBeUndefined();
    expect(bodyOf(path).trim()).toBe(words);
    expect(ran.json!.opening_post_id).toBe(header(path).id);
  });

  it("the witness names the whole act: other words, another folder, a reply, another kind or other askees are refused, and no folder is made", async () => {
    const { dir } = space();
    const words = "Hello.";
    const thread = join(dir, "_threads", "week");
    const acts = [
      { thread, body: "Something else." },
      { thread: join(dir, "_threads", "other"), body: words },
      { thread, body: words, reply_to: "msg_1" },
      { thread, body: words, kind: "closure" },
      { thread, body: words, to: ["Pilot"] },
    ];
    for (const act of acts) {
      const ran = await cli(dir, make("week", ["--message", words, "--person-fd", "3"]), appEnv(dir), opening("Ann Lee", act));
      expect(ran.code, JSON.stringify(act)).not.toBe(0);
      expect(ran.err + ran.out).toMatch(/The app's witness is for another post/);
      expect(existsSync(thread)).toBe(false);
    }
    const asked = await cli(dir, make("week", ["--message", words, "--to", "Pilot", "--person-fd", "3"]), appEnv(dir), opening("Ann Lee", { thread, body: words }));
    expect(asked.code).not.toBe(0);
    expect(existsSync(thread)).toBe(false);
  });

  it("refuses an expired witness, and one in an agent's shell, writing nothing", async () => {
    const { dir } = space();
    const thread = join(dir, "_threads", "week");
    const expired = await cli(dir, make("week", ["--message", "Hi.", "--person-fd", "3"]), appEnv(dir), opening("Ann Lee", { thread, body: "Hi." }, Date.now() - 1));
    expect(expired.code).not.toBe(0);
    expect(expired.err + expired.out).toMatch(/expired/);
    const agent = await cli(dir, make("week", ["--message", "Hi.", "--person-fd", "3"]), appEnv(dir, { CLAUDECODE: "1" }), opening("Ann Lee", { thread, body: "Hi." }));
    expect(agent.code).not.toBe(0);
    expect(agent.err + agent.out).toMatch(/an agent's shell/);
    expect(existsSync(thread)).toBe(false);
  });

  it("refuses --person-fd beside --author, and without --message, and on IdeaSpaces, making nothing", async () => {
    const { dir } = space();
    const thread = join(dir, "_threads", "week");
    const both = await cli(dir, make("week", ["--message", "Hi.", "--author", "Scout", "--person-fd", "3"]), appEnv(dir), opening("Ann Lee", { thread, body: "Hi." }));
    expect(both.code).not.toBe(0);
    expect(both.err + both.out).toMatch(/omit --author/);
    const bare = await cli(dir, make("week", ["--person-fd", "3"]), appEnv(dir), opening("Ann Lee", { thread, body: "Plan the week" }));
    expect(bare.code).not.toBe(0);
    expect(bare.err + bare.out).toMatch(/--person-fd signs the opening words; pass them with --message/);
    expect(existsSync(thread)).toBe(false);
    const hosted = await cli(dir, ["threads", "new", "--hosted", "--name", "Week", "--summary", "Plan", "--message", "Hi.", "--person-fd", "3", "--json"], appEnv(dir), opening("Ann Lee", { thread, body: "Hi." }));
    expect(hosted.code).not.toBe(0);
    expect(hosted.err + hosted.out).toMatch(/--person-fd signs a local Thread's opening words/);
  });

  it("refuses --to and --author without --message, an empty --message, and --message with --from-note", async () => {
    const { dir } = space();
    for (const more of [["--to", "Pilot"], ["--author", "Scout"]]) {
      const ran = await cli(dir, make("week", more), appEnv(dir));
      expect(ran.code).not.toBe(0);
      expect(ran.err + ran.out).toMatch(/--to and --author go with --message/);
    }
    const empty = await cli(dir, make("week", ["--message", "  "]), appEnv(dir));
    expect(empty.code).not.toBe(0);
    expect(empty.err + empty.out).toMatch(/can't be empty/);
    writeFileSync(join(dir, "idea.md"), "---\nname: Idea\nsummary: An idea.\n---\n\n# Idea\n");
    const note = await cli(dir, ["threads", "new", "week", "--from-note", "idea.md", "--message", "Hi.", "--json"], appEnv(dir));
    expect(note.code).not.toBe(0);
    expect(note.err + note.out).toMatch(/omit --message/);
    expect(existsSync(join(dir, "_threads", "week"))).toBe(false);
  });

  it("refuses a name nobody here goes by, with the list, before the folder is made", async () => {
    const { dir } = space();
    const ran = await cli(dir, make("week", ["--message", "Hi.", "--to", "Zed"]), appEnv(dir));
    expect(ran.code).not.toBe(0);
    expect(ran.err + ran.out).toMatch(/"Zed"[\s\S]*Pilot/);
    expect(existsSync(join(dir, "_threads", "week"))).toBe(false);
  });

  it("an agent's opening is signed as its posts are: the person, written by the agent", async () => {
    const { dir, pilot } = space();
    const own = await cli(pilot, make("week", ["--message", "I'll start."]), appEnv(dir));
    expect(own.code, own.err).toBe(0);
    const path = join(own.json!.path, postsIn(own.json!.path)[0]!);
    expect(header(path)).toMatchObject({ author: "Ann Lee", written_by: { agent: `agent:${PILOT}`, name: "Pilot" } });
    expect(own.json).toMatchObject({ author: "Ann Lee", written_by: { agent: `agent:${PILOT}`, name: "Pilot" } });
  });

  it("without --message, the opening is the title and unsigned, as before", async () => {
    const { dir } = space();
    const ran = await cli(dir, make("week", []), appEnv(dir));
    expect(ran.code, ran.err).toBe(0);
    const files = postsIn(ran.json!.path);
    expect(files).toHaveLength(1);
    const path = join(ran.json!.path, files[0]!);
    expect(header(path).author).toBeUndefined();
    expect(bodyOf(path).trim()).toBe("Plan the week");
    expect(ran.json!.author).toBeUndefined();
  });
});

describe("threads new: the catalog", () => {
  it("takes --message, --to and --author locally", () => {
    const local = allowedFlags("threads.new", "local");
    for (const flag of ["message", "to", "author"]) expect(local.has(flag), flag).toBe(true);
  });
});
