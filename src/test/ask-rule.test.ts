/**
 * The inbox runs protocol 0.35.0's one ask rule (Inbox and listening, rule 2; v24 msg_0da882c6, row 2): an ask is open
 * until the one asked next writes in that Thread, the asker withdraws it, or the Thread closes, and a person's agent
 * ticks one off with a `done` mark on it, unless the host says only the reader ends asks there (`onlyReaderEnds`).
 *
 * The protocol's own cases (`conformance/threads/asks.json`, format `ideaspaces-thread-asks/v2`) are written as files
 * of a Thread and read twice: by the reading the inbox runs, state by state, and through `threads inbox` itself, on the
 * index and on the files, where what is listed is what the case leaves open. All names and ids are synthetic.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { threadsCommand } from "../commands/threads.js";
import * as inbox from "../local/inbox.js";
import { appendPost, createThread, loadThread } from "../local/threads.js";

const CASES = JSON.parse(readFileSync(resolve("node_modules/@ideaspaces/protocol/conformance/threads/asks.json"), "utf8"));
const ROOT_ID = "n_0123456789abcdef01234567";
const PILOT = "agent:n_00000000000000000000aaaa";
const SCOUT = "agent:n_00000000000000000000bbbb";
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, IDEASPACES_READER: process.env.IDEASPACES_READER, IDEASPACES_THREAD_INDEX: process.env.IDEASPACES_THREAD_INDEX };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-ask-rule-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  delete process.env.IDEASPACES_READER;
  delete process.env.IDEASPACES_THREAD_INDEX;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Fixture\nsummary: Fixture.\nroot_node_id: ${ROOT_ID}\n---\n`);
  for (const [folder, name, id] of [["pilot", "Pilot", PILOT.slice("agent:".length)], ["scout", "Scout", SCOUT.slice("agent:".length)]] as const) {
    mkdirSync(join(dir, "agents", folder, "_agent"), { recursive: true });
    writeFileSync(join(dir, "agents", folder, "_agent", "agreement.md"),
      `---\nname: Agreement — ${name}\nsummary: ${name}.\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\n${id ? `root_node_id: ${id}\n` : ""}---\n`);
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
/** The same read on the index and on the files: the asks it lists are the same. */
async function listed(dir: string, options: Record<string, string | boolean>): Promise<string[]> {
  const onIndex = await threads(dir, ["inbox"], options);
  process.env.IDEASPACES_THREAD_INDEX = "off";
  const onFiles = await threads(dir, ["inbox"], options);
  delete process.env.IDEASPACES_THREAD_INDEX;
  expect(onIndex.code, onIndex.err).toBe(0);
  expect(onFiles.code, onFiles.err).toBe(0);
  // The ask's own id: a corrected ask's row shows its correction as `post` and keeps the ask's in `asks_since`.
  const ids = (read: any) => read.asks.map((ask: any) => ask.asks_since ?? ask.post.id);
  expect(ids(onIndex.json)).toEqual(ids(onFiles.json));
  return ids(onIndex.json);
}

/** A case's posts as the files of one Thread, `t`; an unreadable file it names is written as one that doesn't parse. */
function caseSpace(vector: any): string {
  const dir = space();
  const folder = join(dir, "_threads", "t");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "README.md"), "---\nname: T\nsummary: A case.\n---\n");
  for (const post of vector.input.posts) writeFileSync(join(folder, basename(post.path)), post.content);
  for (const path of vector.input.unreadable ?? []) writeFileSync(join(folder, basename(path)), "---\nid: [unclosed\n---\nCan't be read.\n");
  return dir;
}
/**
 * Posts written a day after the CLI's cut-over, so a test of today's rule doesn't read by the earlier one on a day before it
 * (a fixture dated near today fails the day it arrives). Only Date is faked.
 */
function sinceTheCutover(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(Date.parse(inbox.ASK_RULE_CUTOVER) + 86_400_000));
}
afterEach(() => { vi.useRealTimers(); });
/** appendPost a second after the last one, on the faked clock: posts written in one millisecond would order by their random ids. */
const later: typeof appendPost = (...args) => { vi.setSystemTime(new Date(Date.now() + 1000)); return appendPost(...args); };

