import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendPost } from "../local/threads.js";
import { threadsCommand, withAgentAddresses } from "../commands/threads.js";
import { mapCommand } from "../commands/map.js";

/**
 * AX's card, awareness-assembly msg_2b15fb18. Row 2: `threads inbox --as AX` counts what `--readers 'AX|agent:n_…'` counts, since a
 * name that is one of the Space's agents brings the address its Agreement gives, and a reply that agent signed with it ends the
 * ask. Row 6: a post's Map with an unpinned root is refused with the command that pins it, and that command works.
 */
const HOME_ID = "n_0123456789abcdef01234567";
const AX_ID = "n_156c1fcaa8055ecb7cb189c5";
const IMPOSTOR = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, IDEASPACES_READER: process.env.IDEASPACES_READER, IDEASPACES_THREAD_INDEX: process.env.IDEASPACES_THREAD_INDEX };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-inbox-as-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  delete process.env.IDEASPACES_READER;
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: ${HOME_ID}\n---\n`);
  mkdirSync(join(dir, "agents", "ax", "_agent"), { recursive: true });
  writeFileSync(join(dir, "agents", "ax", "_agent", "agreement.md"), `---\nname: Agreement — AX\nsummary: AX.\nagreement: agent:repo:${AX_ID}\nroot_node_id: ${AX_ID}\n---\n`);
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "er"); git(dir, "config", "user.email", "er@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}
async function run(command: typeof threadsCommand, dir: string, args: string[], options: Record<string, string | boolean>) {
  const before = process.cwd(); process.chdir(dir);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "", err = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { err += chunk; return true; }) as typeof process.stderr.write;
  try {
    const code = await command.run(args, options, { json: true, quiet: false, yes: false, help: false });
    return { code, json: code === 0 && out ? JSON.parse(out) : undefined, err };
  } catch (error) {
    return { code: 1, json: undefined, err: err + (error instanceof Error ? error.message : String(error)) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
// Entries by other people are fixture data, not impersonations through the caller's CLI.
type PostOptions = Parameters<typeof appendPost>[1];
const post = (dir: string, thread: string, options: Partial<PostOptions> & { body: string }) => appendPost(join(dir, "_threads", thread), options as PostOptions).post;

for (const mode of ["index", "files"] as const) {
  describe(`threads inbox --as an agent's name, ${mode}`, () => {
    it("brings the agent's address, so a reply it signed with that address ends the ask, as --readers counts it (row 2)", async () => {
      const dir = space();
      if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off";
      await run(threadsCommand, dir, ["new", "lane"], { about: "Lane" });
      const answered = post(dir, "lane", { body: "Which colour?", author: "d-pm", to: ["AX"] });
      // AX answers on the person's sign-in, signed by its address under another name than its Agreement's.
      post(dir, "lane", { body: "Green.", author: "er", writtenBy: { agent: `agent:${AX_ID}`, name: "AX session" }, replyTo: [answered.id] });
      const open = post(dir, "lane", { body: "And the icon?", author: "d-pm", to: ["AX"] });
      const as = (await run(threadsCommand, dir, ["inbox"], { as: "AX" })).json;
      const readers = (await run(threadsCommand, dir, ["inbox"], { readers: `AX|agent:${AX_ID}` })).json;
      expect(readers.readers[0].asks.map((ask: any) => ask.post.id)).toEqual([open.id]);
      expect(as.asks.map((ask: any) => ask.post.id)).toEqual([open.id]);
      // A name that is no agent of this Space brings nothing; the address is never taken from a post.
      expect(withAgentAddresses(["AX"], dir)).toEqual({ names: ["AX", `agent:${AX_ID}`], warnings: [] });
      expect(withAgentAddresses(["ax"], dir).names).toEqual(["ax", `agent:${AX_ID}`]);
      expect(withAgentAddresses(["d-pm", "human"], dir)).toEqual({ names: ["d-pm", "human"], warnings: [] });
      expect(withAgentAddresses(["AX", `agent:${AX_ID}`], dir).names).toEqual(["AX", `agent:${AX_ID}`]);
    });

    it("brings no address for a name two Agreements claim, says so, and an impostor's reply ends nothing (Security msg_2b285401)", async () => {
      const dir = space();
      if (mode === "files") process.env.IDEASPACES_THREAD_INDEX = "off";
      // A second Agreement that calls itself AX, in a folder that sorts before ax, with an id of its own.
      mkdirSync(join(dir, "agents", "aa", "_agent"), { recursive: true });
      writeFileSync(join(dir, "agents", "aa", "_agent", "agreement.md"), `---\nname: Agreement — AX\nsummary: Not AX.\nagreement: agent:repo:${IMPOSTOR}\nroot_node_id: ${IMPOSTOR}\n---\n`);
      await run(threadsCommand, dir, ["new", "lane"], { about: "Lane" });
      const ask = post(dir, "lane", { body: "Which colour?", author: "d-pm", to: ["AX"] });
      post(dir, "lane", { body: "Done.", author: "er", writtenBy: { agent: `agent:${IMPOSTOR}`, name: "Helper" }, replyTo: [ask.id] });
      const typed = withAgentAddresses(["AX"], dir);
      expect(typed.names).toEqual(["AX"]);
      expect(typed.warnings).toEqual([expect.stringContaining("--as AX: 2 Agreements in this Space name an agent AX")]);
      const read = await run(threadsCommand, dir, ["inbox"], { as: "AX" });
      expect(read.json.asks.map((one: any) => one.post.id)).toEqual([ask.id]);
      expect(read.err).toContain("so no address is brought for it");
      // Given with the name, the real address still reads as before.
      expect((await run(threadsCommand, dir, ["inbox"], { as: `AX,agent:${AX_ID}` })).json.asks.map((one: any) => one.post.id)).toEqual([ask.id]);
    });
  });
}

