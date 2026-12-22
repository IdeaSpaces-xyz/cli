/**
 * `sync` and `sync push` in an app (sync-status.ts, sync-push.ts) against a loopback IdeaSpaces: the API, and a real
 * `git http-backend` behind it, so what is sent is what Git sent.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkForKeys, holdsSecret } from "../key-check.js";
import { syncPush, type SyncPushOptions } from "../sync-push.js";
import { syncStatus } from "../sync-status.js";
import { syncTarget } from "../sync-answer.js";

const TOKEN = "dsk_sync_only_to_the_space";
const ID = `n_${"a".repeat(24)}`;
const MADE = `n_${"b".repeat(24)}`;
const SERVICE = fileURLToPath(new URL("./fixtures/host-publish-service.mjs", import.meta.url));
// Put together here so that no whole key is written in this file.
const GITHUB_KEY = ["ghp", "A1b2".repeat(9)].join("_");

let tmp: string;
let service: ChildProcess | undefined;
let port: number;
let log: string;

async function stop() {
  const running = service;
  service = undefined;
  if (!running || running.exitCode !== null) return;
  await new Promise<void>((resolve) => { running.once("exit", () => resolve()); running.kill(); });
}
async function start(mode = "200") {
  await stop();
  service = spawn(process.execPath, [SERVICE, tmp, log, mode], { stdio: ["ignore", "pipe", "inherit"] });
  port = await new Promise<number>((resolve) => service!.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
}

const lines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const seen = (): Array<{ method: string; path: string }> => lines(log);
const writes = () => seen().filter((s) => s.method !== "GET" && !s.path.startsWith("/repos/")).map((s) => `${s.method} ${s.path}`);
const bodies = () => lines(join(tmp, "bodies.jsonl"));
const signIn = () => ({ apiUrl: `http://127.0.0.1:${port}`, apiKey: TOKEN });
const served = (id = ID) => join(tmp, "served/repos", `${id}.git`);

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const there = (id = ID) => spawnSync("git", ["-C", served(id), "rev-parse", "--verify", "-q", "refs/heads/main"], { encoding: "utf-8" }).stdout.trim();

function commit(dir: string, name: string, body = name, message = name): string {
  writeFileSync(join(dir, name), `${body}\n`);
  git(dir, "add", "--", name);
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

function folder(name = "research", id: string | null = ID): string {
  const dir = join(tmp, name);
  mkdirSync(dir, { recursive: true });
  git(tmp, "init", "-q", "-b", "main", dir);
  git(dir, "config", "user.name", "Anna");
  git(dir, "config", "user.email", "person:anna@ideaspaces");
  if (id) {
    mkdirSync(join(dir, "_agent"));
    commit(dir, "_agent/agreement.md", `---\nname: Agreement\nsummary: Research.\nroot_node_id: ${id}\n---\n# Research`);
  } else commit(dir, "first.md");
  return dir;
}

/** Someone else adds to the Space, from their own copy. */
function theirs(name: string, body = name): string {
  const other = join(tmp, `other-${name}`);
  git(tmp, "clone", "-q", served(), other);
  git(other, "config", "user.name", "Janis");
  git(other, "config", "user.email", "person:janis@ideaspaces");
  const head = commit(other, name, body);
  git(other, "push", "-q", "origin", "main");
  return head;
}

const push = (root: string, options: Partial<SyncPushOptions> = {}) => syncPush({ root, signIn: signIn(), ...options });
const status = (root: string) => syncStatus({ root, signIn: signIn() });