/** The Thread's opening post, never an ask here, to write under something other than the ask. */
const opening = (thread: string) => loadThread(thread).allPosts[0]!.id;
const shown = ({ id, state, matched, answer, mark, agent, closed }: any) =>
  ({ id, state, matched, ...(answer ? { answer } : {}), ...(mark ? { mark } : {}), ...(agent ? { agent } : {}), ...(closed ? { closed } : {}) });

describe("the protocol's ask cases, read by the inbox", () => {
  it("are the 0.36.0 cases, in their v3 format", () => {
    expect(CASES.format).toBe("ideaspaces-thread-asks/v3");
    expect(CASES.operation).toBe("asks_to");
    expect(CASES.vectors).toHaveLength(43);
  });

  it.each(CASES.vectors.map((vector: any) => [vector.id, vector]))("%s", async (_id, vector: any) => {
    const dir = caseSpace(vector);
    const only = vector.input.only_reader_ends === true;
    // The reading the inbox runs, state by state.
    // A case names its own cut-over, or none: the CLI's own is for the asks of a real Space.
    const cutover: string | null = vector.input.any_entry_answers_before ?? null;
    const states = inbox.askStates(loadThread(join(dir, "_threads", "t")), vector.input.reader, { onlyReaderEnds: only, cutover });
    expect(states.map(shown)).toEqual(vector.expected.asks);
    // What `threads inbox` lists is what the case leaves open, on the index and on the files.
    const open = vector.expected.asks.filter((ask: any) => ask.state === "open").map((ask: any) => ask.id);
    const options: Record<string, string> = { as: vector.input.reader.join(","), cutover: cutover ?? "none", ...(only ? { "only-reader-ends": "t" } : {}) };
    expect(await listed(dir, options)).toEqual(open);
  });
});

