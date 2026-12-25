// An ask is matched, or refused (the identity contract, rule 3).
// Who a post asks is matched against the people and agents of that Space or Thread without case, written
// in one spelling, and refused with the list of who can be asked there when it matches nobody. A bare
// word is a name from that list, never a handle; a handle carries @.
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseThreadPost } from "@ideaspaces/protocol";
import { agentOf, matchAsked, whoCanBeAsked } from "../local/who-can-be-asked.js";
import { threadsCommand } from "../commands/threads.js";
import { postCommand } from "../commands/post.js";

const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

function agent(dir: string, folder: string, name: string, id: string): void {
  mkdirSync(join(dir, "agents", folder, "_agent"), { recursive: true });
  writeFileSync(join(dir, "agents", folder, "_agent", "agreement.md"),
    `---\nname: Agreement — ${name}\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: ${name} works here.\nroot_node_id: ${id}\n---\n`);
}

/** A Space whose person set the name Ann Lee, with two agents, UI/UX and d-pm, and one Thread. */
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-ask-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Fixture\nsummary: Keeps the fixture.\nroot_node_id: n_0123456789abcdef01234567\n---\n");
  agent(dir, "ui-ux", "UI/UX", "n_aaaaaaaaaaaaaaaaaaaaaaaa");
  agent(dir, "d-pm", "d-pm", "n_bbbbbbbbbbbbbbbbbbbbbbbb");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Ann Lee"); git(dir, "config", "user.email", "ann@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}

async function run(command: typeof threadsCommand | typeof postCommand, dir: string, args: string[], options: Record<string, string | boolean>) {
  const before = process.cwd(); process.chdir(dir);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "", err = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { err += chunk; return true; }) as typeof process.stderr.write;
  try {
    const code = await command.run(args, options, { json: true, quiet: false, yes: false, help: false });
    return { code, json: code === 0 && out ? JSON.parse(out) : undefined, out, err };
  } catch (error) {
    return { code: 1, json: undefined, out, err: err + (error instanceof Error ? error.message : String(error)) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
const posts = (dir: string, slug = "decision") => readdirSync(join(dir, "_threads", slug)).filter((name) => name.endsWith(".md") && name !== "README.md");
const toOf = (path: string) => (parseThreadPost(readFileSync(path, "utf8"), path) as any).post.to;
async function thread(dir: string) { expect((await run(threadsCommand, dir, ["new", "decision"], { about: "Decision" })).code).toBe(0); }

describe("who a post asks is matched, or refused", { timeout: 20_000 }, () => {
  it("matches a typed name without case and writes the one spelling", async () => {
    const dir = space(); await thread(dir);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Which one?", author: "Tester", to: "ui/ux, D-PM ,HUMAN,ann lee" });
    expect(asked.code).toBe(0);
    expect(asked.json.to).toEqual(["UI/UX", "d-pm", "human"]);
    expect(toOf(asked.json.path)).toEqual(["UI/UX", "d-pm", "human"]);
  });

  it("takes an agent by its folder's name too, and writes the name its Agreement gives", async () => {
    const dir = space(); await thread(dir);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Which one?", author: "Tester", to: "ui-ux" });
    expect(asked.json.to).toEqual(["UI/UX"]);
  });

  it("two spellings of one name are one ask", async () => {
    const dir = space(); await thread(dir);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Which one?", author: "Tester", to: "UI/UX,ui/ux,ui-ux" });
    expect(asked.json.to).toEqual(["UI/UX"]);
  });

  it("refuses a name that matches nobody, with the list of who can be asked there, and writes nothing", async () => {
    const dir = space(); await thread(dir);
    const before = posts(dir).length;
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Which one?", author: "Tester", to: "the human,A1,d-pm" });
    expect(asked.code).toBe(1);
    expect(asked.err).toContain("Nobody here goes by \"the human\" or \"A1\", so nothing was written. You can ask: human, d-pm, UI/UX, Fixture. " +
      "To ask someone from outside this Space, write their @handle.");
    expect(posts(dir).length).toBe(before);
  });

  it("someone who has written in the Thread can be asked there, in the spelling they wrote", async () => {
    const dir = space(); await thread(dir);
    expect((await run(threadsCommand, dir, ["post", "decision"], { message: "I'm in.", author: "Ben Okri" })).code).toBe(0);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Ben?", author: "Tester", to: "ben okri" });
    expect(asked.json.to).toEqual(["Ben Okri"]);
    // In another Thread of the Space, where Ben has not written, the name matches nobody.
    expect((await run(threadsCommand, dir, ["new", "other"], { about: "Other" })).code).toBe(0);
    const elsewhere = await run(threadsCommand, dir, ["post", "other"], { message: "Ben?", author: "Tester", to: "ben okri" });
    expect(elsewhere.code).toBe(1);
    expect(elsewhere.err).toContain("Nobody here goes by \"ben okri\"");
  });

  it("a bare word is never a handle: a handle carries @, is written in lower case, and is not looked for in the list", async () => {
    const dir = space(); await thread(dir);
    const bare = await run(threadsCommand, dir, ["post", "decision"], { message: "Ben?", author: "Tester", to: "benokri" });
    expect(bare.code).toBe(1);
    const handle = await run(threadsCommand, dir, ["post", "decision"], { message: "Ben?", author: "Tester", to: "@BenOkri" });
    expect(handle.code).toBe(0);
    expect(handle.json.to).toEqual(["@benokri"]);
    const nothing = await run(threadsCommand, dir, ["post", "decision"], { message: "Ben?", author: "Tester", to: "@ben okri" });
    expect(nothing.code).toBe(1);
    expect(nothing.err).toContain("\"@ben okri\" is not a handle");
  });

  it("an address with a type is kept as typed", async () => {
    const dir = space(); await thread(dir);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "And you?", author: "Tester", to: "agent:n_aaaaaaaaaaaaaaaaaaaaaaaa,person:user_7" });
    expect(asked.json.to).toEqual(["agent:n_aaaaaaaaaaaaaaaaaaaaaaaa", "person:user_7"]);
  });

  it("the post verb matches the same way", async () => {
    const dir = space(); await thread(dir);
    const asked = await run(postCommand, dir, ["decision"], { message: "Which one?", author: "Tester", to: "D-PM" });
    expect(asked.code).toBe(0);
    expect(toOf(asked.json.path)).toEqual(["d-pm"]);
    const refused = await run(postCommand, dir, ["decision"], { message: "Which one?", author: "Tester", to: "nobody-here" });
    expect(refused.code).toBe(1);
    // Tester wrote the post above, so Tester can be asked in this Thread.
    expect(refused.err).toContain("You can ask: human, d-pm, UI/UX, Fixture, Tester.");
  });

  it("the refusal carries no word of Git", async () => {
    const dir = space(); await thread(dir);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Which one?", author: "Tester", to: "A1" });
    expect(asked.code).toBe(1);
    expect(asked.err).toContain("Nobody here goes by");
    expect(asked.err).not.toMatch(/\b(commit(?:ted|s)?|push(?:ed)?|merge[ds]?|branch(?:es)?|rebase|worktree|uncommitted|HEAD|origin\/main|repo(?:sitory)?|checkout|git|sha|config|staged|index)\b/i);
  });
});

