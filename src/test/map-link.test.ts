import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SAID_FORBIDDEN_WORDS } from "@ideaspaces/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { mapCommand } from "../commands/map.js";
import type { GlobalFlags } from "../types.js";

// `map <link>` says what a link is: name, summary, kind, owner, your level, last change and the copy
// here. Every fact is either given or listed in `cantSay` with why; the answer is never empty.

const ID = "n_0123456789abcdef01234567";
const ABSENT = "n_fedcba9876543210fedcba98";
const T = "x_0123456789abcdef0123456789abcdef";
const SERVICE = "https://api.ideaspaces.test";
const JSON_FLAGS: GlobalFlags = { json: true, quiet: true, yes: false, help: false };
const TEXT: GlobalFlags = { json: false, quiet: true, yes: false, help: false };
const FACTS = ["name", "summary", "kind", "owner", "level", "last_change", "local"] as const;
const fixture = (name: string): any => JSON.parse(readFileSync(join(__dirname, "fixtures", "hosted-threads", `${name}.json`), "utf8"));

let space: string;
let product: string;
let home: string;
let cwd: string;
let calls: string[];
let head: { status: number; body: unknown };

const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

async function run(args: string[], flags: Record<string, string | boolean> = {}, global: GlobalFlags = TEXT) {
  let out = "";
  let err = "";
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((s: string) => { err += s; return true; }) as typeof process.stderr.write;
  let exit: number;
  try { exit = await mapCommand.run(args, flags, global); } finally { process.stdout.write = stdout; process.stderr.write = stderr; }
  return { exit, out, err, data: global.json && out ? JSON.parse(out) : undefined };
}

/** Each fact is there, or `cantSay` says why it is not. */
function neverEmpty(data: Record<string, unknown> & { cantSay: Record<string, string> }) {
  for (const fact of FACTS) {
    if (data[fact] === null || data[fact] === undefined) expect(data.cantSay[fact], `${fact} has neither a value nor a why`).toBeTruthy();
    else expect(data.cantSay[fact]).toBeUndefined();
  }
}

function plainly(text: string) {
  const read = text.split(space).join("<space>").replace(/\brepo:n_[0-9a-f]+/g, "<address>").replace(/https:\/\/ideaspaces\.xyz\/repos\/n_[0-9a-f]+/g, "<link>");
  // "repo" is the card's own word for a repo (the human, 2026-12-15); the protocol list still forbids it elsewhere.
  for (const word of SAID_FORBIDDEN_WORDS.filter((w) => w !== "repo")) expect(read, `"${word}" in:\n${read}`).not.toMatch(new RegExp(`(?<![\\w-])${word}(?![\\w-])`, "i"));
}

beforeEach(() => {
  space = realpathSync.native(mkdtempSync(join(tmpdir(), "is-link-"))); // the spelling the resolver gives, on Windows too
  home = realpathSync(mkdtempSync(join(tmpdir(), "is-link-home-")));
  cwd = process.cwd();
  vi.stubEnv("HOME", home);
  vi.stubEnv("IDEASPACES_AUTH", "");
  vi.stubEnv("IS_API_KEY", "");
  vi.stubEnv("IS_API_URL", "");
  mkdirSync(join(home, ".ideaspaces"), { mode: 0o700 });
  writeFileSync(join(home, ".ideaspaces", "credentials.json"), JSON.stringify({ api_url: SERVICE, api_key: "not-a-secret", username: "ada" }), { mode: 0o600 });
  mkdirSync(join(space, "_agent"));
  writeFileSync(join(space, "_agent", "agreement.md"), "---\nname: Agreement — Home\nsummary: The Space.\n---\n");
  product = join(space, "knowledge", "product");
  mkdirSync(join(product, "_agent"), { recursive: true });
  mkdirSync(join(product, "notes"));
  git(product, "init", "-q", "-b", "main");
  git(product, "config", "user.email", "link@example.test");
  git(product, "config", "user.name", "Link Test");
  writeFileSync(join(product, "_agent", "agreement.md"), `---\nname: Agreement — Product\nsummary: What we are building.\nagreement: knowledge:repo:${ID}\nroot_node_id: ${ID}\n---\n`);
  writeFileSync(join(product, "notes", "plan.md"), "---\nname: The plan\nsummary: Ship it.\n---\n# The plan\n");
  writeFileSync(join(product, "notes", "bare.md"), "No frontmatter.\n");
  git(product, "add", "-A");
  git(product, "commit", "-q", "-m", "start", "--date", "2026-01-02T03:04:05Z");
  // From another folder of the Space, as an agent would be.
  mkdirSync(join(space, "agents"));
  process.chdir(join(space, "agents"));
  calls = [];
  head = { status: 200, body: { ...fixture("thread-head"), owner: "person:user_7", participants: [{ actor_ref: "person:user_7", handle: "ada", grade: "Editor" }] } };
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname);
    const answer = url.pathname.endsWith("/posts") ? { status: 200, body: fixture("thread-posts-latest") } : head;
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { "Content-Type": "application/json" } });
  }));
});

