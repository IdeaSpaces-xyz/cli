/**
 * `sync pull <repo>` (sync-copy.ts): make the local copy of a repo the sign-in can read, in a place that encodes no one's
 * layout, with the sign-in only in a Git call that runs in a repository made for it. A loopback Space served by a real
 * `git http-backend`, the real CLI for the end-to-end cases.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalRepoUrl } from "../repo-locator.js";
import { isRepoAddress, syncCopy } from "../sync-copy.js";
import { syncPull } from "../sync-pull.js";

const TOKEN = "dsk_only_to_the_space";
const ID = `n_${"a".repeat(24)}`;
const OTHER = `n_${"c".repeat(24)}`;
const SERVICE = fileURLToPath(new URL("./fixtures/host-publish-service.mjs", import.meta.url));
const BUNDLE = fileURLToPath(new URL("../../bundle/ideaspaces.js", import.meta.url));
const ANNA = { name: "Anna", email: "person:anna@ideaspaces" };

let tmp: string;
let cwd: string;
let server: { port: number; root: string; log: string; process: ChildProcess };

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const repo = (id = ID) => join(server.root, "served/repos", `${id}.git`);
const signIn = () => ({ apiUrl: `http://127.0.0.1:${server.port}`, apiKey: TOKEN });
const requests = () => readFileSync(server.log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { method: string; path: string; auth: string | null });
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");

/** The Space already holds a repo, put there by someone else. */
function served(files: Record<string, string>, id = ID): void {
  git(tmp, "init", "-q", "--bare", "-b", "main", repo(id));
  const bo = join(tmp, `bo-${id}`);
  git(tmp, "clone", "-q", repo(id), bo);
  git(bo, "config", "user.name", "bo");
  git(bo, "config", "user.email", "person:bo@ideaspaces");
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(bo, path)), { recursive: true });
    writeFileSync(join(bo, path), body);
  }
  git(bo, "add", "-A");
  git(bo, "commit", "-q", "-m", "first");
  git(bo, "push", "-q", "origin", "main");
}

const agreement = (id = ID) => `---\nname: Agreement\nsummary: Research.\nroot_node_id: ${id}\n---\n# Research\n`;

/** What the account lists, as `/auth/me` gives it. */
function lists(...rows: Array<Record<string, unknown>>): void {
  writeFileSync(join(server.root, "me.json"), JSON.stringify(rows));
}

const row = (extra: Record<string, unknown> = {}) => ({ repo_id: "repo_000000000001", root_node_id: ID, slug: "research-pack", name: "Research pack", actions: ["open", "copy", "clone"], ...extra });

const copy = (address: string, more: { into?: string; expect?: string } = {}) => syncCopy({ address, signIn: signIn(), cwd, ...more });

beforeEach(async () => {
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), "is-copy-")));
  cwd = join(tmp, "here");
  mkdirSync(cwd);
  const root = join(tmp, "space");
  mkdirSync(root, { recursive: true });
  const log = join(root, "requests.jsonl");
  writeFileSync(log, "");
  const child = spawn(process.execPath, [SERVICE, root, log, "200"], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<number>((resolve) => child.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
  server = { port, root, log, process: child };
});

