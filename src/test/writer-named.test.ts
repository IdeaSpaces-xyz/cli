import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lookCommand } from "../commands/look.js";
import { mapCommand } from "../commands/map.js";
import { threadsCommand } from "../commands/threads.js";
import { claimedWriter, writerLine, writtenByRow } from "../local/claims.js";
import { assembleSpaceLaunchText } from "../local/space-launch.js";

/**
 * Wherever a post's writer is shown, an agent's post says the agent and the person it wrote for, never the person alone: a reader
 * could take the agent's words for that person's own decision. All names here are synthetic.
 */
const T = "x_0123456789abcdef0123456789abcdef", SERVICE = "https://api.ideaspaces.test";
const AGENT = "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa";
const by = (name: unknown, agent: unknown = AGENT) => ({ written_by: { agent, name } });
let dir: string, cwd: string, out: string;

beforeEach(() => {
  cwd = process.cwd();
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "writer-named-")));
  vi.stubEnv("HOME", dir);
  vi.stubEnv("GIT_CONFIG_GLOBAL", join(dir, "none"));
  for (const key of ["IDEASPACES_AUTH", "IS_API_KEY", "IS_API_URL", "IDEASPACES_READER", "IDEASPACES_AGENT"]) vi.stubEnv(key, "");
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q", "-b", "main"); git("config", "user.name", "Ann Lee"); git("config", "user.email", "ann@example.test");
  process.chdir(dir);
  out = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((text: string) => { out += text; return true; }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);
});
afterEach(() => { process.chdir(cwd); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); rmSync(dir, { recursive: true, force: true }); });
const flags = (json: boolean) => ({ json, quiet: true, yes: false, help: false });

describe("a Thread on IdeaSpaces", () => {
  const CASES: [Record<string, unknown>, string][] = [
    [{}, "@ada"],
    [{ written_by: null }, "@ada"], // an empty field names nobody, as on this computer
    [by("Protocol guardian"), "Protocol guardian, for @ada"],
    [by("UI/UX"), "UI/UX, for @ada"],
    // Poses as the person reading, the app or a role.
    ...["Ann Lee", "ann  lee", "human", "The Human", "your person", "IdeaSpaces", "you", "Ａｎｎ Ｌｅｅ"].map((name): [Record<string, unknown>, string] => [by(name), "unknown writer, for @ada"]),
    // Can't be read.
    ...["Scout", {}, by("Scout", "n_1").written_by, by(7).written_by, by("Sc\nout").written_by].map((written_by): [Record<string, unknown>, string] => [{ written_by }, "unknown writer, for @ada"]),
    // Could pass for another part of the line.
    [by("Scout, for @ann"), "unknown writer, for @ada"],
    [by("Scout · today"), "unknown writer, for @ada"],
    [by("Scout ꞏ today"), "unknown writer, for @ada"], // U+A78F, a letter
    [by("\u0301"), "unknown writer, for @ada"], // an accent alone: nothing to see
    ...["\u3164", "\uFFA0", "\u115F"].map((name): [Record<string, unknown>, string] => [by(name), "unknown writer, for @ada"]), // letters that print as nothing
    [by("@ann"), "unknown writer, for @ada"], // a person's handle
    // An agent's own account made it.
    [{ helper: "Helper" }, "@ada (via Helper)"],
    [{ helper: "@helper" }, "@ada (via @helper)"],
    [{ helper: "x) · 2026-01-01 · desktop" }, "@ada (via another account)"],
    [{ helper: "Helper", ...by("Scout") }, "Scout, for @ada (via Helper)"],
  ];
  beforeEach(() => {
    vi.stubEnv("IS_API_KEY", "key-not-a-secret"); vi.stubEnv("IS_API_URL", SERVICE);
    const posts = CASES.map(([{ helper, ...fields }], index) => ({ thread_id: T, seq: index + 1, post_id: `msg_${index + 1}`, note: `---\nid: msg_${index + 1}\n---\n\nHello.\n`, fields: { id: `msg_${index + 1}`, ...fields },
      actor: helper ? AGENT : "person:user_1", actor_label: helper ?? "@ada", principal_ref: "person:user_1", principal_label: "@ada", surface: "web", received_at: "2026-12-31T10:00:00Z", marks: [] }));
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => new Response(JSON.stringify(new URL(String(input)).pathname.endsWith("/posts") ? { posts: posts.slice(-Number(new URL(String(input)).searchParams.get("limit") ?? 50)) }
      : { thread_id: T, name: "Garden", summary: "", closed: false, grade: "Commenter", can_reply: true, last_seq: posts.length, participants: [], agents: [], pending_invites: [] }), { status: 200, headers: { "Content-Type": "application/json" } })));
  });
  const wanted = CASES.map(([, line]) => line);

  it.each(["threads open", "look --depth full"])("%s says who wrote each post, and for whom", async (verb) => {
    expect(verb === "threads open" ? await threadsCommand.run(["open", T], {}, flags(false)) : await lookCommand.run([`thread:${T}`], { depth: "full", limit: "50" }, flags(false))).toBe(0);
    expect([...out.matchAll(/^\[\d+\] msg_\d+\n {2}(.*?) · 2026/gm)].map((line) => line[1])).toEqual(wanted);
  });
  it("look --depth children says it in the list", async () => {
    expect(await lookCommand.run([`thread:${T}`], { depth: "children", limit: "50" }, flags(false))).toBe(0);
    expect([...out.matchAll(/^ {2}msg_\d+ {2}(.*?) {2}2026/gm)].map((line) => line[1])).toEqual(wanted);
  });
});