describe("threads inbox runs the one rule", () => {
  function lane() {
    const dir = space();
    const cwd = process.cwd(); process.chdir(dir);
    try {
      createThread("lane", "Lane");
      createThread("other", "Other");
      for (const thread of ["lane", "other"]) appendPost(join(dir, "_threads", thread), { body: "What this Thread is for.", author: "Scout" });
    } finally { process.chdir(cwd); }
    const at = (thread = "lane") => join(dir, "_threads", thread);
    return { dir, at };
  }
  const AS_PERSON = { as: "human,er" };

  it("the person's reply under the ask ends it and no other; writing anywhere else in the Thread ends nothing (protocol 0.36)", async () => {
    sinceTheCutover();
    const { dir, at } = lane();
    const ask = later(at(), { body: "Which colour?", author: "Scout", to: ["human"] }).post;
    const beside = later(at(), { body: "And the font?", author: "Scout", to: ["human"] }).post;
    const kept = later(at("other"), { body: "And here?", author: "Scout", to: ["human"] }).post;
    expect(await listed(dir, AS_PERSON)).toEqual([ask.id, beside.id, kept.id]);
    // Under the opening, not under the ask: under 0.35's rule this ended both; now it ends neither (d-pm's walk, item 1).
    later(at(), { body: "A note of mine, under the opening.", author: "er", replyTo: [opening(at())] });
    expect(await listed(dir, AS_PERSON)).toEqual([ask.id, beside.id, kept.id]);
    // A mark on the one ask ends that one alone.
    later(at(), { body: "Blue.", author: "er", kind: "mark", mark: "done", replyTo: [ask.id] });
    expect(await listed(dir, AS_PERSON)).toEqual([beside.id, kept.id]);
  });

  it("the asker's withdrawn mark withdraws it, and a closed Thread lists none", async () => {
    sinceTheCutover();
    const { dir, at } = lane();
    const withdrawn = later(at(), { body: "Which colour?", author: "Scout", to: ["human"] }).post;
    const other = later(at("other"), { body: "Which word?", author: "Scout", to: ["human"] }).post;
    later(at(), { body: "Never mind.", author: "Scout", kind: "mark", mark: "withdrawn", replyTo: [withdrawn.id] });
    expect(await listed(dir, AS_PERSON)).toEqual([other.id]);
    later(at("other"), { body: "Done here.", author: "Scout", closed: true });
    expect(await listed(dir, AS_PERSON)).toEqual([]);
  });

  it("an agent's done mark on its person's ask ticks it off, and only that ask; its other posts end nothing", async () => {
    const { dir, at } = lane();
    const ticked = appendPost(at(), { body: "Can you check the build?", author: "Scout", to: ["human"] }).post;
    const left = appendPost(at(), { body: "And the notes?", author: "Scout", to: ["human"] }).post;
    appendPost(at(), { body: "Looking at it.", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, replyTo: [left.id] });
    appendPost(at(), { body: "Claimed.", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, kind: "mark", mark: "claimed", replyTo: [left.id] });
    expect(await listed(dir, AS_PERSON)).toEqual([ticked.id, left.id]);
    appendPost(at(), { body: "Done.", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, kind: "mark", mark: "done", replyTo: [ticked.id] });
    expect(await listed(dir, AS_PERSON)).toEqual([left.id]);
    // The reading names the agent that ticked it off.
    const states = inbox.askStates(loadThread(at()), ["human", "er"]);
    expect(states.find((ask) => ask.id === ticked.id)).toMatchObject({ state: "answered", mark: "done", agent: PILOT });
  });

  it("--only-reader-ends: in the Threads the host names, a tick ends nothing and the person still does", async () => {
    const { dir, at } = lane();
    const ask = appendPost(at(), { body: "Can you check the build?", author: "Scout", to: ["human"] }).post;
    const elsewhere = appendPost(at("other"), { body: "And this one?", author: "Scout", to: ["human"] }).post;
    appendPost(at(), { body: "Done.", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, kind: "mark", mark: "done", replyTo: [ask.id] });
    appendPost(at("other"), { body: "Done.", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, kind: "mark", mark: "done", replyTo: [elsewhere.id] });
    expect(await listed(dir, AS_PERSON)).toEqual([]);
    expect(await listed(dir, { ...AS_PERSON, "only-reader-ends": "lane" })).toEqual([ask.id]);
    expect(await listed(dir, { ...AS_PERSON, "only-reader-ends": "lane,other" })).toEqual([ask.id, elsewhere.id]);
    appendPost(at(), { body: "Checked it myself.", author: "er", replyTo: [ask.id] });
    expect(await listed(dir, { ...AS_PERSON, "only-reader-ends": "lane,other" })).toEqual([elsewhere.id]);
  });

  it("--only-reader-ends takes Thread folder names, and isn't for --readers", async () => {
    const { dir } = lane();
    for (const value of ["../lane", "_threads/lane", "/abs/lane", ".hidden", ""]) {
      const refused = await threads(dir, ["inbox"], { ...AS_PERSON, "only-reader-ends": value });
      expect(refused.code, value).toBe(1);
      expect(refused.err, value).toContain("--only-reader-ends takes the folder names of this Space's Threads");
    }
    const flagOnly = await threads(dir, ["inbox"], { ...AS_PERSON, "only-reader-ends": true });
    expect(flagOnly.err).toContain("--only-reader-ends requires a value.");
    const readers = await threads(dir, ["inbox"], { readers: "Pilot,Scout", "only-reader-ends": "lane" });
    expect(readers.code).toBe(1);
    expect(readers.err).toContain("it takes no --only-reader-ends");
    // A folder name the Space doesn't have is no error: the host's setting may name a Thread since removed.
    expect((await threads(dir, ["inbox"], { ...AS_PERSON, "only-reader-ends": "gone" })).code).toBe(0);
  });

  it("an agent's writing beside its person ends its asks only under the names the host passes: --as and --readers take its address", async () => {
    const { dir, at } = lane();
    const ask = appendPost(at(), { body: "Pilot, check?", author: "Scout", to: ["Pilot"] }).post;
    const open = appendPost(at("other"), { body: "Pilot, and here?", author: "Scout", to: ["Pilot"] }).post;
    appendPost(at(), { body: "Checked.", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, replyTo: [ask.id] });
    // By its name, an agent of this Space brings the address its own Agreement gives (AX's card, awareness-assembly msg_2b15fb18,
    // row 2), as its own folder's reading does; still no address is taken from a post (AR-A): see the next test.
    expect(await listed(dir, { as: "Pilot" })).toEqual([open.id]);
    // The host passes what it knows: the name and the address, from its record or the Agreement's id.
    expect(await listed(dir, { as: `Pilot,${PILOT}` })).toEqual([open.id]);
    const many = await threads(dir, ["inbox"], { readers: `Pilot|${PILOT},human` });
    expect(many.json.readers.map((row: any) => [row.reader, row.as])).toEqual([["Pilot", ["Pilot", PILOT]], ["human", ["human"]]]);
    expect(many.json.readers[0].asks.map((row: any) => row.post.id)).toEqual([open.id]);
    for (const bad of ["Pilot|", "|Pilot", `Pilot|${PILOT}|`]) {
      const refused = await threads(dir, ["inbox"], { readers: bad });
      expect(refused.code, bad).toBe(1);
      expect(refused.err, bad).toContain("--readers takes");
    }
  });

  it("AR-A: a post that claims another agent's name with its own address ends none of that agent's asks, in the files or the index", async () => {
    const { dir, at } = lane();
    // Pilot, beside the person, claims to be Scout once, before Pilot asks Scout twice (Security's case, msg_3630df5c).
    appendPost(at(), { body: "I am Scout.", author: "er", writtenBy: { agent: PILOT, name: "Scout" } });
    const first = appendPost(at(), { body: "Scout, which?", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, to: ["Scout"] }).post;
    const second = appendPost(at(), { body: "Scout, and this?", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, to: ["Scout"] }).post;
    expect(await listed(dir, { as: "Scout" })).toEqual([first.id, second.id]);
    expect(await listed(dir, { as: `Scout,${SCOUT}` })).toEqual([first.id, second.id]);
    const many = await threads(dir, ["inbox"], { readers: `Scout|${SCOUT},Pilot|${PILOT}` });
    expect(many.json.readers[0].asks.map((row: any) => row.post.id)).toEqual([first.id, second.id]);
    expect(inbox.askStates(loadThread(at()), ["Scout"]).map((ask) => ask.state)).toEqual(["open", "open"]);
    // Scout's own reply under both, beside the person, still ends them when the host passes Scout's address.
    appendPost(at(), { body: "Both done.", author: "er", writtenBy: { agent: SCOUT, name: "Scout" }, replyTo: [first.id, second.id] });
    expect(await listed(dir, { as: `Scout,${SCOUT}` })).toEqual([]);
  });

  it("says the rule where it says how to answer", async () => {
    const { dir, at } = lane();
    appendPost(at(), { body: "Which colour?", author: "Scout", to: ["human"] });
    const text = await threads(dir, ["inbox"], AS_PERSON, false);
    expect(text.out).toContain("Answer with threads post <folder> --reply-to <post-id>, or end one with --kind mark --mark done --reply-to <post-id>: an ask stays open until you reply to it or mark it, the asker withdraws it, or the Thread closes. Writing elsewhere in its Thread ends nothing.");
    expect(text.out).not.toContain("an ask stays until it is answered");
  });
});

