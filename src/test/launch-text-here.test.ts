import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
    expect(result.text).toContain("[Note — the post this launch started from, loaded whole;");
    expect(result.text).toContain(`Pin: ${head} · _threads/awareness/`);
    // The Map isn't read: the other Thread's snapshot is one of its members, named by the rest's one line.
    expect(result.text).not.toContain("OTHER-SNAPSHOT");
    expect(result.text).toContain("The rest: the Map: 1 member, on ");
    // A commit that doesn't touch the post leaves its pin where it was written, and the launch the same bytes up to the
    // lines that change with each commit, which follow the card (the human, 2026-12-22 09:47).
    writeFileSync(join(s.dir, "elsewhere.md"), "Unrelated.\n");
    git(s.dir, "add", "-A"); git(s.dir, "commit", "-q", "-m", "unrelated");
    const later = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    expect(later.note).toMatchObject({ pin: head });
    const fixed = (text: string) => text.slice(0, text.indexOf("\nAs of "));
    expect(fixed(later.text)).toBe(fixed(result.text));
    expect(later.text).toContain(`Pin: ${git(s.dir, "rev-parse", "HEAD")} (the Thread repo's HEAD when launched`);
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

describe("the four parts in a launch (AX, v26 msg_d3dd2542)", () => {
  it("carries what this place is about and who's here in the head, and the asks to you in the tail", async () => {
    const s = space();
    mkdirSync(join(s.thread, "_agent", "skills"), { recursive: true });
    writeFileSync(join(s.thread, "_agent", "skills", "how-we-talk.md"), "---\nname: how-we-talk\ndescription: Rules.\n---\nSKILL-BODY: reply under the ask.\n");
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, facts: { you: "AX" } });
    const at = (text: string) => result.text.indexOf(text);
    expect(result.text).toContain(`Thread: ${s.thread}. Every msg_ id below`);
    // The count changes with each post: it is said after the card, with the minute and the pin.
    expect(result.text).toMatch(/\nAs of [^\n]*, when this launch was made: the Thread is open, with 2 posts\./);
    // Head: the Agreement whole, then the Thread's skills whole, then who's here, with no asks or times.
    expect(at(`Agreement, as it is now (${join(s.thread, "_agent", "agreement.md")}):`)).toBeGreaterThan(at("[Part 1 of 4: What this place is about]"));
    expect(at("SKILL-BODY: reply under the ask.")).toBeGreaterThan(at("Agreement, as it is now"));
    expect(at(`Skill, whole (${join(s.thread, "_agent", "skills", "how-we-talk.md")}):`)).toBeGreaterThan(0);
    expect(at("[Part 2 of 4: Who's here]")).toBeGreaterThan(at("SKILL-BODY"));
    expect(result.text).toContain("- AX: you\n");
    expect(result.text).toContain("- d-pm\n");
    // Tail: For you first, then the card, then the posts since the snapshot, then who's working.
    const happens = at("[Part 3 of 4: What happens, and what needs me]");
    expect(at(`- asks you, open: ${s.ask} from d-pm`)).toBeGreaterThan(happens);
    expect(at("[Note — the post this launch started from")).toBeGreaterThan(at("- asks you, open:"));
    // Where things stand, one line, before what happened since: the snapshot, here the opening post that carries the Map.
    expect(result.text).toContain(`\nThe snapshot: `);
    expect(result.text).toMatch(new RegExp(`^The snapshot: \\S+ ${s.opening} \\(claimed by d-pm, post\\) — "Opening\\."$`, "m"));
    expect(at("The snapshot: ")).toBeGreaterThan(at("[End Note]"));
    expect(at("Working now: the app knows, and this launch wasn't given its facts.")).toBeGreaterThan(at("The snapshot: "));
    expect(at("[Part 4 of 4: Subthreads]")).toBeGreaterThan(at("Working now"));
    expect(result.text).toContain("[Part 4 of 4: Subthreads]\nNone.");
  });

  it("loads the Notes the Agreement links for its terms whole, right after it, and counts them in the head", async () => {
    const s = space();
    writeFileSync(join(s.dir, "_agent", "how-a-thread-agreement-changes.md"), "---\nname: How a Thread Agreement changes\n---\nTERMS-BODY: Silence is not a yes.\n");
    mkdirSync(join(s.dir, "_agent", "skills"), { recursive: true });
    writeFileSync(join(s.dir, "_agent", "skills", "a-skill.md"), "---\nname: a-skill\n---\nHOME-SKILL-BODY\n");
    const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "lt-outside-"))); temp.push(outside);
    mkdirSync(join(outside, "_agent")); writeFileSync(join(outside, "_agent", "terms.md"), "OUTSIDE-BODY\n");
    const agreement = [
      "---\nname: Agreement — Awareness\nsummary: Terms.\n---\n# Awareness",
      "## 2. Words\nAs [How a Thread Agreement changes](../../../_agent/how-a-thread-agreement-changes.md) says, §2.",
      "## 7. Changes\nAs [the same](../../../_agent/how-a-thread-agreement-changes.md#7) says, §7.",
      "A skill is not terms: [a skill](../../../_agent/skills/a-skill.md); nor is another Agreement: [Home](../../../_agent/agreement.md).",
      `Not here: [elsewhere](${join(outside, "_agent", "terms.md")}); [missing](../../../_agent/gone.md).`,
    ].join("\n\n") + "\n";
    writeFileSync(join(s.thread, "_agent", "agreement.md"), agreement);
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    const at = (text: string) => result.text.indexOf(text);
    const linked = join(s.dir, "_agent", "how-a-thread-agreement-changes.md");
    // Once, whole, right after the Agreement and before who's here.
    expect(result.text.split("TERMS-BODY: Silence is not a yes.").length - 1).toBe(1);
    expect(at(`Linked from the Agreement for its terms, whole (${linked}):`)).toBeGreaterThan(at("Agreement, as it is now ("));
    expect(at("TERMS-BODY")).toBeLessThan(at("[Part 2 of 4: Who's here]"));
    // A skill and another Agreement are not its terms; a link that leaves the Space, or finds nothing, is named, not loaded.
    expect(result.text).not.toContain("HOME-SKILL-BODY");
    expect(result.text).not.toContain("OUTSIDE-BODY");
    expect(result.text).toContain("Linked from the Agreement and not loaded (outside this repo):");
    expect(result.text).toContain('Linked from the Agreement and not loaded (not found): "../../../_agent/gone.md".');
    // The head counts it.
    expect(result.head.parts.map((part) => part.kind)).toEqual(["agreement", "linked"]);
    expect(result.head.parts[1]).toEqual({ kind: "linked", path: linked, bytes: Buffer.byteLength(readFileSync(linked)) });
    expect(result.head.bytes).toBe(Buffer.byteLength(result.text.slice(at("\n[Part 1 of 4"), at("\n\n[Part 3 of 4"))));
  });

  it("says who you are isn't known when nobody names you, and nothing asks you when nothing does", async () => {
    const s = space();
    const unknown = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    expect(unknown.text).toContain("For you: who you are isn't known to this launch");
    const quiet = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, facts: { you: "d-pm" } });
    expect(quiet.text).toContain("For you (d-pm): nothing here asks you or replies to you now.");
  });

  it("carries the app's facts: who's working now and lately, each with its title, and the conversations' count in the rest", async () => {
    const s = space();
    const now = new Date().toISOString();
    const facts = { you: "AX", conversations: [
      { id: "315481", agent: "d-pm", title: "Desktop coordination", how: "started" as const, wrote: [s.ask], at: now, working: true },
      { id: "315482", agent: "Scout", at: now },
    ] };
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, facts });
    expect(result.text).toContain(`Working now (1), and lately: the app's conversations here, newest first. A row's agent is whom to ask about its work:\n- 315481 d-pm, with the person, "Desktop coordination": started here; wrote 1, last ${s.ask}; working now\n- 315482 Scout, with the person: `);
    expect(result.text).toMatch(/^The rest: .*; conversations here \(2\): the Thread's page in the app lists them\.$/m);
    expect(result.text).toContain("- Scout\n");
  });

  it("gives way in nothing for size: the head and the card whole, the newest three posts whole, one counted line for the rest, the lists on their own counts", async () => {
    // Past the 10,240 an Agreement aims for and under the protocol's 12,288 limit: still whole.
    const s = space({ agreement: `---\nname: Big\nsummary: Terms\n---\n${"A clause of the terms. ".repeat(500)}\n` });
    for (let i = 0; i < 60; i++) appendPost(s.thread, { body: `Update ${i} BODY-${i}-END`, name: `Update number ${i}`, summary: "An authored line for the update. ".repeat(4), author: "Scout" });
    const facts = { conversations: Array.from({ length: 12 }, (_, i) => ({ id: String(9000 + i), agent: `Agent${i}`, title: `Work item number ${i} with a longer title`, at: new Date().toISOString(), working: true })) };
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, facts });
    expect(result.agreement).toBe("whole");
    expect(result.text).toContain("A clause of the terms. ".repeat(500).trim());
    expect(result.text).toContain("DPM-POST: The human, 11:18, on step 6.");
    // The newest three come whole, nothing is cut, and no post is a line of its own.
    for (const i of [57, 58, 59]) expect(result.text).toContain(`BODY-${i}-END`);
    expect(result.text).not.toContain("BODY-56-END");
    expect(result.cut).toEqual([]);
    expect(result.text).toMatch(/History: this Thread has \d+ posts; \d+ are above, whole, and \d+ are not loaded\./);
    expect(result.text).not.toMatch(/^ {2}\S+ msg_/m);
    // The lists keep their own counts (Here's, not a size's): five conversations are named, the rest counted.
    expect(result.text).toContain("- and 7 more: the Thread's page in the app lists them.");
  });
});

