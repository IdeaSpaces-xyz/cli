import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendPost } from "../local/threads.js";
import { threadsCommand } from "../commands/threads.js";

/**
 * A host's Ended and its rows' facts, in the same read as the open asks (Performance msg_c74db4f4, piece 1): the asks to
 * the reader that ended, by the protocol's one rule, each with the entry that ended it read from its file; and each ask's
 * place in its folder and its tags, so a host reads no post file again. Through the index and from the files alike.
 */
const ROOT_ID = "n_0123456789abcdef01234567";
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, IDEASPACES_READER: process.env.IDEASPACES_READER, IDEASPACES_THREAD_INDEX: process.env.IDEASPACES_THREAD_INDEX };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-inbox-ended-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  delete process.env.IDEASPACES_READER;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: ${ROOT_ID}\n---\n`);
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "er"); git(dir, "config", "user.email", "er@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}
async function threads(dir: string, args: string[], options: Record<string, string | boolean>) {
  const before = process.cwd(); process.chdir(dir);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "", err = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { err += chunk; return true; }) as typeof process.stderr.write;
  try {
    const code = await threadsCommand.run(args, options, { json: true, quiet: false, yes: false, help: false });
    return { code, json: code === 0 && out ? JSON.parse(out) : undefined, err };
  } catch (error) {
    return { code: 1, json: undefined, err: err + (error instanceof Error ? error.message : String(error)) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
// Entries by other people are fixture data, not impersonations through the caller's CLI.
type PostOptions = Parameters<typeof appendPost>[1];
const post = (dir: string, thread: string, options: Partial<PostOptions> & { body: string }) => appendPost(join(dir, "_threads", thread), options as PostOptions).post;

/** Four asks to the person that ended four ways, one still open, one to someone else, in two Threads. */
async function ended(dir: string) {
  await threads(dir, ["new", "lane"], { about: "Lane" });
  await threads(dir, ["new", "shut"], { about: "Shut" });
  const replied = post(dir, "lane", { body: "Blue or green?", author: "d-pm", to: ["human"], name: "Colour", tags: ["decision", "ui"] });
  post(dir, "lane", { body: "Green, please.\nWith a border.", author: "er", replyTo: [replied.id] });
  const withdrawn = post(dir, "lane", { body: "Ship it today?", author: "d-pm", to: ["human"] });
  // Since protocol 0.36.0 an asker withdraws an ask with a withdrawn mark on it; a correction keeps the ask.
  const correction = post(dir, "lane", { body: "Not today: wrong ask.", author: "d-pm", kind: "mark", mark: "withdrawn", replyTo: [withdrawn.id] });
  const ticked = post(dir, "lane", { body: "Merge the branch?", author: "Integrator", to: ["human"] });
  const tick = post(dir, "lane", { body: "Merged, for the person.", author: "er", writtenBy: { agent: "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa", name: "Helper" }, kind: "mark", mark: "done", replyTo: [ticked.id] });
  const open = post(dir, "lane", { body: "And the icon?", author: "d-pm", to: ["human"], tags: ["ui"] });
  post(dir, "lane", { body: "Not for you.", author: "d-pm", to: ["Integrator"] });
  const closedAsk = post(dir, "shut", { body: "Anything else here?", author: "Scout", to: ["human"] });
  const closing = post(dir, "shut", { body: "Done here.", author: "Scout", kind: "closure", closed: true });
  return { replied, withdrawn, correction, ticked, tick, open, closedAsk, closing };
}

for (const mode of ["index", "files"] as const) {
  describe(`threads inbox --ended-days, ${mode}`, () => {
    it("lists the asks to the reader that ended, each with the entry that ended it, beside the open ones", async () => {
      const dir = space();
      if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off";
      const p = await ended(dir);
      const read = (await threads(dir, ["inbox"], { as: "human,er", "ended-days": "30" })).json;
      // Windows has no index (thread-index.ts: reason platform): both modes read the files there.
      expect(read.index.source).toBe(process.platform === "win32" ? "files" : mode);
      expect(read.asks.map((ask: any) => ask.post.id)).toEqual([p.open.id]);
      const byId = new Map(read.ended.map((row: any) => [row.post.id, row]));
      expect([...byId.keys()].sort()).toEqual([p.replied.id, p.withdrawn.id, p.ticked.id, p.closedAsk.id].sort());
      expect(byId.get(p.replied.id)).toMatchObject({ state: "answered", slug: "lane", thread_name: "Lane", matched: ["human"],
        post: { author: "d-pm", name: "Colour", excerpt: "Blue or green?", tags: ["decision", "ui"] },
        ending: { author: "er", kind: "post", in_reply_to: [p.replied.id], body: "Green, please.\nWith a border." } });
      expect(byId.get(p.withdrawn.id)).toMatchObject({ state: "withdrawn", ending: { id: p.correction.id, kind: "mark", mark: "withdrawn", body: "Not today: wrong ask." } });
      expect(byId.get(p.ticked.id)).toMatchObject({ state: "answered", agent: "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa",
        ending: { id: p.tick.id, kind: "mark", mark: "done", written_by: { agent: "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa", name: "Helper" } } });
      expect(byId.get(p.closedAsk.id)).toMatchObject({ state: "closed", slug: "shut", ending: { id: p.closing.id, kind: "closure" } });
      for (const row of read.ended) expect(typeof row.at).toBe("string");
      // Newest ending first.
      expect([...read.ended.map((row: any) => row.at)]).toEqual([...read.ended.map((row: any) => row.at)].sort().reverse());
    });

    it("carries each ask's place in its folder and its tags, as a host lists the folder", async () => {
      const dir = space();
      if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off";
      const p = await ended(dir);
      const read = (await threads(dir, ["inbox"], { as: "human,er" })).json;
      const files = readdirSync(join(dir, "_threads", "lane")).filter((name) => name.endsWith(".md") && name !== "README.md").sort();
      expect(read.asks[0].post).toMatchObject({ id: p.open.id, tags: ["ui"], seq: files.findIndex((name) => name.endsWith(`${p.open.id}.md`)) });
      expect(read.ended).toBeUndefined();
    });

    it("where only the reader ends asks, a tick ends nothing: that ask is open, not ended", async () => {
      const dir = space();
      if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off";
      const p = await ended(dir);
      const read = (await threads(dir, ["inbox"], { as: "human,er", "ended-days": "30", "only-reader-ends": "lane" })).json;
      expect(read.asks.map((ask: any) => ask.post.id).sort()).toEqual([p.ticked.id, p.open.id].sort());
      expect(read.ended.map((row: any) => row.post.id)).not.toContain(p.ticked.id);
    });
  });
}

describe("threads inbox --ended-days, before the cut-over", () => {
  it("an ask from before the host's cut-over was withdrawn by its asker's correction, and Ended shows that correction", async () => {
    const dir = space();
    await threads(dir, ["new", "old-rule"], { about: "Old rule" });
    const ask = post(dir, "old-rule", { body: "Rename it?", author: "d-pm", to: ["human"] });
    const correction = post(dir, "old-rule", { body: "Never mind.", author: "d-pm", kind: "correction", supersedes: ask.id, replyTo: [ask.id] });
    // Every post here was written before this cut-over: protocol 0.35.0's rule reads them, under which a correction withdraws.
    const cutover = new Date(Date.now() + 3_600_000).toISOString();
    const read = (await threads(dir, ["inbox"], { as: "human,er", "ended-days": "30", cutover })).json;
    expect(read.ended.map((row: any) => [row.post.id, row.state, row.ending?.id, row.ending?.kind])).toEqual([[ask.id, "withdrawn", correction.id, "correction"]]);
    // By today's rule the same correction keeps the ask open.
    expect((await threads(dir, ["inbox"], { as: "human,er", "ended-days": "30", cutover: "none" })).json.asks.map((row: any) => [row.post.id, row.asks_since])).toEqual([[correction.id, ask.id]]);
  });
});

describe("threads inbox --ended-days, its bounds", () => {
  it("leaves out an ask that ended before the window, and refuses a window it can't read", async () => {
    const dir = space();
    await threads(dir, ["new", "old"], { about: "Old" });
    const ask = post(dir, "old", { body: "Long ago?", author: "d-pm", to: ["human"] });
    post(dir, "old", { body: "Yes.", author: "er", replyTo: [ask.id] });
    // Its words dated two months back, as an old Thread's are.
    for (const name of readdirSync(join(dir, "_threads", "old")).filter((n) => n.endsWith(".md") && n !== "README.md")) {
      const path = join(dir, "_threads", "old", name);
      const text = execFileSync("cat", [path], { encoding: "utf8" }).replace(/^date: .*$/m, "date: 2026-09-01T10:00:00.000Z");
      writeFileSync(path, text);
    }
    const read = (await threads(dir, ["inbox"], { as: "human,er", "ended-days": "30" })).json;
    expect(read.ended).toEqual([]);
    for (const days of ["0", "91", "x"]) expect((await threads(dir, ["inbox"], { as: "human", "ended-days": days })).err).toMatch(/--ended-days must be a whole number/);
    expect((await threads(dir, ["inbox"], { readers: "human", "ended-days": "30" })).err).toMatch(/--readers .* no --ended-days/);
  });
});