describe("a Thread on this computer", () => {
  const post = (n: number, head: string) => writeFileSync(join(dir, "_threads", "2026-12-01-beans", `2026-12-0${n}T10-00-00-000Z-msg_${n}.md`),
    `---\nid: msg_${n}\ndate: 2026-12-0${n}T10:00:00.000Z\nkind: post\nname: Post ${n}\n${head}---\n\nHello.\n`);
  const claim = (name: string) => `written_by:\n  agent: ${AGENT}\n  name: ${name}\n`;
  beforeEach(() => {
    mkdirSync(join(dir, "_agent")); mkdirSync(join(dir, "_threads", "2026-12-01-beans"), { recursive: true });
    writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Garden\nsummary: The garden.\nroot_node_id: n_0123456789abcdef01234567\n---\n# Garden\n");
    writeFileSync(join(dir, "_threads", "2026-12-01-beans", "README.md"), "---\nname: Beans\n---\n# Beans\n");
    post(1, `author: Ann Lee\nto: AX\n`);
    post(2, `author: Ann Lee\nto: AX\n${claim("Scout")}`);
    post(3, `author: Ann Lee\nto: AX\nwritten_by: Scout\n`);
    post(4, `to: AX\n${claim("Scout")}`);
  });
  const wanted = ["Ann Lee", "Scout, for Ann Lee", "unknown writer, for Ann Lee", "Scout"];

  it("the inbox for several readers says it on each ask, and --json tells a claim that can't be read from none", async () => {
    expect(await threadsCommand.run(["inbox"], { readers: "AX" }, flags(false))).toBe(0);
    expect([...out.matchAll(/ msg_\d · (.*?) · to AX$/gm)].map((line) => line[1])).toEqual(wanted);
    out = "";
    expect(await threadsCommand.run(["inbox"], { readers: "AX" }, flags(true))).toBe(0);
    expect(JSON.parse(out).readers[0].asks.map((ask: any) => ask.post.written_by)).toEqual([undefined, { agent: AGENT, name: "Scout" }, null, { agent: AGENT, name: "Scout" }]);
  });
  it("the Thread tree says it on each newest post", async () => {
    expect(await mapCommand.run(["."], { kind: "threads", depth: "surface" }, flags(false))).toBe(0);
    expect([...out.matchAll(/ msg_\d \(post, (.*?)\) — Post/gm)].map((line) => line[1])).toEqual([...wanted].reverse());
  });
  it("a launch from the Space says it on what asks you", () => {
    const { text } = assembleSpaceLaunchText({ cwd: dir, facts: { you: "AX" } });
    expect([...text.matchAll(/^- asks you, open: msg_\d in 2026-12-01-beans from (.*?) — /gm)].map((line) => line[1])).toEqual(wanted);
  });
  it("threads open --json gives the writer beside the author at summary", async () => {
    expect(await threadsCommand.run(["open", "2026-12-01-beans"], { depth: "summary", limit: "10" }, flags(true))).toBe(0);
    expect(JSON.parse(out).posts.map((row: any) => [row.author, row.written_by])).toEqual([["Ann Lee", undefined], ["Ann Lee", { agent: AGENT, name: "Scout" }], ["Ann Lee", null], [null, { agent: AGENT, name: "Scout" }]]);
  });
  it("a reply to you says it, not the agent's address", async () => {
    post(5, `author: Ann Lee\n`);
    expect(await threadsCommand.run(["inbox"], { as: "Ann Lee", reader: "ann" }, flags(false))).toBe(0);
    post(6, `author: Ann Lee\nin_reply_to: msg_5\n${claim("Scout")}`);
    out = "";
    expect(await threadsCommand.run(["inbox"], { as: "Ann Lee", reader: "ann" }, flags(false))).toBe(0);
    expect(out).toContain("msg_6 · Scout, for Ann Lee · replying to msg_5");
    expect(out).not.toContain(AGENT);
  });
});

it("writerLine and writtenByRow: one line, and nobody is nobody", () => {
  expect(writerLine({})).toBeUndefined();
  expect(writerLine({ author: "Ann\nmsg_forged" })).toBe("Ann msg_forged");
  expect(writerLine({ written_by: null })).toBe("unknown writer");
  expect(writtenByRow({ author: "Ann", written_by: null })).toEqual({});
  expect(claimedWriter({ author: "Ann", written_by: null })).toBe("claimed by Ann");
});