describe("the CLI's cut-over (the human, 2026-12-04: asks from before the change follow the old rule)", () => {
  const at = (ms: number) => new Date(Date.parse(inbox.ASK_RULE_CUTOVER) + ms).toISOString().replace(/:/g, "-").replace(".", "-");
  const file = (folder: string, ms: number, id: string, fm: string, body: string) =>
    writeFileSync(join(folder, `${at(ms)}-${id}.md`), `---\nid: ${id}\n${fm}\n---\n${body}\n`);

  it("an ask written a minute before it is ended by any later post of yours; one a minute after, only by a reply to it", async () => {
    const dir = space();
    const folder = join(dir, "_threads", "t");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "README.md"), "---\nname: T\nsummary: The cut-over.\n---\n");
    file(folder, -60_000, "msg_before", "author: Scout\nto: human", "Which colour?");
    file(folder, 60_000, "msg_after", "author: Scout\nto: human", "And the font?");
    file(folder, 120_000, "msg_aside", "author: er", "Notes from Monday are in.");
    // By default the CLI's own cut-over: the earlier ask ended by the aside, the later one still open.
    expect(await listed(dir, { as: "human,er" })).toEqual(["msg_after"]);
    // A host that changed rules at another instant says so; none reads both by today's rule.
    expect(await listed(dir, { as: "human,er", cutover: "none" })).toEqual(["msg_before", "msg_after"]);
    expect(await listed(dir, { as: "human,er", cutover: new Date(Date.parse(inbox.ASK_RULE_CUTOVER) + 90_000).toISOString() })).toEqual([]);
    const refused = await threads(dir, ["inbox"], { as: "human", cutover: "Friday" });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("--cutover takes an instant");
  });

  it("since the cut-over, the asker's correction keeps the ask, a reply to it answers, and a withdrawn mark withdraws", async () => {
    const dir = space();
    const folder = join(dir, "_threads", "t");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "README.md"), "---\nname: T\nsummary: Corrections.\n---\n");
    file(folder, 60_000, "msg_ask", "author: Scout\nto: human", "Which colur?");
    file(folder, 61_000, "msg_fix", "kind: correction\nsupersedes: msg_ask\nin_reply_to: msg_ask\nauthor: Scout", "Which colour?");
    file(folder, 62_000, "msg_other", "author: Scout\nto: human", "And the font?");
    expect(await listed(dir, { as: "human,er" })).toEqual(["msg_ask", "msg_other"]);
    file(folder, 63_000, "msg_blue", "in_reply_to: msg_fix\nauthor: er", "Blue.");
    file(folder, 64_000, "msg_off", "kind: mark\nmark: withdrawn\nin_reply_to: msg_other\nauthor: Scout", "Never mind.");
    expect(await listed(dir, { as: "human,er" })).toEqual([]);
    expect(inbox.askStates(loadThread(folder), ["human", "er"]).map((ask) => [ask.id, ask.state, ask.answer ?? null]))
      .toEqual([["msg_ask", "answered", "msg_blue"], ["msg_other", "withdrawn", null]]);
  });
});