afterEach(() => {
  process.chdir(cwd);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(space, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

describe("map <link> to something with a copy here", () => {
  it.each([`repo:${ID}`, `@${ID}//`, `https://ideaspaces.xyz/repos/${ID}`])("resolves %s to the repo, found by its identity", async (link) => {
    const mapped = await run([link], {}, JSON_FLAGS);
    expect(mapped.exit, mapped.err).toBe(0);
    expect(mapped.data).toMatchObject({ schema: "ideaspaces.map.item.v1", name: "Product", summary: "What we are building.", kind: "repo", repo_type: "knowledge", local: product, changed_since: false, owner: null, level: null });
    expect(mapped.data.last_change).toMatch(/^\d{4}-\d\d-\d\dT/);
    neverEmpty(mapped.data);
    const text = await run([link]);
    expect(text.out).toContain("Product");
    expect(text.out).toContain("kind: repo (knowledge)");
    expect(text.out).not.toMatch(/kind: Space/);
    expect(text.out).toContain("owner: can't say");
    expect(text.out).toContain(`ideaspaces look ${product}`);
    plainly(text.out + text.err);
    expect(calls).toEqual([]);
  });

  it("resolves a Note inside it, and says when it changed since history", async () => {
    writeFileSync(join(product, "notes", "plan.md"), "---\nname: The plan\nsummary: Ship it today.\n---\n# The plan\n");
    const mapped = await run([`@${ID}//notes/plan.md`], {}, JSON_FLAGS);
    expect(mapped.data).toMatchObject({ kind: "note", name: "The plan", summary: "Ship it today.", changed_since: true, local: join(product, "notes", "plan.md") });
    neverEmpty(mapped.data);
  });

  it("gives a why for each thing a Note doesn't say", async () => {
    writeFileSync(join(product, "notes", "new.md"), "Not in history.\n");
    const mapped = await run([`@${ID}//notes/new.md`], {}, JSON_FLAGS);
    expect(mapped.data).toMatchObject({ name: "new.md", summary: null, last_change: null });
    expect(mapped.data.cantSay.summary).toContain("declares none");
    expect(mapped.data.cantSay.last_change).toContain("not in history yet");
    neverEmpty(mapped.data);
  });

  it.each([
    [`repo:${ABSENT}`, "no copy of it on this computer"],
    [`@${ID}//notes/gone.md`, "has nothing at notes/gone.md"],
    [`@${ID}//../../_agent/agreement.md`, "has nothing at"],
  ])("answers %s with why, never empty", async (link, why) => {
    const mapped = await run([link], {}, JSON_FLAGS);
    expect(mapped.exit).toBe(1);
    expect(Object.values(mapped.data.cantSay).join(" ")).toContain(why);
    neverEmpty(mapped.data);
    plainly((await run([link])).out);
    expect(calls).toEqual([]);
  });
});

describe("map <link> to a hosted Thread", () => {
  it.each([T, `thread:${T}`, `https://ideaspaces.xyz/t/${T}`])("adds what it is to who is in %s", async (link) => {
    const mapped = await run([link], {}, JSON_FLAGS);
    expect(mapped.exit, mapped.err).toBe(0);
    expect(mapped.data).toMatchObject({ kind: "thread-map", name: "Launch plan", summary: "What ships", owner: "@ada", level: "Commenter", last_change: "2026-10-29T10:06:00Z", local: "none", people: [{ who: "@ada" }] });
    neverEmpty({ ...mapped.data, kind: "thread" });
    const text = await run([link]);
    for (const line of ["summary: What ships", "owner: @ada", "your level: Commenter", "last change: 2026-10-29"]) expect(text.out).toContain(line);
    plainly(text.out);
  });

  it("says it can't tell no access from no such Thread", async () => {
    head = { status: 404, body: { detail: "Not found" } };
    const mapped = await run([`thread:${T}`], {}, JSON_FLAGS);
    expect(mapped.exit).toBe(1);
    expect(mapped.data.cantSay.name).toContain("no access, or no such Thread");
    neverEmpty(mapped.data);
    expect((await run([`thread:${T}`])).out).toContain("for a local Thread, give its path");
  });

  it("says to sign in when signed out", async () => {
    rmSync(join(home, ".ideaspaces", "credentials.json"));
    const mapped = await run([`thread:${T}`], {}, JSON_FLAGS);
    expect(mapped.data.cantSay.summary).toContain("ideaspaces login");
    neverEmpty(mapped.data);
  });
});

describe("map <link> it can't read yet", () => {
  it.each(["@janis", "hostname:ideaspaces.xyz", "person:@janis"])("says why for %s", async (link) => {
    const mapped = await run([link]);
    expect(mapped.exit).toBe(1);
    expect(mapped.err).toContain("Can't say");
    plainly(mapped.err);
    expect(calls).toEqual([]);
  });
});