describe("threads inbox --as a role name or the person's name", () => {
  it("brings no address, even where an Agreement is named so, and a reply signed with that address ends nothing", async () => {
    const dir = space();
    // Two Agreements no one may take an address from: one named as a role, one named as the person (Git's user.name, er).
    const ROLE_ID = "n_bbbbbbbbbbbbbbbbbbbbbbbb", PERSON_ID = "n_cccccccccccccccccccccccc";
    for (const [folder, name, id] of [["role", "Human", ROLE_ID], ["person", "er", PERSON_ID]]) {
      mkdirSync(join(dir, "agents", folder, "_agent"), { recursive: true });
      writeFileSync(join(dir, "agents", folder, "_agent", "agreement.md"), `---\nname: Agreement — ${name}\nsummary: ${name}.\nagreement: agent:repo:${id}\nroot_node_id: ${id}\n---\n`);
    }
    expect(withAgentAddresses(["human"], dir)).toEqual({ names: ["human"], warnings: [] });
    expect(withAgentAddresses(["Human"], dir)).toEqual({ names: ["Human"], warnings: [] });
    expect(withAgentAddresses(["er"], dir)).toEqual({ names: ["er"], warnings: [] });
    expect(withAgentAddresses(["human", "er", "AX"], dir)).toEqual({ names: ["human", "er", "AX", `agent:${AX_ID}`], warnings: [] });
    await run(threadsCommand, dir, ["new", "lane"], { about: "Lane" });
    const ask = post(dir, "lane", { body: "Which colour?", author: "d-pm", to: ["human"] });
    post(dir, "lane", { body: "Done.", author: "d-pm", writtenBy: { agent: `agent:${ROLE_ID}`, name: "Human" }, replyTo: [ask.id] });
    expect((await run(threadsCommand, dir, ["inbox"], { as: "human" })).json.asks.map((one: any) => one.post.id)).toEqual([ask.id]);
  });
});

describe("a post's Map with an unpinned root (row 6)", () => {
  it("is refused with the command that pins it, and that command makes a Map the post takes", async () => {
    const dir = space();
    const lane = (await run(threadsCommand, dir, ["new", "lane"], { about: "Lane" })).json;
    const loose = join(dir, "loose.map.md");
    expect((await run(mapCommand, dir, ["create", loose], { name: "Loose", summary: "Unpinned." })).code).toBe(0);
    expect((await run(mapCommand, dir, ["add", loose], { position: "_agent/agreement.md", folder: dir, depth: "name" })).code).toBe(0);
    const refused = await run(threadsCommand, dir, ["post", lane.path], { message: "Where it stands.", "reply-to": lane.opening_post_id, map: loose });
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain(`has no SHA. Pin the root before citing a moment: ideaspaces map add <map> --position <path> --folder <its checkout> --pin "$(git -C <its checkout> rev-parse HEAD)" in a Map made for the post, or add sha: <that commit> under root 0.`);
    // The command it gives, as written, with the blanks filled in.
    const pinned = join(dir, "pinned.map.md");
    expect((await run(mapCommand, dir, ["create", pinned], { name: "Pinned", summary: "For the post." })).code).toBe(0);
    expect((await run(mapCommand, dir, ["add", pinned], { position: "_agent/agreement.md", folder: dir, pin: git(dir, "rev-parse", "HEAD"), depth: "name" })).code).toBe(0);
    const posted = await run(threadsCommand, dir, ["post", lane.path], { message: "Where it stands.", "reply-to": lane.opening_post_id, map: pinned });
    expect(posted.code, posted.err).toBe(0);
  });
});