beforeEach(async () => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "is-sync-")));
  vi.stubEnv("HOME", tmp);
  vi.stubEnv("IS_GIT_URL", "");
  log = join(tmp, "requests.jsonl");
  writeFileSync(log, "");
  await start();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await stop();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("sync says where things stand", () => {
  it("answers the five states, by file and by who, and writes nothing into the folder", async () => {
    const dir = folder();
    expect(await status(dir)).toMatchObject({ outcome: "ok", facts: { in_sync: "only_here" } });
    expect((await push(dir)).outcome).toBe("ok");
    expect(await status(dir)).toMatchObject({ facts: { in_sync: "same", changes: [], item: `repo:${ID}` } });

    commit(dir, "mine.md");
    const here = await status(dir);
    expect(here.facts).toMatchObject({ in_sync: "newer_here", changes: [{ path: "mine.md", where: "here" }] });
    expect(here.said).toContain("1 change on this computer, in 1 file");

    expect((await push(dir)).outcome).toBe("ok");
    const added = theirs("theirs.md");
    const before = git(dir, "rev-parse", "refs/remotes/origin/main");
    const away = await status(dir);
    expect(away.facts).toMatchObject({ in_sync: "newer_there", changes: [{ path: "theirs.md", where: "there", who: "@janis" }] });
    expect(away.said).toContain("from @janis");
    // Read into the scratch copy only: the folder got no object and no ref.
    expect(spawnSync("git", ["-C", dir, "cat-file", "-e", added]).status).not.toBe(0);
    expect(git(dir, "rev-parse", "refs/remotes/origin/main")).toBe(before);

    commit(dir, "theirs.md", "mine too");
    writeFileSync(join(dir, "draft.md"), "not saved\n");
    const both = await status(dir);
    expect(both.facts).toMatchObject({ in_sync: "newer_both", changes: [{ path: "theirs.md", where: "both", who: "@janis" }], counts: { not_in_history: 1 } });
    expect(both.said.startsWith("research has 1 of the person's changes here and 1 from @janis")).toBe(true);
  }, 120_000);

  it("is only here for a folder that was never on IdeaSpaces and declares nothing", async () => {
    const dir = folder("notes", null);
    git(dir, "remote", "add", "origin", "https://github.com/someone/notes.git");
    expect(await status(dir)).toMatchObject({ outcome: "ok", facts: { in_sync: "only_here" } });
    expect(writes()).toEqual([]);
  }, 60_000);

  it("names the Space of a folder that is on IdeaSpaces and doesn't say so, and sends nothing", async () => {
    writeFileSync(join(tmp, "me.json"), JSON.stringify([{ repo_id: "repo_1", slug: "theone", name: "theone", root_node_id: ID }]));
    const dir = folder("theone", null);
    git(dir, "remote", "add", "origin", `http://127.0.0.1:${port}/anna/theone.git`);
    expect(await status(dir)).toMatchObject({ outcome: "refused", reason_code: "no_identity", facts: { item: `repo:${ID}` } });
    const refused = await push(dir);
    expect(refused).toMatchObject({ outcome: "refused", reason_code: "no_identity" });
    expect(refused.said).toBe(`This folder is on IdeaSpaces as theone, but doesn't say so itself. Add \`root_node_id: ${ID}\` to its \`_agent/agreement.md\`, save it, and sync push again.`);
    expect(writes()).toEqual([]);
    expect(seen().filter((s) => s.path.includes(".git/"))).toEqual([]);

    // With the line added, it is that Space, and a yes given for a new one doesn't cover it.
    mkdirSync(join(dir, "_agent"));
    commit(dir, "_agent/agreement.md", `---\nname: theone\nroot_node_id: ${ID}\n---`);
    git(dir, "remote", "remove", "origin");
    expect(await push(dir, { expect: "new" })).toMatchObject({ reason_code: "other_space" });
    expect(writes()).toEqual([]);
  }, 60_000);

  it("makes no second Space for a folder copied from IdeaSpaces that the service lists nothing for", async () => {
    const dir = folder("theone", null);
    git(dir, "remote", "add", "origin", `http://127.0.0.1:${port}/someone/theone.git`);
    expect(await push(dir)).toMatchObject({ reason_code: "no_identity" });
    expect(writes()).toEqual([]);
  }, 60_000);

  it("takes a part of the repo, and finds the root by walking up", () => {
    const dir = folder();
    mkdirSync(join(dir, "deep/er"), { recursive: true });
    expect(syncTarget("status", "deep", dir)).toMatchObject({ root: dir, within: "deep" });
    expect(syncTarget("push", undefined, join(dir, "deep/er"))).toMatchObject({ root: dir });
    expect(syncTarget("push", "deep", dir)).toMatchObject({ reason_code: "not_a_repo", next: { verb: "sync", request: "push", target: dir } });
    expect(syncTarget("status", `https://ideaspaces.xyz/repos/${ID}`, dir)).toMatchObject({ reason_code: "invalid_field" });
  });
});

