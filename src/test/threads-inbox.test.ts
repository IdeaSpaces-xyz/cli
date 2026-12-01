import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendPost } from "../local/threads.js";
import { threadsCommand } from "../commands/threads.js";

const ROOT_ID = "n_0123456789abcdef01234567";
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, IDEASPACES_READER: process.env.IDEASPACES_READER };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
/** An agent of the Space, by its folder's Agreement: who a post asks is matched against these (ask-matched.test.ts). */
function agent(dir: string, folder: string, name: string): void {
  mkdirSync(join(dir, "agents", folder, "_agent"), { recursive: true });
  writeFileSync(join(dir, "agents", folder, "_agent", "agreement.md"), `---\nname: Agreement — ${name}\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: ${name} works here.\n---\n`);
}
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-inbox-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  delete process.env.IDEASPACES_READER;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: ${ROOT_ID}\n---\n`);
  agent(dir, "d-pm", "d-pm"); agent(dir, "ui-ux", "UI/UX"); agent(dir, "integrator", "Integrator");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "er"); git(dir, "config", "user.email", "er@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}

async function threads(dir: string, args: string[], options: Record<string, string | boolean>, json = true) {
  const before = process.cwd(); process.chdir(dir);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "", err = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { err += chunk; return true; }) as typeof process.stderr.write;
  try {
    const code = await threadsCommand.run(args, options, { json, quiet: false, yes: false, help: false });
    return { code, json: json && code === 0 && out ? JSON.parse(out) : undefined, out, err };
  } catch (error) {
    return { code: 1, json: undefined, out, err: err + (error instanceof Error ? error.message : String(error)) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
// Entries by other people are fixture data, not impersonations through the caller's CLI.
const post = async (dir: string, thread: string, options: Record<string, string>) => appendPost(join(dir, "_threads", thread), {
  body: options.message, author: options.author, name: options.name, to: options.to?.split(","), replyTo: options["reply-to"]?.split(","),
}).post;
const inbox = async (dir: string, options: Record<string, string | boolean> = { as: "human,er" }) => (await threads(dir, ["inbox"], options)).json;

describe("threads inbox", () => {
  it("lists what asks you, oldest first, until you answer it; never your own, never someone else's", async () => {
    const dir = space();
    await threads(dir, ["new", "lane"], { about: "Lane" });
    await threads(dir, ["new", "quiet"], { about: "Quiet" });
    const first = await post(dir, "lane", { message: "Which colour should the button be?", author: "d-pm", to: "human", name: "Colour" });
    // Your own post before the next ask: since 0.35.0's one rule, anything you write in a Thread ends the asks above it.
    await post(dir, "quiet", { message: "I ask myself.", author: "er", to: "human" });
    const second = await post(dir, "quiet", { message: "Save or Keep?", author: "d-pm", to: "er,UI/UX" });
    await post(dir, "lane", { message: "For someone else.", author: "d-pm", to: "Integrator" });

    let read = await inbox(dir);
    expect(read.schema).toBe("ideaspaces.threads.inbox.v1");
    expect(read.asks.map((ask: any) => [ask.post.id, ask.matched])).toEqual([[first.id, ["human"]], [second.id, ["human"]]]);
    expect(read.asks[0]).toMatchObject({ slug: "lane", thread_name: "Lane", to: ["human"],
      post: { author: "d-pm", name: "Colour", excerpt: "Which colour should the button be?" } });
    expect(read.sides).toEqual({ local: { complete: true }, hosted: { state: "not_checked" } });

    // Answered: a later post of yours that replies to it.
    await post(dir, "lane", { message: "Blue.", author: "er", "reply-to": first.id });
    read = await inbox(dir);
    expect(read.asks.map((ask: any) => ask.post.id)).toEqual([second.id]);
    // Read is not answered: an ask stays until it is (the human, v23 msg_ef8b252e).
    await threads(dir, ["ack", "quiet"], { through: second.id });
    await threads(dir, ["open", "lane"], { new: true, ack: true, depth: "full" });
    expect((await inbox(dir)).asks.map((ask: any) => ask.post.id)).toEqual([second.id]);
    // Answered by another of your names is answered.
    await post(dir, "quiet", { message: "Keep.", author: "human", "reply-to": second.id });
    expect((await inbox(dir)).asks).toEqual([]);
  });

  it("asks each name on its own: a firefly's answer leaves the person's ask", async () => {
    const dir = space();
    await threads(dir, ["new", "lane"], { about: "Lane" });
    const ask = await post(dir, "lane", { message: "Can you check?", author: "d-pm", to: "human,Integrator" });
    await post(dir, "lane", { message: "Checked.", author: "Integrator", "reply-to": ask.id });
    expect((await inbox(dir, { as: "Integrator", reader: "integrator" })).asks).toEqual([]);
    expect((await inbox(dir, { as: "human" })).asks.map((row: any) => row.post.id)).toEqual([ask.id]);
  });

  it("then says what moved since your position, with each Thread's newest post; the first look sets a baseline", async () => {
    const dir = space();
    await threads(dir, ["new", "lane"], { about: "Lane" });
    const first = await inbox(dir);
    expect(first.moved).toMatchObject({ baseline: true, threads: [] });
    await post(dir, "lane", { message: "News.", author: "d-pm", name: "What moved" });
    const later = await inbox(dir);
    expect(later.moved.baseline).toBe(false);
    expect(later.moved.threads).toEqual([expect.objectContaining({ slug: "lane", name: "Lane", new_posts: 1, newest: expect.objectContaining({ author: "d-pm", name: "What moved" }) })]);
    expect(later.asks).toEqual([]);
  });

  it("says when a post can't be read, so a hidden ask never looks like an empty inbox", async () => {
    const dir = space();
    await threads(dir, ["new", "lane"], { about: "Lane" });
    await post(dir, "lane", { message: "Here?", author: "d-pm", to: "human" });
    writeFileSync(join(dir, "_threads", "lane", "2026-11-21T10-00-00-000Z-msg_broken.md"), "---\nid: msg_broken\nto: human\ndate: [not a date\n---\nBroken.\n");
    const read = await inbox(dir, { as: "human" });
    expect(read.sides.local.complete).toBe(false);
    expect(read.sides.local.warnings).toEqual([expect.stringContaining("Thread lane has 1 post that can't be read")]);
  });

  it("works out who is reading, and reports the hosted side without failing the local one", async () => {
    const dir = space();
    const none = await threads(dir, ["inbox"], {});
    expect(none.code).toBe(0);
    expect(none.json.as).toEqual(["human"]);
    await threads(dir, ["new", "lane"], { about: "Lane" });
    const ask = await post(dir, "lane", { message: "Here?", author: "d-pm", to: "human" });
    const read = await inbox(dir, { as: "human", hosted: true });
    expect(read.asks.map((row: any) => row.post.id)).toEqual([ask.id]);
    expect(read.sides.hosted.state).toBe("unavailable");
    expect(read.hosted).toEqual([]);
    const text = await threads(dir, ["inbox"], { as: "human" }, false);
    expect(text.out).toContain("Asks you (1):");
    expect(text.out).toContain("Answer with threads post <thread> --reply-to <post-id>");
  });
});
