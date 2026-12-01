import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendPost, createThread, loadThread, readCursor } from "../local/threads.js";
import { threadsCommand } from "../commands/threads.js";
import { catalogFlagError } from "../agent-tools/flags.js";

// An app opens a Thread at its newest page and, in the same read, marks everything new since that reader
// last looked as seen (`--ack-unread`): one CLI run per open, where it took a page run and an ack run.
const temp: string[] = [];
const originalHome = process.env.HOME;
afterEach(() => { process.env.HOME = originalHome; for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function space() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "is-ack-unread-")));
  temp.push(root);
  process.env.HOME = join(root, "home");
  mkdirSync(join(root, "_agent"));
  writeFileSync(join(root, "_agent", "agreement.md"), "---\nname: Agreement — Space\nsummary: Space.\n---\n# Space\n");
  const thread = createThread("t", "A Thread", root);
  const ids = [appendPost(thread.path, { body: "Opening", author: "anna" }).post.id];
  for (let n = 1; n <= 5; n++) ids.push(appendPost(thread.path, { body: `Post ${n}`, author: "anna", replyTo: [ids.at(-1)!] }).post.id);
  return { root, path: thread.path, ids };
}

async function open(root: string, path: string, options: Record<string, string | boolean>) {
  const previous = process.cwd(); process.chdir(root);
  const stdout = process.stdout.write; const stderr = process.stderr.write;
  let out = ""; let err = "";
  process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((s: string) => { err += s; return true; }) as typeof process.stderr.write;
  try {
    const code = await threadsCommand.run(["open", path], options, { json: true, quiet: true, yes: false, help: false });
    return { code, json: code === 0 ? JSON.parse(out) : undefined, err };
  } catch (error) {
    return { code: 1, json: undefined, err: error instanceof Error ? error.message : String(error) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(previous); }
}

const PAGE = { depth: "full", limit: "2", order: "newer" };
const UNREAD_RANGE = { depth: "summary", new: true, limit: "1000000" };

describe("threads open --ack-unread", () => {
  it("gives the newest page and marks the whole unread range seen, naming every post it marked", async () => {
    const { root, path, ids } = space();
    // What the app's second run acked until now: the unread range at summary, read here without acking.
    const before = await open(root, path, UNREAD_RANGE);
    const opened = await open(root, path, { ...PAGE, "ack-unread": true });
    expect(opened.code).toBe(0);
    expect(opened.json.posts.map((p: { id: string }) => p.id)).toEqual([ids[5], ids[4]]);
    expect(opened.json.posts[0].body).toContain("Post 5");
    expect(opened.json).toMatchObject({ shown: 2, matching: 6, acknowledged: true });
    expect(opened.json.unseen).toEqual(before.json.posts.map((p: { id: string }) => p.id));
    expect(opened.json.unseen).toHaveLength(6);
    expect([...readCursor(loadThread(path))].sort()).toEqual([...ids].sort());
    // Nothing is new now; the page is the same.
    const again = await open(root, path, { ...PAGE, "ack-unread": true });
    expect(again.json.unseen).toEqual([]);
    expect(again.json.posts.map((p: { id: string }) => p.id)).toEqual([ids[5], ids[4]]);
    expect((await open(root, path, UNREAD_RANGE)).json.posts).toEqual([]);
  });

  it("counts a new mark on an old post as new, and marks the mark seen, as the summary ack does", async () => {
    const { root, path, ids } = space();
    expect((await open(root, path, { ...PAGE, "ack-unread": true })).json.unseen).toHaveLength(6);
    const mark = appendPost(path, { body: "Claimed", kind: "mark", mark: "claimed", author: "ui-ux", replyTo: [ids[1]] }).post.id;
    const before = await open(root, path, UNREAD_RANGE);
    const opened = await open(root, path, { ...PAGE, "ack-unread": true });
    expect(opened.json.unseen).toEqual([ids[1]]);
    expect(opened.json.unseen).toEqual(before.json.posts.map((p: { id: string }) => p.id));
    expect(readCursor(loadThread(path)).has(mark)).toBe(true);
  });

  it("moves only the named reader's position", async () => {
    const { root, path, ids } = space();
    const opened = await open(root, path, { ...PAGE, "ack-unread": true, reader: "scout" });
    expect(opened.json.unseen).toHaveLength(6);
    expect(readCursor(loadThread(path), "scout").size).toBe(6);
    expect(readCursor(loadThread(path)).size).toBe(0);
    expect((await open(root, path, { ...PAGE, "ack-unread": true })).json.unseen).toEqual(ids);
  });

  it("keeps --ack for a complete read, and refuses --ack-unread beside a flag that selects another range", async () => {
    const { root, path, ids } = space();
    const bounded = await open(root, path, { ...PAGE, ack: true });
    expect(bounded.code).toBe(1);
    expect(bounded.err).toMatch(/Cannot --ack an incomplete Thread read/);
    // Each with the page it can be read with on its own: --since pages oldest first, --post takes no page.
    for (const extra of [{ ...PAGE, ack: true }, { ...PAGE, new: true }, { depth: "full", limit: "2", since: ids[1] }, { depth: "full", post: ids[1] }]) {
      const refused = await open(root, path, { ...extra, "ack-unread": true });
      expect(refused.code, JSON.stringify(extra)).toBe(1);
      expect(refused.err, JSON.stringify(extra)).toMatch(/--ack-unread/);
    }
    expect(readCursor(loadThread(path)).size).toBe(0);
  });

  it("is a flag the catalog lets through to threads open", () => {
    expect(catalogFlagError("threads", ["open", "t"], { "ack-unread": true })).toBeUndefined();
  });
});