afterEach(async () => {
  if (server.process.exitCode === null) {
    await new Promise<void>((resolve) => { server.process.once("exit", () => resolve()); server.process.kill(); });
  }
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("what names a repo", () => {
  it("is its id, repo:<id>, or a link, and never a folder", () => {
    for (const word of [ID, `repo:${ID}`, `https://ideaspaces.xyz/repos/${ID}`, `http://127.0.0.1:1/repos/${ID}`]) expect(isRepoAddress(word), word).toBe(true);
    for (const word of [undefined, ".", "research", "../n_aaaaaaaaaaaa", "thread:x_1", "n_short"]) expect(isRepoAddress(word), String(word)).toBe(false);
  });
});

describe("sync pull <repo> makes a copy", { timeout: 60_000 }, () => {
  it("puts it in a new folder named for the repo, here, and says where", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n", "CLAUDE.md": "Do this.\n" });
    lists(row());
    const answer = await copy(ID);
    const dir = join(cwd, "research-pack");
    expect(answer).toMatchObject({ outcome: "ok", request: "pull", facts: { item: `repo:${ID}`, folder: dir, counts: { sent: 0, received: 1 }, steering: ["CLAUDE.md", "_agent/agreement.md"] } });
    expect(answer.said).toContain(`Made a copy of Research pack from IdeaSpaces at ${dir}`);
    expect(answer.said).toContain("nothing was sent");
    expect(answer.said).toContain("2 files in it steer how an agent works there");
    expect(read(dir, "notes.md")).toBe("hello\n");
    expect(git(dir, "rev-parse", "HEAD")).toBe(git(repo(), "rev-parse", "refs/heads/main"));
    expect(git(dir, "status", "--porcelain")).toBe("");
    // Nothing else was made, and no layout of anyone's.
    expect(readdirSync(cwd)).toEqual(["research-pack"]);
  });

  it("is a repo the next sync pull can bring changes into, tied to IdeaSpaces with no sign-in in it", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n" });
    lists(row());
    const dir = (await copy(ID)).facts.folder!;
    const config = readFileSync(join(dir, ".git", "config"), "utf8");
    expect(config).toContain(`url = http://127.0.0.1:${server.port}/repos/${ID}.git`);
    expect(config).not.toContain(TOKEN);
    expect(config).not.toMatch(/extraHeader|credential|Authorization/i);
    expect(git(dir, "rev-parse", "origin/main")).toBe(git(dir, "rev-parse", "main"));
    // Born with no template, so no hook is there to run.
    expect(existsSync(join(dir, ".git", "hooks"))).toBe(false);
    expect(syncPull({ root: dir, signIn: signIn(), author: ANNA })).toMatchObject({ outcome: "ok", said: expect.stringContaining("had nothing for research-pack") });
  });

  it("goes where --into says, new or empty, and makes the way to it", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n" });
    lists(row());
    const empty = join(tmp, "mine", "empty");
    mkdirSync(empty, { recursive: true });
    const first = await copy(`repo:${ID}`, { into: empty });
    expect(first).toMatchObject({ outcome: "ok", facts: { folder: empty } });
    expect(read(empty, "notes.md")).toBe("hello\n");
    const next = join("deeper", "than", "that");
    const second = await copy(ID, { into: next });
    expect(second).toMatchObject({ outcome: "ok", facts: { folder: join(cwd, next) } });
    expect(existsSync(join(cwd, "research-pack"))).toBe(false);
  });

  it("takes a link, and names the folder for the id when the account doesn't list the repo", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n" });
    lists();
    const answer = await copy(canonicalRepoUrl(signIn().apiUrl, ID));
    expect(answer).toMatchObject({ outcome: "ok", facts: { folder: join(cwd, ID) } });
    expect(answer.said).toContain(`Made a copy of ${ID} from IdeaSpaces`);
  });

  it("never lets a name someone chose reach the path", async () => {
    served({ "_agent/agreement.md": agreement() });
    lists(row({ slug: "../../evil name", name: "Evil\u0007" }));
    const answer = await copy(ID);
    expect(answer.facts.folder).toBe(join(cwd, "evil-name"));
    expect(readdirSync(tmp).filter((name) => name === "evil-name")).toEqual([]);
  });

  it("gives the sign-in only to Git calls in the repository made for the call", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n" });
    lists(row());
    expect((await copy(ID)).outcome).toBe("ok");
    const sent = requests().filter((request) => request.path.startsWith("/repos/"));
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) expect(request.auth, request.path).toBe(`Basic ${Buffer.from(`ideaspaces:${TOKEN}`).toString("base64")}`);
    expect(readdirSync(tmp).filter((name) => name.startsWith("ideaspaces-send-"))).toEqual([]);
  });
});