describe("a first send", () => {
  it("makes a private Space with nobody added, writes the id once, and the second send has somewhere to go", async () => {
    const dir = folder("notes", null);
    const before = git(dir, "rev-parse", "HEAD");
    writeFileSync(join(dir, "staged.md"), "staged, not saved\n");
    git(dir, "add", "staged.md");
    const first = await push(dir, { expect: "new" });
    expect(first, JSON.stringify(first)).toMatchObject({ outcome: "ok", facts: { created: true, shared: false, item: `repo:${MADE}`, identity_written: "_agent/agreement.md", counts: { sent: 2 } } });
    expect(first.said).toContain("private, on the person's profile");
    expect(first.facts.range).toBe(`..${there(MADE)}`);
    // The one thing asked of the service beyond Git: a create with a name. No visibility, no company, nobody.
    expect(writes()).toEqual(["POST /api/v1/repos"]);
    expect(bodies()).toEqual([{ name: "notes" }]);
    expect(readFileSync(join(dir, "_agent/agreement.md"), "utf8")).toBe(`---\nname: "notes"\nroot_node_id: ${MADE}\n---\n`);
    expect(git(dir, "rev-parse", "HEAD~1")).toBe(before);
    expect(there(MADE)).toBe(git(dir, "rev-parse", "HEAD"));
    expect(git(dir, "log", "-1", "--format=%ae")).toBe("person:anna@ideaspaces");
    // What the person had staged is still staged, and nothing else moved.
    expect(git(dir, "status", "--porcelain")).toBe("A  staged.md");
    expect(git(dir, "remote", "get-url", "origin")).toBe(`http://127.0.0.1:${port}/repos/${MADE}.git`);

    expect(await push(dir)).toMatchObject({ outcome: "ok", facts: { counts: { sent: 0 } } });
    commit(dir, "second.md");
    expect(await push(dir, { expect: MADE })).toMatchObject({ outcome: "ok", facts: { counts: { sent: 1 }, created: false } });
    expect(git(served(MADE), "log", "--format=%s", "--grep=Say which Space").split("\n")).toHaveLength(1);
    expect(bodies()).toHaveLength(1);
  }, 120_000);

  it("adds the line to an Agreement that is there, and refuses one with unsaved edits before anything is made", async () => {
    const dir = folder("notes", null);
    mkdirSync(join(dir, "_agent"));
    commit(dir, "_agent/agreement.md", "---\nname: Mine\nsummary: Kept.\n---\n# Mine");
    writeFileSync(join(dir, "_agent/agreement.md"), "---\nname: Edited\n---\n");
    expect(await push(dir)).toMatchObject({ reason_code: "not_saved", next: { verb: "write", history: true } });
    expect(writes()).toEqual([]);
    git(dir, "checkout", "-q", "--", "_agent/agreement.md");
    expect((await push(dir)).outcome).toBe("ok");
    expect(readFileSync(join(dir, "_agent/agreement.md"), "utf8")).toBe(`---\nname: Mine\nsummary: Kept.\nroot_node_id: ${MADE}\n---\n# Mine\n`);
    expect(git(dir, "status", "--porcelain")).toBe("");
  }, 60_000);

  it("creates with the identity the folder declares, and says when there is no plan", async () => {
    const dir = folder();
    await start("402");
    expect(await push(dir)).toMatchObject({ reason_code: "no_subscription" });
    expect(there()).toBe("");
    await start();
    expect((await push(dir)).outcome).toBe("ok");
    // Each try asks for the same: a name and the identity, nothing about who can see it.
    expect(bodies()).toEqual([{ name: "research", root_node_id: ID }, { name: "research", root_node_id: ID }]);
  }, 60_000);

  it("reads the Space back after making it, and asks for each thing that could let someone in", async () => {
    const dir = folder();
    expect(await push(dir)).toMatchObject({ outcome: "ok", facts: { shared: false } });
    expect(seen().filter((s) => s.method === "GET").map((s) => s.path)).toEqual(expect.arrayContaining([
      "/api/v1/repos/repo_000000000001/access", `/api/v1/nodes/${ID}/person-shares`, `/api/v1/nodes/${ID}/team-shares`,
    ]));
    // A later send doesn't ask: who reads it by then is the person's own sharing.
    commit(dir, "more.md");
    const before = seen().length;
    expect((await push(dir)).outcome).toBe("ok");
    expect(seen().slice(before).some((s) => /\/access$|-shares$/.test(s.path))).toBe(false);
  }, 60_000);

  const person = { user_id: 7, direct_capabilities: ["read"] };
  it.each([
    ["public to read", "public", { access: { read_public: true, copy_public: false, copy_access: "owner" } }],
    ["public to copy", "public", { access: { read_public: false, copy_public: true, copy_access: "public" } }],
    ["shared with a person", "people", { people: { relationships: [person], standings: [] } }],
    ["standing for a person", "people", { people: { relationships: [], standings: [person] } }],
    ["shared with a team", "team", { team: { relationships: [{ org_node_id: "n_org" }] } }],
    ["in a company's Space", "company", { hostname: "acme.test" }],
    ["unreadable access", "unread", { fail: "access" }],
    ["unreadable people", "unread", { fail: "people" }],
    ["unreadable teams", "unread", { fail: "team" }],
    ["an answer in another shape", "unread", { access: {} }],
  ])("sends nothing when the new Space reads back %s", async (_, why, set) => {
    writeFileSync(join(tmp, "standing.json"), JSON.stringify(set));
    const dir = folder("notes", null);
    const answer = await push(dir);
    expect(answer, JSON.stringify(answer)).toMatchObject({ outcome: "refused", reason_code: "not_private", facts: { why, created: true, item: `repo:${MADE}` } });
    expect(answer.facts.shared).toBeUndefined();
    expect(there(MADE)).toBe("");
    expect(seen().some((s) => s.path.includes("receive-pack"))).toBe(false);
    // Trying again reads it back again: the empty Space left behind is no way round.
    expect(await push(dir)).toMatchObject({ reason_code: "not_private", facts: { why } });
    expect(there(MADE)).toBe("");
    expect(bodies()).toHaveLength(1);
  }, 60_000);

  it("keeps an origin the person already has", async () => {
    const dir = folder();
    git(dir, "remote", "add", "origin", "https://github.com/someone/research.git");
    expect((await push(dir)).outcome).toBe("ok");
    expect(git(dir, "remote", "get-url", "origin")).toBe("https://github.com/someone/research.git");
  }, 60_000);

  it("refuses a file larger than IdeaSpaces takes before anything is made, and sends one only the past holds", async () => {
    const dir = folder();
    commit(dir, "big.bin", "x".repeat(200_001));
    expect(await push(dir)).toMatchObject({ reason_code: "too_large", facts: { path: "big.bin", limit: 200_000 } });
    expect(writes()).toEqual([]);
    git(dir, "rm", "-q", "big.bin");
    git(dir, "commit", "-q", "-m", "Remove it");
    expect((await push(dir)).outcome).toBe("ok");
  }, 60_000);
});