describe("the Thread's Agreement and the protocol's limit (0.40.0)", () => {
  const sized = (bytes: number) => {
    const head = "---\nname: Agreement — Sized\nsummary: SIZED-SUMMARY what the Thread is for\n---\n# Terms\n\n## Agreed\n\nSIZED-BODY ";
    const text = head + "x".repeat(bytes - Buffer.byteLength(head) - 1) + "\n";
    expect(Buffer.byteLength(text)).toBe(bytes);
    return text;
  };

  it("loads an Agreement of exactly 12,288 bytes whole", async () => {
    const s = space({ agreement: sized(12_288) });
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    expect(result.agreement).toBe("whole");
    expect(result.text).toContain("SIZED-BODY");
  });

  it("loads one byte more at its summary and headings, says where the rest is, and carries no body", async () => {
    const s = space({ agreement: sized(12_289) });
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir });
    const file = join(s.thread, "_agent", "agreement.md");
    expect(result.agreement).toBe("children");
    expect(result.text).not.toContain("SIZED-BODY");
    expect(result.text).toContain("past the 12,288 an Agreement loads whole: its summary and headings only. Read it in full before you write here: " + file);
    expect(result.text).toContain('Summary: "SIZED-SUMMARY what the Thread is for"\n# Terms (line 5)\n## Agreed (line 7)');
    expect(result.text).toContain("the Agreement at its summary and headings (12,289 bytes, past 12,288)");
    expect(result.head.parts.some((part) => part.kind === "agreement")).toBe(false);
  });

  it("does not add the Thread's Agreement twice when the point of view is that Thread's own folder", async () => {
    const s = space({ agreement: "---\nname: Agreement — Awareness\nsummary: Once.\n---\n# Terms\nONCE-SENTINEL\n" });
    const result = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, pov: s.thread });
    expect(result.text.split("ONCE-SENTINEL").length - 1).toBe(1);
    expect(result.text).toContain("Agreement: this Thread's own is the point of view above, whole, and is not repeated here");
    // Another point of view leaves the Thread's Agreement in its frame.
    const other = await assembleLaunchText({ thread: s.thread, post: s.ask, cwd: s.dir, pov: join(s.dir, "agents", "ax") });
    expect(other.text.split("ONCE-SENTINEL").length - 1).toBe(1);
    expect(other.text).not.toContain("is not repeated here");
  });
});
