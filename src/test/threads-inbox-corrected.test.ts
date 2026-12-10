import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendPost } from "../local/threads.js";
import { threadsCommand } from "../commands/threads.js";

/**
 * The Inbox shows an ask as its asker last corrected it. The case that found it: an agent's card to the person, then its
 * correction (`supersedes` the card, `to` the person, beside it rather than under it). The row kept the old card's words
 * and the correction never showed. Through the index and from the files alike.
 */
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, IDEASPACES_READER: process.env.IDEASPACES_READER, IDEASPACES_THREAD_INDEX: process.env.IDEASPACES_THREAD_INDEX };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-inbox-corrected-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  delete process.env.IDEASPACES_READER;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: n_0123456789abcdef01234567\n---\n");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "er"); git(dir, "config", "user.email", "er@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}
async function threads(dir: string, args: string[], options: Record<string, string | boolean>) {
  const before = process.cwd(); process.chdir(dir);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    const json = options.text !== true;
    const { text: _text, ...flags } = options;
    const code = await threadsCommand.run(args, flags, { json, quiet: false, yes: false, help: false });
    expect(code).toBe(0);
    return json && out ? JSON.parse(out) : out;
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
type PostOptions = Parameters<typeof appendPost>[1];
// Entries by other people are fixture data, not impersonations through the caller's CLI.
const post = (dir: string, options: Partial<PostOptions> & { body: string }) => appendPost(join(dir, "_threads", "lane"), options as PostOptions).post;

const WPM = { author: "er", writtenBy: { agent: "agent:n_5b947635acc6e6d084947f6d", name: "w-pm" } };

async function card(dir: string) {
  await threads(dir, ["new", "lane"], { about: "Lane" });
  const start = post(dir, { body: "Sharing.", author: "er" });
  const ask = post(dir, { body: "Two questions.", ...WPM, to: ["human"], name: "Card: two questions", summary: "Old.", tags: ["card"], replyTo: [start.id] });
  const fix = post(dir, { body: "Corrected after the read.", ...WPM, to: ["human"], name: "Card, corrected", summary: "New.", tags: ["card", "v2"], kind: "correction", supersedes: ask.id, replyTo: [start.id] });
  return { start, ask, fix };
}

for (const mode of ["index", "files"] as const) {
  describe(`threads inbox and a corrected ask, ${mode}`, () => {
    const setup = () => { const dir = space(); if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off"; return dir; };
    const inbox = (dir: string, options: Record<string, string> = {}) => threads(dir, ["inbox"], { as: "human,er", "ended-days": "30", ...options });

    it("shows one row, the correction's words and id, with the ask's own id beside them", async () => {
      const dir = setup();
      const p = await card(dir);
      const read = await inbox(dir);
      expect(read.index.source).toBe(process.platform === "win32" ? "files" : mode);
      expect(read.asks).toHaveLength(1);
      expect(read.asks[0]).toMatchObject({ asks_since: p.ask.id, matched: ["human"], to: ["human"],
        post: { id: p.fix.id, name: "Card, corrected", summary: "New.", excerpt: "Corrected after the read.", tags: ["card", "v2"], date: p.fix.date, written_by: WPM.writtenBy } });
      expect(read.asks[0].since).toMatchObject({ replies: [], corrections: [], below: [], later: 1 });
      expect(read.by_thread[0].asks).toEqual([p.fix.id]);
      // A second read, from the stored index, says the same.
      expect((await inbox(dir)).asks).toEqual(read.asks);
      const text = await threads(dir, ["inbox"], { as: "human,er", text: true });
      expect(text).toContain(`corrects ${p.ask.id}`);
    });

    it("takes the newest of the asker's corrections, which needn't name anyone", async () => {
      const dir = setup();
      const p = await card(dir);
      const newest = post(dir, { body: "Once more.", ...WPM, kind: "correction", supersedes: p.ask.id, replyTo: [p.ask.id] });
      const read = await inbox(dir);
      expect(read.asks.map((row: any) => [row.post.id, row.asks_since, row.post.excerpt])).toEqual([[newest.id, p.ask.id, "Once more."]]);
    });

    it.each(["the correction", "the ask"])("ends on a reply under %s, and Ended keeps the corrected words", async (under) => {
      const dir = setup();
      const p = await card(dir);
      await inbox(dir);
      const answer = post(dir, { body: "Yes.", author: "er", replyTo: [under === "the ask" ? p.ask.id : p.fix.id] });
      const read = await inbox(dir);
      expect(read.asks).toEqual([]);
      expect(read.ended).toMatchObject([{ state: "answered", asks_since: p.ask.id, post: { id: p.fix.id, name: "Card, corrected", excerpt: "Corrected after the read." }, ending: { id: answer.id } }]);
    });

    it("changes nothing for someone else's correction", async () => {
      const dir = setup();
      await threads(dir, ["new", "lane"], { about: "Lane" });
      const ask = post(dir, { body: "Mine.", ...WPM, to: ["human"], name: "Ask" });
      post(dir, { body: "Not yours.", author: "er", writtenBy: { agent: "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa", name: "Other" }, kind: "correction", supersedes: ask.id, replyTo: [ask.id] });
      const read = await inbox(dir);
      expect(read.asks).toHaveLength(1);
      expect(read.asks[0].post).toMatchObject({ id: ask.id, name: "Ask", excerpt: "Mine." });
      expect(read.asks[0].asks_since).toBeUndefined();
      // It is still said to have happened.
      expect(read.asks[0].since.replies).toMatchObject([{ kind: "correction" }]);
    });

    it("is its own ask to a reader only the correction names", async () => {
      const dir = setup();
      await threads(dir, ["new", "lane"], { about: "Lane" });
      post(dir, { body: "Reading.", author: "Security" });
      const ask = post(dir, { body: "First.", ...WPM, to: ["human"] });
      const fix = post(dir, { body: "And you.", ...WPM, to: ["human", "Security"], kind: "correction", supersedes: ask.id, replyTo: [ask.id] });
      const read = await threads(dir, ["inbox"], { readers: "human,Security" });
      const rows = Object.fromEntries(read.readers.map((row: any) => [row.reader, row.asks.map((one: any) => [one.post.id, one.asks_since])]));
      expect(rows).toEqual({ human: [[fix.id, ask.id]], Security: [[fix.id, undefined]] });
    });

    it("keeps the ask's own words when, before the cut-over, the correction withdrew it", async () => {
      const dir = setup();
      await threads(dir, ["new", "lane"], { about: "Lane" });
      const ask = post(dir, { body: "Old ask.", author: "d-pm", to: ["human"] });
      post(dir, { body: "Never mind.", author: "d-pm", kind: "correction", supersedes: ask.id, replyTo: [ask.id] });
      const read = await inbox(dir, { cutover: "2999-01-01T00:00:00.000Z" });
      expect(read.ended).toMatchObject([{ state: "withdrawn", post: { id: ask.id, excerpt: "Old ask." } }]);
      expect(read.ended[0].asks_since).toBeUndefined();
    });
  });
}