describe("a send only adds on top", () => {
  it("is refused when IdeaSpaces has changes the folder doesn't, or the folder rewrote what was sent", async () => {
    const dir = folder();
    expect((await push(dir)).outcome).toBe("ok");
    const added = theirs("theirs.md");
    const behind = await push(dir);
    expect(behind).toMatchObject({ reason_code: "newer_there", next: { verb: "sync", request: "pull" } });
    expect(behind.said).toContain("1 change from @janis");
    commit(dir, "mine.md");
    expect(await push(dir)).toMatchObject({ reason_code: "newer_there", facts: { in_sync: "newer_both" } });
    git(dir, "commit", "-q", "--amend", "-m", "rewritten");
    expect(await push(dir)).toMatchObject({ reason_code: "newer_there" });
    expect(there()).toBe(added);
  }, 60_000);

  it("won't send anywhere but the Space that was checked", async () => {
    const dir = folder();
    expect(await push(dir, { expect: MADE })).toMatchObject({ reason_code: "other_space" });
    expect(seen()).toEqual([]);
  }, 60_000);
});

describe("conversation numbers", () => {
  const numbered = (dir: string, name: string) => commit(dir, name, name, `Add ${name}\n\nWhy it was added.\n\nConversation: 614111\nReviewed-by: Anna`);

  it("counts the whole history on a first send, and the refusal sends and makes nothing", async () => {
    const dir = folder("notes", null);
    numbered(dir, "one.md");
    numbered(dir, "two.md");
    const head = git(dir, "rev-parse", "HEAD");
    const refused = await push(dir);
    expect(refused).toMatchObject({ reason_code: "conversation_numbers", facts: { conversation_numbers: 2 } });
    expect(refused.said).toBe("2 commits you'd send carry conversation numbers from this Mac. Nothing was sent. The person chooses: send them as they are, or take the numbers out of the commits not yet on IdeaSpaces.");
    expect(writes()).toEqual([]);
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(join(dir, "_agent"))).toBe(false);
  }, 60_000);

  it("takes them out of a whole history on a first send, the identity change on top", async () => {
    const dir = folder("notes", null);
    numbered(dir, "one.md");
    numbered(dir, "two.md");
    const answer = await push(dir, { numbers: "strip" });
    expect(answer, JSON.stringify(answer)).toMatchObject({ outcome: "ok", facts: { stripped: 2, created: true } });
    expect(there(MADE)).toBe(git(dir, "rev-parse", "HEAD"));
    expect(git(served(MADE), "log", "--format=%B")).not.toMatch(/^Conversation:/m);
    expect(git(dir, "status", "--porcelain")).toBe("");
    git(dir, "fsck", "--no-dangling");
  }, 60_000);

  it("sends them as they are when the person says so, and says how many went", async () => {
    const dir = folder();
    numbered(dir, "one.md");
    const answer = await push(dir, { numbers: "send" });
    expect(answer).toMatchObject({ outcome: "ok", facts: { conversation_numbers: 1 } });
    expect(answer.said).toContain("1 change went with conversation numbers");
    expect(git(served(), "log", "--format=%B")).toContain("Conversation: 614111");
  }, 60_000);

  it("takes them out of unsent commits only, keeping trees, authors and dates, and never touches what the Space has", async () => {
    const dir = folder();
    numbered(dir, "sent.md");
    expect((await push(dir, { numbers: "send" })).outcome).toBe("ok");
    const onSpace = there();
    numbered(dir, "one.md");
    commit(dir, "plain.md");
    numbered(dir, "two.md");
    const facts = () => git(dir, "log", "--format=%T|%an|%ae|%ad|%cn|%ce|%cd", `${onSpace}..HEAD`);
    const before = facts();
    const old = git(dir, "rev-parse", "HEAD");
    expect(await push(dir)).toMatchObject({ reason_code: "conversation_numbers", facts: { conversation_numbers: 2 } });
    expect(there()).toBe(onSpace);

    const answer = await push(dir, { numbers: "strip" });
    expect(answer, JSON.stringify(answer)).toMatchObject({ outcome: "ok", facts: { stripped: 2, counts: { sent: 3 } } });
    expect(facts()).toBe(before);
    expect(there()).toBe(git(dir, "rev-parse", "HEAD"));
    expect(git(dir, "log", "--format=%B", `${onSpace}..HEAD`)).not.toMatch(/^Conversation:/m);
    expect(git(dir, "log", "-1", "--format=%B")).toBe("Add two.md\n\nWhy it was added.\n\nReviewed-by: Anna");
    expect(git(dir, "rev-parse", "HEAD~3")).toBe(onSpace);
    expect(git(dir, "log", "-1", "--format=%B", onSpace)).toContain("Conversation: 614111");
    expect(git(dir, "rev-parse", "refs/ideaspaces/before-strip")).toBe(old);
    expect(git(dir, "status", "--porcelain")).toBe("");
    git(dir, "fsck", "--no-dangling");
  }, 120_000);
});

