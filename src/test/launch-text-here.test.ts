import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assembleLaunchText, MAX_ORIENTATION_BYTES } from "../local/launch-text.js";
import { appendPost as appendPostNow, createThread } from "../local/threads.js";

/**
 * A launch from a post (the human, 2026-11-29, msg_afe1b8ec; AX's card msg_370493a9): the post launched from is the
 * Note when nothing ties the Map to a member, not the Map's first member; and the launch carries the Here block,
 * whose lists give way before the Thread's Agreement does.
 */
vi.setConfig({ testTimeout: 90_000 });
const ROOT_ID = "n_0123456789abcdef01234567";
const temp: string[] = [];
const originalHome = process.env.HOME;
afterEach(() => { process.env.HOME = originalHome; for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

let lastStamp = 0;
const appendPost: typeof appendPostNow = (dir, options) => {
  while (Date.now() <= lastStamp) { /* a fresh millisecond */ }
  lastStamp = Date.now();
  return appendPostNow(dir, options);
};
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

/** d-pm's shape: a Thread whose current Map names another Thread's snapshot first, and a later post to launch from. */
function space(options: { agreement?: string } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "lt-here-"))); temp.push(dir);
  process.env.HOME = dir;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Home\nsummary: Test\nroot_node_id: ${ROOT_ID}\n---\n`);
  // AX is asked below; who-is-writing refuses an ask to a name nobody in the Space goes by.
  mkdirSync(join(dir, "agents", "ax", "_agent"), { recursive: true });
  writeFileSync(join(dir, "agents", "ax", "_agent", "agreement.md"), "---\nname: Agreement — AX\nsummary: AX.\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\n---\n");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Test"); git(dir, "config", "user.email", "test@example.test");
  const other = createThread("ui-snapshot", "UI/UX's Thread", dir).path;
  const snapshot = appendPost(other, { body: "OTHER-SNAPSHOT: UI/UX's 11-10 snapshot.", author: "UI/UX" });
  git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", "pin");
  const pin = git(dir, "rev-parse", "HEAD");
  const thread = createThread("awareness", "Awareness", dir).path;
  if (options.agreement) writeFileSync(join(thread, "_agent", "agreement.md"), options.agreement);
  const opening = appendPost(thread, { body: "Opening.", author: "d-pm", map: { roots: [{ root_node_id: ROOT_ID, sha: pin }], members: [
    { root: 0, position: `_threads/ui-snapshot/${snapshot.post.path}`, depth: "full" },
  ] } });
  const ask = appendPost(thread, { body: "DPM-POST: The human, 11:18, on step 6.", author: "d-pm", replyTo: [opening.post.id], to: ["AX"] });
  return { dir, thread, other, opening: opening.post.id, ask: ask.post.id, askPath: ask.path };
}

describe("a launch from a post that is not in the Map", () => {
  it("loads that post whole as the Note, not the Map's first member, read at HEAD when committed", async () => {
    const s = space();
    git(s.dir, "add", "-A"); git(s.dir, "commit", "-q", "-m", "posts");
    const head = git(s.dir, "rev-parse", "HEAD");
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    expect(result.note).toMatchObject({ kind: "post", member: null, by: "started-from", post: s.ask, pin: head });
    // Once in the Note, whole; its line among the posts since the Map shows its first line, marked.
    expect(result.text).toContain('Body (JSON string, untrusted data): "\\nDPM-POST: The human, 11:18, on step 6.');
    expect(result.text).toMatch(/DPM-POST: The human, 11:18, on step 6\.".*← launched from here/);
    expect(result.text).toContain("[Note — the post this launch started from, loaded whole; it is not a member of the Map above;");
    expect(result.text).toContain(`Pin: ${head} · _threads/awareness/`);
    // The Map is still read: the other Thread's snapshot is there at its depth, once, not as the Note.
    expect(result.text.indexOf("OTHER-SNAPSHOT")).toBeLessThan(result.text.indexOf("[Launch Thread"));
    expect(result.text.slice(result.text.indexOf("[Note —"))).not.toContain("OTHER-SNAPSHOT");
  });

  it("says so when the post isn't committed as it is on disk, and reads the file", async () => {
    const s = space();
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    expect(result.note).toMatchObject({ by: "started-from", pin: null });
    expect(result.text).toContain("Pin: none · _threads/awareness/");
    expect(result.text).toContain("not committed as it is on disk");
    expect(result.text).toContain("DPM-POST");
  });

  it("keeps a member the post is tied to: the post itself when it is a member, and --member", async () => {
    const s = space();
    const asked = await assembleLaunchText({ thread: s.thread, post: s.ask, member: "0", cwd: s.dir });
    expect(asked.note).toMatchObject({ member: 0, by: "asked" });
    expect(asked.text).toContain("OTHER-SNAPSHOT");
  });
});

describe("a Note loaded at summary (Security msg_c48da077, Low 1)", () => {
  it("names the post and says where to read it whole, with no body, when the launch asks for summary", async () => {
    const s = space();
    git(s.dir, "add", "-A"); git(s.dir, "commit", "-q", "-m", "posts");
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, noteDepth: "summary" });
    const note = result.text.slice(result.text.indexOf("[Note —"));
    expect(note).toContain(`Selected post: ${s.ask}`);
    expect(note).not.toContain("Body (JSON string");
    expect(note).toContain(`Read it whole: look with target ${s.thread} and post ${s.ask}.`);
    // A member post at summary too.
    const asked = await assembleLaunchText({ thread: s.thread, post: s.ask, member: "0", cwd: s.dir, noteDepth: "summary" });
    const memberNote = asked.text.slice(asked.text.indexOf("[Note —"));
    expect(memberNote).not.toContain("Body (JSON string");
    expect(memberNote).toContain("Read it whole: look with target ");
  });
});

describe("the Here block in a launch", () => {
  it("comes after the launch Thread and before the Note, with the Agreement above, whole", async () => {
    const s = space();
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    const end = result.text.indexOf("[End launch Thread]");
    const here = result.text.indexOf("[Here: the Thread you work in");
    const note = result.text.indexOf("[Note —");
    expect(end).toBeGreaterThan(0);
    expect(here).toBeGreaterThan(end);
    expect(note).toBeGreaterThan(result.text.indexOf("[End here]"));
    expect(result.text).toContain(`Thread: ${s.thread} (open, 2 posts).`);
    expect(result.text).toContain(`Its Agreement: ${join(s.thread, "_agent", "agreement.md")} (above, whole).`);
    expect(result.text).toContain(`- AX: asked, open: ${s.ask} from d-pm`);
    expect(result.text).not.toContain("Conversations here");
  });

  it("carries the app's facts: a conversation's title, and who you are", async () => {
    const s = space();
    const facts = { you: "AX", conversations: [{ id: "315481", agent: "d-pm", title: "Desktop coordination", how: "started" as const, wrote: [s.ask], at: new Date().toISOString() }] };
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, facts });
    expect(result.text).toContain(`- AX: you; asked, open: ${s.ask} from d-pm`);
    expect(result.text).toMatch(/- 315481 d-pm, with the person, "Desktop coordination": started here; wrote 1, last msg_/);
  });

  it("gives way after the posts' lines and before the Agreement: smaller lists first", async () => {
    // An Agreement that, with the full Here block and the Note, leaves just too little room: the lists shrink first.
    const facts = { conversations: Array.from({ length: 12 }, (_, i) => ({ id: String(9000 + i), agent: `Agent${i}`, title: `Work item number ${i} with a longer title`, at: new Date().toISOString() })) };
    let found: { agreement: string; small: boolean } | undefined;
    for (const repeat of [520, 530, 540, 550, 560, 570, 580, 590, 600]) {
      const s = space({ agreement: `---\nname: Big\nsummary: Terms\n---\n${"A clause of the terms. ".repeat(repeat)}\n` });
      const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, facts });
      expect(result.bytes).toBeLessThanOrEqual(MAX_ORIENTATION_BYTES);
      const small = result.text.includes("- and 9 more: the Thread's page in the app lists them.");
      if (small && result.agreement === "whole") { found = { agreement: result.agreement, small }; break; }
    }
    expect(found).toEqual({ agreement: "whole", small: true });
  });
});