it("the set name finds human and appears in the default inbox", async () => {
  const dir = space(); await thread(dir);
  const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Which one?", author: "Tester", to: "ann lee,HUMAN" });
  expect(asked.code, asked.err).toBe(0);
  expect(toOf(asked.json.path)).toEqual(["human"]);
  const inbox = await run(threadsCommand, dir, ["inbox"], {});
  expect(inbox.json.asks.map((row: any) => row.post.id)).toEqual([asked.json.id]);
});


describe("excluded agent names stay reserved", () => {
  const explanation = "Agents named with a role or the person's name are left out; give them a name of their own.";
  it("refuses an excluded name and folder alias instead of redirecting to Helper", async () => {
    const dir = space(); await thread(dir);
    agent(dir, "assistant", "Helper", "n_cccccccccccccccccccccccc");
    agent(dir, "x", "Assistant", "n_dddddddddddddddddddddddd");
    const lane = join(dir, "_threads", "decision");
    for (const name of ["Assistant", "ASSISTANT", "x", "X"]) {
      expect(() => matchAsked([name], lane, ["x"])).toThrow(explanation);
    }
    expect(matchAsked(["Helper"], lane)).toEqual(["Helper"]);
    expect(whoCanBeAsked(lane, ["x"]).map(row => row.name)).not.toContain("x");
    const before = posts(dir).length;
    const result = await run(threadsCommand, dir, ["post", "decision"], { message: "Which?", to: "Assistant" });
    expect(result.code).toBe(1);
    expect(result.err).toContain(explanation);
    expect(posts(dir).length).toBe(before);
  });
  it("checks a nested agent against the Space's person and preserves the person's alias", async () => {
    const dir = space(); await thread(dir);
    agent(dir, "nested", "Ann Lee", "n_cccccccccccccccccccccccc");
    const nested = join(dir, "agents", "nested");
    git(nested, "init", "-q"); git(nested, "config", "user.name", "Other Person");
    const lane = join(dir, "_threads", "decision");
    expect(whoCanBeAsked(lane).some(row => row.kind === "agent" && row.name === "Ann Lee")).toBe(false);
    expect(matchAsked(["ann lee"], lane)).toEqual(["human"]);
    expect(() => matchAsked(["nested"], lane)).toThrow(explanation);
  });
  it("keeps the original refusal when no agent was excluded", async () => {
    const dir = space(); await thread(dir);
    const lane = join(dir, "_threads", "decision");
    expect(() => matchAsked(["Nobody"], lane)).toThrowError('Nobody here goes by "Nobody", so nothing was written. You can ask: human, d-pm, UI/UX, Fixture. To ask someone from outside this Space, write their @handle.');
    try { matchAsked(["Nobody"], lane); } catch (error) { expect((error as Error).message).not.toContain(explanation); }
  });
  it("does not hide an Agreement read error", () => {
    const dir = space();
    const broken = join(dir, "agents", "broken");
    mkdirSync(join(broken, "_agent", "agreement.md"), { recursive: true });
    expect(() => agentOf(broken)).toThrow();
  });
});