describe("the check for sign-ins and keys", () => {
  const nothingLeft = () => { expect(writes()).toEqual([]); expect(there()).toBe(""); };

  it("stops a find, naming the file and never the key, in the newest version or an earlier one", async () => {
    const dir = folder();
    commit(dir, "setup.md", `token: ${GITHUB_KEY}`);
    const found = await push(dir);
    expect(found).toMatchObject({ reason_code: "secrets_found", next: null, facts: { path: "setup.md", in_past: false } });
    commit(dir, "setup.md", "token removed");
    const past = await push(dir);
    expect(past).toMatchObject({ reason_code: "secrets_found", facts: { path: "setup.md", in_past: true } });
    expect(JSON.stringify([found, past])).not.toContain(GITHUB_KEY);
    nothingLeft();
  }, 60_000);

  it("stops a find in a change's message, and in what a later send would add", async () => {
    const dir = folder();
    expect((await push(dir)).outcome).toBe("ok");
    const onSpace = there();
    commit(dir, "a.md", "a", `Rotate ${GITHUB_KEY}`);
    expect(await push(dir)).toMatchObject({ reason_code: "secrets_found" });
    expect(there()).toBe(onSpace);
  }, 60_000);

  it("stops when the check errors, runs out of time, is missing or answers anything but clean", async () => {
    const dir = folder();
    const why = async (options: Partial<SyncPushOptions>) => {
      const answer = await push(dir, options);
      expect(answer.reason_code).toBe("check_failed");
      return answer.facts.why;
    };
    expect(await why({ check: () => { throw new Error("broke"); } })).toBe("error");
    expect(await why({ checkDeadlineMs: 0 })).toBe("timeout");
    expect(await why({ check: null })).toBe("missing");
    expect(await why({ check: (() => ({})) as never })).toBe("error");
    expect(await why({ check: (() => undefined) as never })).toBe("error");
    expect(await why({ check: (input) => checkForKeys({ ...input, read: () => new Map() }) })).toBe("error");
    nothingLeft();
  }, 60_000);

  // Made here out of pieces: no real key, and none written whole in this file.
  const x = "Ab3dE9".repeat(10);
  const made = (...parts: string[]) => parts.join("");
  it.each([
    ["an Anthropic key", made("sk-", "ant-", "api03-", x)],
    ["an OpenAI project key", made("sk-", "proj-", x)],
    ["an OpenAI key", made("sk", "-", x.slice(0, 48))],
    ["a Slack bot token", made("xo", "xb-", "123456789012-", x.slice(0, 24))],
    ["a Slack user token", made("xo", "xp-", "123456789012-", x.slice(0, 24))],
    ["a Stripe secret key", made("sk_", "live_", x.slice(0, 24))],
    ["a Stripe restricted key", made("rk_", "live_", x.slice(0, 24))],
    ["a *_SECRET line", made("CLIENT_", "SECRET=", x.slice(0, 20))],
    ["a *_PASSWORD line", made("DB_", "PASSWORD=", "Tr0ub4dor&3")],
    ["a quoted password with a # and a bracket", made("DB_", "PASSWORD=", '"ab#c d(ef)gh"')],
    ["a *_API_KEY line", made("export SERVICE_", "API_KEY='", x.slice(0, 20), "'")],
  ])("finds %s", (_, line) => {
    expect(holdsSecret(`before\n${line}\nafter`)).toBe(true);
  });

  it("takes no word for a key where there is none", () => {
    const plain = [
      "see ask-the-human-with-a-card-before-you-post-anything-in-a-thread", "task-" + "a".repeat(48), "sk-test", made("sk_", "test_", x.slice(0, 24)),
      "SLACK_TOKEN goes here", "xo" + "xb-your-token-here", "CLIENT_SECRET=$CLIENT_SECRET", "DB_PASSWORD=<password>", "DB_PASSWORD=changeme",
      'API_KEY=os.getenv("API_KEY")', "DB_PASSWORD=short", "SECRET = 'a python constant'",
    ];
    for (const text of plain) expect(holdsSecret(text), text).toBe(false);
  });

  it("knows each kind of key, and leaves a placeholder alone", () => {
    const x = "Ab3".repeat(20);
    const keys = [
      `-----BEGIN ${"OPENSSH "}PRIVATE KEY-----`, GITHUB_KEY, `gho_${x}`, `ghs_${x}`, `github_pat_${x}`, `sk_sw_da_${x}`,
      `AKIA${"ABCD2345EFGH6789"}`, `aws_secret_access_key = ${x.slice(0, 40)}`, `AIza${x.slice(0, 35)}`,
      `OPENAI_API_KEY=${x}`, `export SLACK_TOKEN="${x}"`,
    ];
    for (const key of keys) expect(holdsSecret(`before\n${key}\nafter`), key.slice(0, 12)).toBe(true);
    for (const plain of ["API_KEY=$OPENAI_KEY", "API_KEY=<your key>", "API_KEY=your-api-key", "API_KEY=xxxxxxxxxxxx", "SORT_KEY=name", 'const CACHE_KEY = "user.profile"', "sk_sw_test", "a ghp_ token", "MAX_TOKENS=100000000"])
      expect(holdsSecret(plain), plain).toBe(false);
  });
});