describe("a copy that can't be made says why, and leaves nothing", { timeout: 60_000 }, () => {
  it("won't put it in a folder that has something in it, and says how to choose", async () => {
    served({ "_agent/agreement.md": agreement() });
    lists(row());
    mkdirSync(join(cwd, "research-pack"));
    writeFileSync(join(cwd, "research-pack", "mine.md"), "mine\n");
    const answer = await copy(ID);
    expect(answer).toMatchObject({ outcome: "refused", reason_code: "folder_in_the_way", next: null });
    expect(answer.said).toContain("name another folder with --into");
    expect(read(join(cwd, "research-pack"), "mine.md")).toBe("mine\n");
    expect(requests().filter((request) => request.path.startsWith("/repos/"))).toEqual([]);
    const file = join(cwd, "a-file");
    writeFileSync(file, "x");
    expect(await copy(ID, { into: file })).toMatchObject({ reason_code: "folder_in_the_way" });
  });

  it("sends a copy that is already here to the pull that brings changes in", async () => {
    served({ "_agent/agreement.md": agreement() });
    lists(row());
    const dir = (await copy(ID)).facts.folder!;
    const again = await copy(ID);
    expect(again).toMatchObject({ outcome: "refused", reason_code: "already_here", next: { verb: "sync", request: "pull", target: dir } });
    expect(again.said).toContain("is already on this computer");
  });

  it("refuses a repo that isn't on IdeaSpaces or can't be seen, and removes the folder it began", async () => {
    lists();
    const answer = await copy(OTHER);
    expect(answer).toMatchObject({ outcome: "refused", reason_code: "not_there", facts: { item: `repo:${OTHER}` } });
    expect(answer.said).toContain("can't see it");
    expect(readdirSync(cwd)).toEqual([]);
    const empty = join(cwd, "chosen");
    mkdirSync(empty);
    expect(await copy(OTHER, { into: empty })).toMatchObject({ reason_code: "not_there" });
    expect(readdirSync(empty)).toEqual([]);
  });

  it("refuses without a request to the Git service when the account's own list says it can't be copied", async () => {
    served({ "_agent/agreement.md": agreement() });
    lists(row({ actions: ["open", "copy"] }));
    const answer = await copy(ID);
    expect(answer).toMatchObject({ outcome: "refused", reason_code: "not_allowed" });
    expect(answer.said).toContain("shared to read only");
    expect(requests().filter((request) => request.path.startsWith("/repos/"))).toEqual([]);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("says nothing was saved for a repo with nothing in it", async () => {
    git(tmp, "init", "-q", "--bare", "-b", "main", repo());
    lists(row());
    expect(await copy(ID)).toMatchObject({ outcome: "refused", reason_code: "nothing_saved" });
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("refuses an address that isn't a repo's, and a repo other than the one checked, before asking anyone", async () => {
    served({ "_agent/agreement.md": agreement() });
    lists(row());
    expect(await copy("https://example.com/repos/" + ID)).toMatchObject({ outcome: "refused", reason_code: "invalid_field" });
    expect(await copy(ID, { expect: OTHER })).toMatchObject({ outcome: "refused", reason_code: "other_space" });
    expect(requests()).toEqual([]);
    expect((await copy(ID, { expect: ID })).outcome).toBe("ok");
  });

  it("keeps nothing when what came back says it is a different repo", async () => {
    served({ "_agent/agreement.md": agreement(OTHER) });
    lists(row());
    expect(await copy(ID)).toMatchObject({ outcome: "refused", reason_code: "other_space" });
    expect(readdirSync(cwd)).toEqual([]);
  });
});

// The real CLI, the app's sign-in on a real inherited pipe.
describe.skipIf(!existsSync(BUNDLE))("sync pull <repo> in the CLI (requires npm run build)", { timeout: 60_000 }, () => {
  const windows = process.platform === "win32";
  /** Records, for each Git process: whether it was handed the token (environment, arguments or descriptor 3), and where it ran. */
  function spy(): { bin: string; log: string } {
    const log = join(tmp, "git.log");
    const bin = join(tmp, "git-spy.sh");
    const basic = Buffer.from(`ideaspaces:${TOKEN}`).toString("base64");
    writeFileSync(log, "");
    writeFileSync(bin, [
      "#!/bin/sh",
      "held=no",
      `if env | grep -qF -e '${TOKEN}' -e '${basic}'; then held=env; fi`,
      `case "$*" in *'${TOKEN}'*|*'${basic}'*) held=argv ;; esac`,
      "if (: <&3) 2>/dev/null; then held=fd3; fi",
      `printf '%s\\t%s\\t%s\\n' "$held" "$(pwd -P)" "$*" >> '${log}'`,
      `exec '${execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()}' "$@"`,
      "",
    ].join("\n"));
    chmodSync(bin, 0o755);
    return { bin, log };
  }
  let spying: { bin: string; log: string } | null = null;

  async function run(args: string[], token = true) {
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: tmp, USERPROFILE: tmp, GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", IDEASPACES_AUTH: "host", IDEASPACES_SCRATCH_DIR: tmp, ...(spying ? { IDEASPACES_GIT_BIN: spying.bin } : {}) };
    const child = spawn(process.execPath, [BUNDLE, ...args, "--json", ...(token ? ["--token-fd", "3"] : [])], { cwd, env, stdio: ["ignore", "pipe", "pipe", token ? "pipe" : "ignore"] });
    let out = ""; let err = "";
    child.stdout!.on("data", (d) => { out += d; });
    child.stderr!.on("data", (d) => { err += d; });
    if (token) {
      const writer = child.stdio[3] as Socket;
      writer.end(JSON.stringify({ api_url: signIn().apiUrl, access_token: TOKEN }));
      writer.destroySoon();
    }
    const code = await new Promise<number>((done) => child.on("close", (c) => done(c ?? -1)));
    expect(out + err).not.toContain(TOKEN);
    return { code, out, err, answer: out ? JSON.parse(out) : null };
  }

  it("makes the copy, and says where", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n" });
    lists(row());
    const made = await run(["sync", "pull", ID]);
    expect(made.code, made.err + made.out).toBe(0);
    expect(made.answer).toMatchObject({ outcome: "ok", request: "pull", facts: { item: `repo:${ID}`, folder: join(cwd, "research-pack") } });
    expect(read(made.answer.facts.folder, "notes.md")).toBe("hello\n");
    const chosen = await run(["sync", "bring_in", `repo:${ID}`, "--into", join(tmp, "chosen")]);
    expect(chosen.answer.facts.folder).toBe(join(tmp, "chosen"));
    const again = await run(["sync", "pull", ID]);
    expect(again.code).toBe(1);
    expect(again.answer).toMatchObject({ reason_code: "already_here", next: { verb: "sync", request: "pull" } });
  });

  it.skipIf(windows)("gives the token to no Git process but the calls to IdeaSpaces in the repository made for it", async () => {
    served({ "_agent/agreement.md": agreement(), "notes.md": "hello\n" });
    lists(row());
    spying = spy();
    const made = await run(["sync", "pull", ID]);
    spying = null;
    expect(made.code, made.err + made.out).toBe(0);
    const runs = readFileSync(join(tmp, "git.log"), "utf8").split("\n").filter((line) => /^(no|env|argv|fd3)\t/.test(line)).map((line) => line.split("\t") as [string, string, string]);
    const holding = runs.filter(([held]) => held !== "no");
    expect(holding.length).toBeGreaterThan(1); // the spy was the Git the CLI ran
    for (const [held, at, args] of holding) {
      expect(held, args).toBe("env");
      expect(at.startsWith(join(tmp, "ideaspaces-send-")), `${at} ${args}`).toBe(true);
      expect(args.startsWith(`--git-dir=${at} `), args).toBe(true);
      expect(args).toMatch(/ (ls-remote|fetch) /);
    }
    // The ones that make the files and the folder's settings ran in the new folder, with none.
    expect(runs.some(([held, at]) => held === "no" && at === made.answer.facts.folder)).toBe(true);
  });

  it("takes --into only with a repo's address, and refuses without the app's sign-in", async () => {
    served({ "_agent/agreement.md": agreement() });
    lists(row());
    expect((await run(["sync", "pull", ".", "--into", "x"])).answer.reason_code).toBe("unexpected_field");
    expect((await run(["sync", "pull", ID, "--into"])).answer.reason_code).toBe("invalid_field");
    expect((await run(["sync", "pull", ID, "--expect", OTHER])).answer.reason_code).toBe("other_space");
    const none = await run(["sync", "pull", ID], false);
    expect(none.code).toBe(75);
    expect(readdirSync(cwd)).toEqual([]);
  });
});

describe.skipIf(!existsSync(BUNDLE))("at a terminal, signed in with login", { timeout: 60_000 }, () => {
  it("hands a repo's address to the clone that already does it, and refuses what isn't one", () => {
    const env = { PATH: process.env.PATH, HOME: tmp, USERPROFILE: tmp, GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
    const r = spawnSync(process.execPath, [BUNDLE, "sync", "pull", ID, "--into", "x"], { cwd, env, encoding: "utf8" });
    // Not logged in here: the clone's own words, and nothing made.
    expect(r.status).toBe(1);
    expect(r.stderr + r.stdout).toContain("Not logged in");
    expect(readdirSync(cwd)).toEqual([]);
    expect(execFileSync(process.execPath, [BUNDLE, "sync", "--help"], { cwd, env, encoding: "utf8" })).toContain("sync pull <repo link or id>");
  });
});