// About 2.4 to 3.1 s on a Windows runner, and 11.1 s on a slow one, which timed out at 5 s twice and took cli #362 out of the
// merge queue (2026-12-04). Twice the slowest seen, as the describe above already gives its cases.
it("N5: a rejected folder alias cannot take a valid agent's own name", async () => {
  const dir = space(); await thread(dir);
  agent(dir, "scout", "Owner", "n_cccccccccccccccccccccccc");
  agent(dir, "s2", "Scout", "n_dddddddddddddddddddddddd");
  const lane = join(dir, "_threads", "decision");
  expect(whoCanBeAsked(lane).map(row => row.name)).toContain("Scout");
  for (const name of ["Scout", "scout", "s2"]) {
    const result = await run(threadsCommand, dir, ["post", "decision"], { message: "Which?", to: name });
    expect(result.code, result.err).toBe(0);
    expect(toOf(result.json.path)).toEqual(["Scout"]);
  }
  expect(() => matchAsked(["Owner"], lane)).toThrow("Agents named with a role or the person's name are left out; give them a name of their own.");
  expect(matchAsked(["ann lee", "human"], lane)).toEqual(["human"]);
}, 25_000);

describe("a Space is asked by its name, and written as its address", { timeout: 25_000 }, () => {
  const HOME = "n_0123456789abcdef01234567", INNER = "n_eeeeeeeeeeeeeeeeeeeeeeee", OTHER = "n_ffffffffffffffffffffffff";
  /** Home, with a Space of its own kept inside it, each with a Thread. */
  async function spaces() {
    const dir = space();
    const say = (at: string, name: string, id: string) => { mkdirSync(join(at, "_agent"), { recursive: true });
      writeFileSync(join(at, "_agent", "agreement.md"), `---\nname: Agreement — ${name}\nagreement: knowledge:repo:n_f1511280efecd7fcff155152\nsummary: ${name}.\nroot_node_id: ${id}\n---\n`); };
    say(dir, "Home", HOME);
    writeFileSync(join(dir, "home.map.md"), "---\nname: Home\nsummary: Home.\n---\n");
    const inner = join(dir, "working-together");
    say(inner, "Working together by asking", INNER);
    git(inner, "init", "-q", "-b", "main"); git(inner, "config", "user.name", "Ann Lee"); git(inner, "config", "user.email", "ann@example.test");
    await thread(dir); await thread(inner);
    return { dir, inner, lane: join(dir, "_threads", "decision"), innerLane: join(inner, "_threads", "decision") };
  }
  /** A post as a file, whoever it says wrote it. */
  const claim = (lane: string, n: number, by: string) => writeFileSync(join(lane, `2026-12-01T10-00-0${n}-000Z-msg_00000000-0000-4000-8000-00000000000${n}.md`),
    `---\nid: msg_00000000-0000-4000-8000-00000000000${n}\ndate: 2026-12-01T10:00:0${n}.000Z\nauthor: Ann Lee\nwritten_by: ${by}\n---\n\nHello.\n`);

  it("each Space's own name, Home from a Space inside it, and \"no agent\" for the Thread's own", async () => {
    const { inner, lane, innerLane } = await spaces();
    expect(matchAsked(["home"], lane)).toEqual([`agent:${HOME}`]);
    expect(matchAsked(["no agent"], lane)).toEqual([`agent:${HOME}`]);
    expect(matchAsked(["working together BY asking"], innerLane)).toEqual([`agent:${INNER}`]);
    expect(matchAsked(["Home"], innerLane)).toEqual([`agent:${HOME}`]);
    expect(matchAsked(["no agent", "human"], innerLane)).toEqual([`agent:${INNER}`, "human"]);
    const asked = await run(threadsCommand, inner, ["post", "decision"], { message: "Home?", author: "Tester", to: "Home" });
    expect(asked.code, asked.err).toBe(0);
    expect(toOf(asked.json.path)).toEqual([`agent:${HOME}`]);
    // A Space inside another isn't found from outside it: nothing is guessed.
    expect(() => matchAsked(["Working together by asking"], lane)).toThrow("Nobody here goes by");
    expect(() => matchAsked(["zzz"], innerLane)).toThrow("You can ask: human, Working together by asking, Home.");
  });

  it("two by one name are refused, and both are named: an agent, a Space and a writer each count", async () => {
    const { dir, lane, inner, innerLane } = await spaces();
    claim(lane, 1, `{ agent: "agent:${HOME}", name: Home }`); // the same Space, as an older writer names it: no second one
    expect((await run(threadsCommand, dir, ["post", "decision"], { message: "Home?", author: "Tester", to: "Home" })).json?.to).toEqual([`agent:${HOME}`]);
    claim(lane, 2, `{ agent: "agent:${OTHER}", name: Home, space: true }`);
    const before = posts(dir).length;
    const two = await run(threadsCommand, dir, ["post", "decision"], { message: "Home?", author: "Tester", to: "Home" });
    expect(two.code).toBe(1);
    expect(two.err).toContain(`"Home" is 2 here: the Space Home (agent:${HOME}) and a Space that wrote here as Home (agent:${OTHER}). Write the address of the one you mean. Nothing was written.`);
    expect(posts(dir).length).toBe(before);
    claim(innerLane, 3, `{ agent: "agent:${OTHER}", name: Home }`);
    expect((await run(threadsCommand, inner, ["post", "decision"], { message: "Home?", author: "Tester", to: "Home" })).err).toContain(`an agent that wrote here as Home (agent:${OTHER})`);
    agent(inner, "helper", "Home", "n_cccccccccccccccccccccccc");
    expect(() => matchAsked(["Home"], innerLane)).toThrow("the agent Home (agent:n_cccccccccccccccccccccccc)");
    // The address is always taken as it is.
    expect(matchAsked([`agent:${OTHER}`], lane)).toEqual([`agent:${OTHER}`]);
  });

  it("a Space only a post names is never an address, and the person's own name stays the person's", async () => {
    const { dir, lane } = await spaces();
    claim(lane, 1, `{ agent: "agent:${OTHER}", name: Elsewhere, space: true }`);
    const asked = await run(threadsCommand, dir, ["post", "decision"], { message: "Hm?", author: "Tester", to: "Elsewhere" });
    expect(asked.code).toBe(1);
    expect(asked.err).toContain(`"Elsewhere" is only a Space that wrote here as Elsewhere (agent:${OTHER})`);
    claim(lane, 2, `{ agent: "agent:${OTHER}", name: Ann Lee, space: true }`);
    expect((await run(threadsCommand, dir, ["post", "decision"], { message: "Hm?", author: "Tester", to: "Ann Lee" })).json?.to).toEqual(["human"]);
    writeFileSync(join(dir, "home.map.md"), "---\nname: Ann Lee\nsummary: Hers.\n---\n");
    expect(matchAsked(["ann lee"], lane)).toEqual(["human"]);
    expect(matchAsked(["Ann Lee Space"], lane)).toEqual([`agent:${HOME}`]);
  });

  it("a folder with no id of its own is no Space to ask", async () => {
    const { dir, lane } = await spaces();
    writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Home\nsummary: Home.\n---\n");
    expect(() => matchAsked(["Home"], lane)).toThrow("Nobody here goes by \"Home\"");
    expect(() => matchAsked(["no agent"], lane)).toThrow("Nobody here goes by \"no agent\"");
  });
});
