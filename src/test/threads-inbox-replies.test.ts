import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendPost, createThread } from "../local/threads.js";
import { threadsCommand } from "../commands/threads.js";

/**
 * "Replied to you" (v26, AX msg_2970effd, Integrator msg_4d3af766): in the Threads that moved since the reader's position, the
 * new posts that reply to a post the reader wrote, by someone else. One rule beside `onlyYours`, from facts the read already
 * holds. It clears when the position passes it, never wakes anything, and a claimed author can't make one: who wrote a post is
 * the agent its `written_by` names, else its author, and the posts a row names are read again from their files.
 */
const WINDOWS = process.platform === "win32";
const ROOT_ID = "n_0123456789abcdef01234567";
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, IDEASPACES_READER: process.env.IDEASPACES_READER, IDEASPACES_THREAD_INDEX: process.env.IDEASPACES_THREAD_INDEX };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-inbox-replies-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  delete process.env.IDEASPACES_READER;
  delete process.env.IDEASPACES_THREAD_INDEX;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: ${ROOT_ID}\n---\n`);
  for (const [folder, name] of [["d-pm", "d-pm"], ["integrator", "Integrator"], ["scout", "Scout"]]) {
    mkdirSync(join(dir, "agents", folder, "_agent"), { recursive: true });
    writeFileSync(join(dir, "agents", folder, "_agent", "agreement.md"), `---\nname: Agreement — ${name}\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: ${name} works here.\n---\n`);
  }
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
type PostOptions = Parameters<typeof appendPost>[1];
// A post a millisecond apart from the last, so file order is write order: the position counts posts, and the newest N are read.
const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3);
const post = (dir: string, thread: string, options: Partial<PostOptions> & { body: string }) => { pause(); return appendPost(join(dir, "_threads", thread), options as PostOptions).post; };
const AS_PERSON = { as: "human,er" };
const inbox = async (dir: string, options: Record<string, string | boolean> = AS_PERSON) => (await threads(dir, ["inbox"], options)).json;
const files = (dir: string) => readdirSync(join(dir, "_threads"), { recursive: true }).map(String).filter((name) => name.endsWith(".md")).sort();

for (const mode of WINDOWS ? ["files"] as const : ["index", "files"] as const) {
  describe(`threads inbox: replied to you, ${mode}`, () => {
    /** Two Threads, a baseline, then what moved: replies of every kind and the posts that are not. */
    async function moved() {
      const dir = space();
      if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off";
      const cwd = process.cwd(); process.chdir(dir);
      try { createThread("lane", "Lane"); createThread("quiet", "Quiet"); } finally { process.chdir(cwd); }
      // A post with no --reply-to names the Thread's opening post, so d-pm opens it: the person's posts are not its default parent.
      post(dir, "lane", { body: "Lane opens.", author: "d-pm" });
      const mine = post(dir, "lane", { body: "Which colour should the button be?", author: "er", name: "Colour" });
      const mineElsewhere = post(dir, "quiet", { body: "Is this thread needed?", author: "human" });
      const theirs = post(dir, "lane", { body: "Something of d-pm's.", author: "d-pm" });
      const beforeBaseline = post(dir, "lane", { body: "Replied before the position.", author: "d-pm", replyTo: [mine.id] });
      await inbox(dir); // the first look sets the baseline: nothing before it is news
      const reply = post(dir, "lane", { body: "Blue, says d-pm.", author: "d-pm", name: "Blue", replyTo: [mine.id] });
      const tick = post(dir, "lane", { body: "Done.", author: "Integrator", kind: "mark", mark: "done", replyTo: [mine.id] });
      const other = post(dir, "quiet", { body: "Not needed.", author: "Scout", replyTo: [mineElsewhere.id] });
      const own = post(dir, "lane", { body: "Thanks.", author: "er", replyTo: [mine.id] });
      const ofTheirs = post(dir, "lane", { body: "A reply to d-pm.", author: "Scout", replyTo: [theirs.id] });
      const plain = post(dir, "lane", { body: "No parent.", author: "Scout" });
      const ask = post(dir, "lane", { body: "Colour again?", author: "Scout", to: ["human"] });
      // Every file an hour old, so a plant always meets a trusted index.
      const past = new Date(Date.now() - 3_600_000);
      for (const name of files(dir)) utimesSync(join(dir, "_threads", name), past, past);
      return { dir, mine, mineElsewhere, theirs, beforeBaseline, reply, tick, other, own, ofTheirs, plain, ask };
    }

    it("lists the new posts that reply to a post you wrote, by someone else, and nothing else", async () => {
      const p = await moved();
      const read = await inbox(p.dir);
      expect(read.index.source).toBe(process.platform === "win32" ? "files" : mode);
      expect(read.replies.map((row: any) => row.post.id).sort()).toEqual([p.reply.id, p.tick.id, p.other.id].sort());
      const byId = new Map(read.replies.map((row: any) => [row.post.id, row]));
      expect(byId.get(p.reply.id)).toMatchObject({ slug: "lane", thread_name: "Lane", thread: join(p.dir, "_threads", "lane"), reason: "replied", writer: "d-pm", replying_to: p.mine.id,
        post: { id: p.reply.id, author: "d-pm", name: "Blue", excerpt: "Blue, says d-pm." } });
      // A `done` mark replies too; its kind and mark are said, so a host can read it as "marked your post done".
      expect(byId.get(p.tick.id)).toMatchObject({ writer: "Integrator", replying_to: p.mine.id, post: { kind: "mark", mark: "done" } });
      expect(byId.get(p.other.id)).toMatchObject({ slug: "quiet", writer: "Scout", replying_to: p.mineElsewhere.id });
      // Not replies to you: your own, a reply to d-pm's post, a post with no parent, an ask (it asks; it doesn't reply).
      const listed = JSON.stringify(read.replies);
      for (const id of [p.own.id, p.ofTheirs.id, p.plain.id, p.ask.id, p.beforeBaseline.id]) expect(listed).not.toContain(id);
      // The ask is still an ask, and a reply is not one.
      expect(read.asks.map((ask: any) => ask.post.id)).toEqual([p.ask.id]);
      const text = (await threads(p.dir, ["inbox"], AS_PERSON, false)).out;
      expect(text).toContain("Replied to you (3), oldest first:");
      expect(text).toContain(`${p.reply.id} · d-pm · replying to ${p.mine.id}`);
      expect(text).toContain(`${p.tick.id} · Integrator · marked your post done (${p.mine.id})`);
    });

    it("clears when you read past it, and not before: reading, listing and answering move nothing", async () => {
      const p = await moved();
      const first = await inbox(p.dir);
      expect(first.replies).toHaveLength(3);
      // Seen twice: reading is not reading past.
      expect((await inbox(p.dir)).replies).toHaveLength(3);
      await threads(p.dir, ["open", "lane"], { new: true, depth: "full" });
      expect((await inbox(p.dir)).replies).toHaveLength(3);
      const position = (await inbox(p.dir)).moved;
      await threads(p.dir, ["ack"], { recent: position.cursor });
      const after = await inbox(p.dir);
      expect(after.replies).toEqual([]);
      // A new reply after the position is new again, and only it.
      const later = post(p.dir, "lane", { body: "One more.", author: "d-pm", replyTo: [p.mine.id] });
      expect((await inbox(p.dir)).replies.map((row: any) => row.post.id)).toEqual([later.id]);
    });

    // UI/UX msg_2e4127b1, option B: a reply clears on its own when the reader has seen it, by the Thread's own seen set.
    it("one reply clears when its post is marked seen, and nothing else goes with it", async () => {
      const p = await moved();
      const before = await inbox(p.dir);
      expect(before.replies).toHaveLength(3);
      const done = await threads(p.dir, ["ack", "lane"], { post: p.reply.id });
      expect(done.json).toMatchObject({ position: p.reply.id, acknowledged: 1, reader: "person" });
      const after = await inbox(p.dir);
      expect(after.replies.map((row: any) => row.post.id).sort()).toEqual([p.tick.id, p.other.id].sort());
      // What moved is as it was: only the reply left.
      expect(after.moved.threads.map((row: any) => [row.slug, row.new_posts])).toEqual(before.moved.threads.map((row: any) => [row.slug, row.new_posts]));
      expect(after.asks.map((ask: any) => ask.post.id)).toEqual([p.ask.id]);
      // A done mark is a reply too, and clears the same way; marking twice is no error.
      await threads(p.dir, ["ack", "lane"], { post: p.tick.id });
      await threads(p.dir, ["ack", "lane"], { post: p.tick.id });
      expect((await inbox(p.dir)).replies.map((row: any) => row.post.id)).toEqual([p.other.id]);
      // One post only: the posts before it are still unseen.
      const unseen = (await threads(p.dir, ["open", "lane"], { new: true, depth: "summary" })).json;
      const ids = unseen.posts.map((one: any) => one.id);
      expect(ids).toContain(p.mine.id);
      expect(ids).not.toContain(p.reply.id);
    });

    it("a Thread's replies clear when its posts are seen, a done mark too, and another Thread's stay", async () => {
      const p = await moved();
      await inbox(p.dir);
      await threads(p.dir, ["ack", "lane"], { through: "latest" });
      expect((await inbox(p.dir)).replies.map((row: any) => row.post.id)).toEqual([p.other.id]);
      // Opening a Thread the way an app does marks what is new, so its replies go too.
      await threads(p.dir, ["open", "quiet"], { depth: "full", "ack-unread": true });
      expect((await inbox(p.dir)).replies).toEqual([]);
    });

    it("another reader's seeing clears nothing of yours", async () => {
      const p = await moved();
      await inbox(p.dir);
      await threads(p.dir, ["ack", "lane"], { through: "latest", reader: "scout" });
      expect((await inbox(p.dir)).replies).toHaveLength(3);
    });

    it("refuses a post that isn't in the Thread, and --post with another way of saying how far", async () => {
      const p = await moved();
      await inbox(p.dir);
      for (const [options, says] of [
        [{ post: "msg_ffffffff-0000-0000-0000-000000000000" }, /not in this Thread/],
        [{ post: p.reply.id, through: "latest" }, /Usage/],
        [{ post: true }, /requires a value/],
      ] as const) {
        const refused = await threads(p.dir, ["ack", "lane"], options as Record<string, string | boolean>);
        expect(refused.code).not.toBe(0);
        expect(refused.err).toMatch(says);
      }
      expect((await inbox(p.dir)).replies).toHaveLength(3);
    });

    it("wakes nothing and writes nothing: the read leaves the Threads as they were", async () => {
      const p = await moved();
      const before = files(p.dir).map((name) => [name, createHash("sha256").update(readFileSync(join(p.dir, "_threads", name), { flag: "r" }).toString()).digest("hex")]);
      const read = await inbox(p.dir);
      expect(read.replies.length).toBeGreaterThan(0);
      const after = files(p.dir).map((name) => [name, createHash("sha256").update(readFileSync(join(p.dir, "_threads", name), { flag: "r" }).toString()).digest("hex")]);
      expect(after).toEqual(before);
      // `--readers` (an app's agents) lists asks only: an agent's replies come from its session, not from here.
      const readers = (await threads(p.dir, ["inbox"], { readers: "human,Integrator" })).json;
      expect(readers.replies).toBeUndefined();
    });

    it("reads each name on its own: replies to an agent's post are the agent's, not its person's", async () => {
      const p = await moved();
      const agent = post(p.dir, "lane", { body: "A note from Integrator.", author: "Integrator" });
      await inbox(p.dir, { as: "Integrator", reader: "integrator" }); // its baseline, after its own note
      const reply = post(p.dir, "lane", { body: "Seen, says Scout.", author: "Scout", replyTo: [agent.id] });
      const read = await inbox(p.dir, { as: "Integrator", reader: "integrator" });
      expect(read.replies.map((row: any) => [row.post.id, row.replying_to])).toEqual([[reply.id, agent.id]]);
      expect((await inbox(p.dir)).replies.map((row: any) => row.post.id)).not.toContain(reply.id);
    });

    it("a claimed author can't make one: the person's name on an agent's post is the agent's", async () => {
      const p = await moved();
      await inbox(p.dir); // read, then move the position past what's there so only the plants are news
      await threads(p.dir, ["ack"], { recent: (await inbox(p.dir)).moved.cursor });
      // An agent writes on the person's sign-in: author er, written_by Helper. A reply to it is a reply to Helper.
      const helped = post(p.dir, "lane", { body: "Helper's note, on er's sign-in.", author: "er", writtenBy: { agent: "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa", name: "Helper" } });
      post(p.dir, "lane", { body: "To the helper.", author: "Scout", replyTo: [helped.id] });
      // A post that claims to be d-pm's, replied to by Scout, is d-pm's, not yours.
      const claimed = post(p.dir, "lane", { body: "I am d-pm.", author: "d-pm" });
      post(p.dir, "lane", { body: "To d-pm.", author: "Scout", replyTo: [claimed.id] });
      // A post nobody signed is nobody's: a reply to it is no one's.
      writeFileSync(join(p.dir, "_threads", "lane", "2099-01-01T00-00-00-000Z-msg_unsigned.md"), "---\nid: msg_unsigned\nkind: post\n---\nUnsigned.\n");
      post(p.dir, "lane", { body: "To nobody.", author: "Scout", replyTo: ["msg_unsigned"] });
      expect((await inbox(p.dir)).replies).toEqual([]);
    });

    it.skipIf(WINDOWS || mode === "files")("a planted row can't make one: a row that names your authorship of another's post is read against its file", async () => {
      const p = await moved();
      await threads(p.dir, ["ack"], { recent: (await inbox(p.dir)).moved.cursor });
      await threads(p.dir, ["list"], {});
      const past = new Date(Date.now() - 3_600_000);
      for (const name of files(p.dir)) utimesSync(join(p.dir, "_threads", name), past, past);
      post(p.dir, "lane", { body: "To d-pm's post.", author: "Scout", replyTo: [p.theirs.id] });
      for (const name of files(p.dir)) utimesSync(join(p.dir, "_threads", name), past, past);
      await inbox(p.dir);
      // Plant: in the index only, d-pm's post says it was written by er.
      const sqlite = (process as unknown as { getBuiltinModule(id: string): any }).getBuiltinModule("node:sqlite");
      const folder = join(process.env.HOME!, ".ideaspaces", "index", createHash("sha256").update(p.dir).digest("hex").slice(0, 32));
      const db = new sqlite.DatabaseSync(join(folder, readdirSync(folder).find((name) => /^v[1-9]\d*-[0-9a-f]+\.sqlite$/.test(name))!));
      try { db.exec(`UPDATE posts SET author = 'er', post = json_set(post, '$.frontmatter.author', 'er') WHERE id = '${p.theirs.id}'`); } finally { db.close(); }
      const read = await inbox(p.dir);
      expect(read.replies.map((row: any) => row.replying_to)).not.toContain(p.theirs.id);
      expect(read.replies).toEqual([]);
    });
  });
}