describe("a push that makes a shared repository a Space (Security, msg_8fc6acd3)", () => {
  const shared = (set: unknown) => writeFileSync(join(tmp, "standing.json"), JSON.stringify(set));
  /** A repository already on IdeaSpaces, the person's alone at first, then shared as `set` says. */
  async function onIdeaSpaces(set?: unknown) {
    const dir = folder();
    expect((await push(dir)).outcome).toBe("ok");
    if (set) shared(set);
    return dir;
  }
  const people = (...ids: number[]) => ({ people: { relationships: ids.map((user_id) => ({ user_id, direct_capabilities: ["read"] })), standings: [] } });

  it("stops before sending, says who would also see the _agent/ folders, and sends nothing", async () => {
    const dir = await onIdeaSpaces({ ...people(7, 8, 1), team: { relationships: [{ org_node_id: "n_org" }] } });
    const before = there(), asked = seen().length;
    commit(dir, "home.map.md", "---\nname: Research\nsummary: Our Space.\n---\n");
    const answer = await push(dir);
    expect(answer, JSON.stringify(answer)).toMatchObject({ outcome: "refused", reason_code: "becomes_space",
      facts: { space_map: "home.map.md", shared_with: { people: 2, teams: 1 } } });
    expect(answer.said).toBe("Not sent: this adds home.map.md to research, which makes it a Space, and the 2 people and 1 team it's shared with will also see its _agent/ folders (Agreements and skills). Nothing was sent. The person decides: send it with --make-space, or keep the Map out of it.");
    expect(there()).toBe(before);
    expect(seen().slice(asked).some((s) => s.path.includes("receive-pack"))).toBe(false);
  }, 60_000);

  it("sends it with the person's yes", async () => {
    const dir = await onIdeaSpaces(people(7));
    const head = commit(dir, "home.map.md", "map");
    expect((await push(dir)).reason_code).toBe("becomes_space");
    expect(await push(dir, { makeSpace: true })).toMatchObject({ outcome: "ok" });
    expect(there()).toBe(head);
  }, 60_000);

  it("finds the Map in maps/ too, and says only what it could count", async () => {
    const dir = await onIdeaSpaces({ fail: "people", team: { relationships: [] } });
    mkdirSync(join(dir, "maps"));
    commit(dir, "maps/home.map.md", "map");
    const answer = await push(dir);
    expect(answer).toMatchObject({ reason_code: "becomes_space", facts: { space_map: "maps/home.map.md", shared_with: { teams: 0 } } });
    expect(answer.facts.shared_with?.people).toBeUndefined();
    expect(answer.said).toContain("the people and teams it's shared with will also see");
  }, 60_000);

  it("says anyone, for a public repository", async () => {
    const dir = await onIdeaSpaces({ access: { read_public: true, copy_public: false, copy_access: "owner" } });
    commit(dir, "home.map.md", "map");
    const answer = await push(dir);
    expect(answer).toMatchObject({ reason_code: "becomes_space", facts: { shared_with: { public: true } } });
    expect(answer.said).toContain("anyone who can read it, since it's public, will also see");
  }, 60_000);

  it("asks nothing and stops nothing when the repository is the person's alone, already a Space, or the push adds no Map", async () => {
    const alone = await onIdeaSpaces();
    commit(alone, "home.map.md", "map");
    expect((await push(alone)).outcome).toBe("ok");
    // Already a Space: a change to its Map is an ordinary push, whoever reads it.
    shared(people(7));
    commit(alone, "home.map.md", "map, changed");
    expect((await push(alone)).outcome).toBe("ok");
    const before = seen().length;
    commit(alone, "notes.md");
    expect((await push(alone)).outcome).toBe("ok");
    expect(seen().slice(before).some((s) => /-shares$/.test(s.path))).toBe(false);
  }, 60_000);
});