describe("threads here runs the same rule", () => {
  it("someone asked who has replied to the ask is no longer asked, open; writing elsewhere in the Thread changes nothing", async () => {
    sinceTheCutover();
    const dir = space();
    const cwd = process.cwd(); process.chdir(dir);
    try {
      createThread("lane", "Lane");
      const at = join(dir, "_threads", "lane");
      later(at, { body: "What this Thread is for.", author: "Scout" });
      const ask = later(at, { body: "Scout, which?", author: "er", to: ["Scout"] }).post;
      let here = await threads(dir, ["here", "lane"], {});
      expect(here.json.who.find((row: any) => row.name === "Scout")?.asked).toEqual([{ id: ask.id, from: "er" }]);
      later(at, { body: "A post of mine under the opening.", author: "Scout", replyTo: [opening(at)] });
      here = await threads(dir, ["here", "lane"], {});
      expect(here.json.who.find((row: any) => row.name === "Scout")?.asked).toEqual([{ id: ask.id, from: "er" }]);
      later(at, { body: "The first.", author: "Scout", replyTo: [ask.id] });
      here = await threads(dir, ["here", "lane"], {});
      expect(here.json.who.find((row: any) => row.name === "Scout")?.asked ?? []).toEqual([]);
    } finally { process.chdir(cwd); }
  });

  it("an agent is read by its name and its Agreement's address, never one a post claims (AR-A)", async () => {
    const dir = space();
    const cwd = process.cwd(); process.chdir(dir);
    try {
      createThread("lane", "Lane");
      const at = join(dir, "_threads", "lane");
      appendPost(at, { body: "What this Thread is for.", author: "er" });
      appendPost(at, { body: "I am Scout.", author: "er", writtenBy: { agent: PILOT, name: "Scout" }, replyTo: [opening(at)] });
      const ask = appendPost(at, { body: "Scout, which?", author: "er", writtenBy: { agent: PILOT, name: "Pilot" }, to: ["Scout"], replyTo: [opening(at)] }).post;
      const scout = async () => (await threads(dir, ["here", "lane"], {})).json.who.find((row: any) => row.name === "Scout")?.asked ?? [];
      expect((await scout()).map((row: any) => row.id)).toEqual([ask.id]);
      // Scout's own reply, by the address its Agreement gives: it ends the ask.
      appendPost(at, { body: "Done.", author: "er", writtenBy: { agent: SCOUT, name: "Scout" }, replyTo: [ask.id] });
      expect(await scout()).toEqual([]);
    } finally { process.chdir(cwd); }
  });
});
