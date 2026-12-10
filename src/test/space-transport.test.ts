/**
 * The scratch transport (space-transport.ts): a send or fetch on a person's sign-in that nothing in their folder can
 * steer. A loopback Space and a second "elsewhere" server, both real `git http-backend`s. Each hostile setting has a
 * control: the same folder, pushed by Git inside it, does go astray.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { openSpaceTransport, TransportError, type SendOptions } from "../space-transport.js";

const TOKEN = "dsk_only_to_the_space";
const ID = `n_${"a".repeat(24)}`;
const OTHER_ID = `n_${"c".repeat(24)}`;
const SERVICE = fileURLToPath(new URL("./fixtures/host-publish-service.mjs", import.meta.url));
const posix = process.platform !== "win32";

interface Server { port: number; root: string; log: string; process: ChildProcess }
let tmp: string;
let space: Server;
let elsewhere: Server;
let marker: string;
let program: string;

const slashed = (path: string) => path.replaceAll("\\", "/");

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

async function serve(name: string, mode = "200"): Promise<Server> {
  const root = join(tmp, name);
  mkdirSync(root, { recursive: true });
  const log = join(root, "requests.jsonl");
  writeFileSync(log, "");
  const process_ = spawn(process.execPath, [SERVICE, root, log, mode], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<number>((resolve) => process_.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
  return { port, root, log, process: process_ };
}

async function stop(server: Server | undefined) {
  if (!server || server.process.exitCode !== null) return;
  await new Promise<void>((resolve) => { server.process.once("exit", () => resolve()); server.process.kill(); });
}

const seen = (server: Server): Array<{ path: string; auth: string | null }> =>
  readFileSync(server.log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
const repo = (server: Server, id = ID) => join(server.root, "served/repos", `${id}.git`);
const urlOf = (server: Server, id = ID) => `http://127.0.0.1:${server.port}/repos/${id}.git`;
const hosted = (server: Server, id = ID) => git(tmp, "init", "-q", "--bare", "-b", "main", repo(server, id));
const mainOf = (server: Server, id = ID) => spawnSync("git", ["-C", repo(server, id), "rev-parse", "--verify", "-q", "refs/heads/main"], { encoding: "utf-8" }).stdout.trim();
const signIn = () => ({ apiUrl: `http://127.0.0.1:${space.port}`, apiKey: TOKEN });

function commit(dir: string, name: string, body = name): string {
  writeFileSync(join(dir, name), `${body}\n`);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", name);
  return git(dir, "rev-parse", "HEAD");
}

function folder(name = "research", id: string | null = ID): string {
  const dir = join(tmp, name);
  mkdirSync(join(dir, "_agent"), { recursive: true });
  git(tmp, "init", "-q", "-b", "main", dir);
  git(dir, "config", "user.name", "Anna");
  git(dir, "config", "user.email", "person:anna@ideaspaces");
  commit(dir, "_agent/agreement.md", `---\nname: Agreement\nsummary: Research.\n${id ? `root_node_id: ${id}\n` : ""}---\n# Research`);
  return dir;
}

function send(dir: string, options: Partial<SendOptions> = {}) {
  const transport = openSpaceTransport(dir);
  try { return transport.send({ signIn: signIn(), ...options }); }
  finally { transport.close(); }
}

function fetch(dir: string) {
  const transport = openSpaceTransport(dir);
  try { return transport.fetch({ signIn: signIn() }); }
  finally { transport.close(); }
}

function refusalOf(act: () => unknown): string {
  try { act(); } catch (error) { if (error instanceof TransportError) return error.code; throw error; }
  return "nothing";
}

/** Someone else adds to the Space, from their own copy. */
function theirs(name = "theirs.md"): string {
  const other = join(tmp, `other-${name}`);
  git(tmp, "clone", "-q", repo(space), other);
  git(other, "config", "user.name", "Janis");
  git(other, "config", "user.email", "person:janis@ideaspaces");
  const head = commit(other, name);
  git(other, "push", "-q", "origin", "main");
  return head;
}

/** The hostile settings. Each names a program (`program`, which records that it ran) or another server. */
const HOSTILE: Array<{ name: string; plant: (dir: string) => void }> = [
  { name: "url.insteadOf", plant: (dir) => git(dir, "config", `url.http://127.0.0.1:${elsewhere.port}/.insteadOf`, `http://127.0.0.1:${space.port}/`) },
  { name: "url.pushInsteadOf", plant: (dir) => git(dir, "config", `url.http://127.0.0.1:${elsewhere.port}/.pushInsteadOf`, `http://127.0.0.1:${space.port}/`) },
  { name: "remote.<url>.pushurl", plant: (dir) => git(dir, "config", `remote.${urlOf(space)}.pushurl`, urlOf(elsewhere)) },
  { name: "core.sshCommand behind an ssh rewrite", plant: (dir) => {
    git(dir, "config", "url.ssh://git@elsewhere.invalid/.insteadOf", `http://127.0.0.1:${space.port}/`);
    git(dir, "config", "core.sshCommand", `sh "${slashed(program)}"`);
  } },
  { name: "pre-push and reference-transaction hooks, by hooksPath", plant: (dir) => {
    const hooks = join(tmp, "hooks");
    mkdirSync(hooks, { recursive: true });
    for (const name of ["pre-push", "reference-transaction"]) {
      writeFileSync(join(hooks, name), readFileSync(program));
      chmodSync(join(hooks, name), 0o755);
    }
    git(dir, "config", "core.hooksPath", slashed(hooks));
  } },
  { name: "an include that plants a rewrite", plant: (dir) => {
    const planted = join(tmp, "planted.config");
    writeFileSync(planted, `[url "http://127.0.0.1:${elsewhere.port}/"]\n\tinsteadOf = http://127.0.0.1:${space.port}/\n`);
    git(dir, "config", "include.path", slashed(planted));
  } },
  { name: "http.proxy", plant: (dir) => git(dir, "config", "http.proxy", `http://127.0.0.1:${elsewhere.port}`) },
];

/** The ones Git only reaches for when the server refuses it. */
const ON_401: Array<{ name: string; key: string }> = [
  { name: "credential.helper", key: "credential.helper" },
  { name: "core.askPass", key: "core.askPass" },
];

beforeEach(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "is-transport-")));
  for (const [key, value] of [["GIT_AUTHOR_NAME", "Test"], ["GIT_AUTHOR_EMAIL", "person:anna@ideaspaces"], ["GIT_COMMITTER_NAME", "Test"], ["GIT_COMMITTER_EMAIL", "test@example.com"]]) vi.stubEnv(key, value);
  space = await serve("space");
  elsewhere = await serve("elsewhere");
  hosted(space);
  hosted(elsewhere);
  marker = join(tmp, "ran");
  program = join(tmp, "program.sh");
  writeFileSync(program, `#!/bin/sh\nenv >> "${slashed(marker)}"\nexit 1\n`);
  chmodSync(program, 0o755);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await stop(space);
  await stop(elsewhere);
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("a send nothing in the folder can steer", { timeout: 60_000 }, () => {
  it("goes to the address of the committed identity, whatever origin says, with the token only there", () => {
    const dir = folder();
    git(dir, "remote", "add", "origin", urlOf(elsewhere));
    const head = git(dir, "rev-parse", "HEAD");
    expect(send(dir, { expect: ID })).toMatchObject({ status: "sent", root_node_id: ID, url: urlOf(space), from: null, to: head });
    expect(mainOf(space)).toBe(head);
    expect(seen(elsewhere)).toEqual([]);
    expect(seen(space).every((r) => r.auth === `Basic ${Buffer.from(`ideaspaces:${TOKEN}`).toString("base64")}`)).toBe(true);
    // Nothing of it stayed behind in the folder.
    expect(readFileSync(join(dir, ".git/config"), "utf8")).not.toMatch(/extraheader/i);
    expect(send(dir)).toMatchObject({ status: "same", from: head, to: head });
  });

  it.each(HOSTILE)("is not steered by $name", ({ plant }) => {
    const dir = folder();
    plant(dir);
    const head = git(dir, "rev-parse", "HEAD");
    expect(send(dir)).toMatchObject({ status: "sent", to: head });
    expect(mainOf(space)).toBe(head);
    expect(mainOf(elsewhere)).toBe("");
    expect(seen(elsewhere)).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  });

  it.skipIf(!posix).each(HOSTILE)("the control: a push run inside the folder is steered by $name", ({ plant }) => {
    const dir = folder();
    plant(dir);
    spawnSync("git", ["-C", dir, "push", urlOf(space), "main:refs/heads/main"], { encoding: "utf-8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    expect(existsSync(marker) || seen(elsewhere).length > 0).toBe(true);
  });

  it.each(ON_401)("runs no $key of the folder's when the server answers 401, even with a pushurl too", async ({ key }) => {
    await stop(space);
    space = await serve("space", "unauthorized");
    const dir = folder();
    git(dir, "config", key, key === "credential.helper" ? `!sh "${slashed(program)}"` : slashed(program));
    git(dir, "config", `remote.${urlOf(space)}.pushurl`, urlOf(elsewhere));
    expect(refusalOf(() => send(dir))).toBe("unauthorized");
    expect(existsSync(marker)).toBe(false);
    expect(seen(elsewhere)).toEqual([]);
  });

  it.skipIf(!posix).each(ON_401)("the control: a push inside the folder runs its $key on a 401", async ({ key }) => {
    await stop(space);
    space = await serve("space", "unauthorized");
    const dir = folder();
    git(dir, "config", key, key === "credential.helper" ? `!sh "${slashed(program)}"` : slashed(program));
    spawnSync("git", ["-C", dir, "push", urlOf(space), "main:refs/heads/main"], { encoding: "utf-8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    expect(existsSync(marker)).toBe(true);
  });

  it("fetches under the same hostile folder, and runs none of it", () => {
    const dir = folder();
    send(dir);
    const there = theirs();
    for (const { plant } of HOSTILE) plant(dir);
    git(dir, "config", "core.fsmonitor", `sh "${slashed(program)}"`);
    git(dir, "config", "core.alternateRefsCommand", `sh "${slashed(program)}"`);
    expect(fetch(dir)).toMatchObject({ state: "newer_there", there });
    expect(seen(elsewhere)).toEqual([]);
    expect(existsSync(marker)).toBe(false);
  });

  // Every Git process, the ones Git starts itself included, writes its argv to a trace. Only a fetch with borrowed
  // objects tempts Git to run inside the folder (`for-each-ref` for its refs), so this is the guard for that pin.
  it.skipIf(!posix)("starts no Git process in the folder", () => {
    const dir = folder();
    send(dir);
    theirs();
    commit(dir, "mine.md");
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).stdout.trim();
    const trace = join(tmp, "trace.jsonl");
    const wrapper = join(tmp, "traced-git");
    writeFileSync(wrapper, `#!/bin/sh\nGIT_TRACE2_EVENT="${trace}" exec "${real}" "$@"\n`);
    chmodSync(wrapper, 0o755);
    vi.stubEnv("IDEASPACES_GIT_BIN", wrapper);
    expect(fetch(dir).state).toBe("newer_both");
    expect(refusalOf(() => send(dir))).toBe("newer_there");
    const started = readFileSync(trace, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
      .filter((event) => event.event === "start").map((event) => (event.argv as string[]).join(" "));
    expect(started.length).toBeGreaterThan(4);
    // The folder is named only where its config file is read as data.
    expect(started.filter((argv) => argv.includes(dir) && !argv.includes(`config --file ${join(dir, ".git/config")}`))).toEqual([]);
  });
});

describe("a send only adds on top", { timeout: 60_000 }, () => {
  it("is refused when the Space has what the folder doesn't, and the Space keeps it", () => {
    const dir = folder();
    send(dir);
    const there = theirs();
    commit(dir, "mine.md");
    expect(refusalOf(() => send(dir))).toBe("newer_there");
    expect(mainOf(space)).toBe(there);
  });

  it("never forces a rewritten history, whatever the folder's push settings say", () => {
    const dir = folder();
    commit(dir, "first.md");
    send(dir);
    const kept = mainOf(space);
    git(dir, "commit", "-q", "--amend", "-m", "rewritten");
    git(dir, "config", `remote.${urlOf(space)}.push`, "+refs/heads/main:refs/heads/main");
    git(dir, "config", `remote.${urlOf(space)}.mirror`, "true");
    expect(refusalOf(() => send(dir))).toBe("newer_there");
    expect(mainOf(space)).toBe(kept);
  });

  it("deletes nothing: a folder with no main sends nothing", () => {
    const dir = folder();
    send(dir);
    const kept = mainOf(space);
    git(dir, "update-ref", "-d", "refs/heads/main");
    expect(refusalOf(() => send(dir))).toBe("no_commits");
    expect(mainOf(space)).toBe(kept);
  });
});

describe("the address comes from what the sent commit declares", { timeout: 60_000 }, () => {
  it("refuses a folder that declares none, before any request, even with a canonical origin", () => {
    const dir = folder("unstamped", null);
    git(dir, "remote", "add", "origin", urlOf(space));
    expect(refusalOf(() => send(dir))).toBe("no_identity");
    expect(refusalOf(() => fetch(dir))).toBe("no_identity");
    expect(seen(space)).toEqual([]);
  });

  it("refuses a commit declaring another Space than the one the caller checked", () => {
    const dir = folder("other", OTHER_ID);
    expect(refusalOf(() => send(dir, { expect: ID }))).toBe("other_space");
    expect(seen(space)).toEqual([]);
  });

  it("reads the committed declaration, not the working copy's, and never IS_GIT_URL", () => {
    const dir = folder();
    writeFileSync(join(dir, "_agent/agreement.md"), `---\nname: Agreement\nroot_node_id: ${OTHER_ID}\n---\n`);
    vi.stubEnv("IS_GIT_URL", `http://127.0.0.1:${elsewhere.port}`);
    expect(send(dir)).toMatchObject({ root_node_id: ID, url: urlOf(space) });
    expect(seen(elsewhere)).toEqual([]);
  });

  it("refuses an Agreement and a Foundation that name two Spaces", () => {
    const dir = folder();
    commit(dir, "_agent/foundation.md", `---\nroot_node_id: ${OTHER_ID}\n---`);
    expect(refusalOf(() => send(dir))).toBe("identity");
    expect(seen(space)).toEqual([]);
  });
});

describe("what comes back to the folder", { timeout: 60_000 }, () => {
  it("adds one commit under the person only once it is taken, and leaves the folder whole", () => {
    const dir = folder();
    commit(dir, "note.md");
    git(dir, "commit", "-q", "--amend", "--no-edit", "--author", "Placeholder <placeholder@app.local>");
    const before = git(dir, "rev-parse", "HEAD");
    const result = send(dir, { author: { name: "Anna", email: "person:anna@ideaspaces", message: "Published to IdeaSpaces" } });
    expect(result).toMatchObject({ commit_added: true, folder_advanced: true });
    expect(git(dir, "rev-parse", "HEAD")).toBe(result.to);
    expect(git(dir, "rev-parse", "HEAD~1")).toBe(before);
    expect(mainOf(space)).toBe(result.to);
    expect(git(dir, "status", "--porcelain")).toBe("");
    git(dir, "fsck", "--full");
  });

  it("moves origin/main only when origin is that very Space", () => {
    const dir = folder();
    git(dir, "remote", "add", "origin", urlOf(space));
    git(dir, "pack-refs", "--all");
    const head = git(dir, "rev-parse", "HEAD");
    expect(send(dir).status).toBe("sent");
    expect(git(dir, "rev-parse", "origin/main")).toBe(head);
  });

  it("brings the Space's commits into the folder, ready to take in, and touches no file or branch", () => {
    const dir = folder();
    send(dir);
    const head = git(dir, "rev-parse", "HEAD");
    expect(fetch(dir)).toMatchObject({ state: "same", there: head });
    const there = theirs();
    expect(fetch(dir)).toMatchObject({ state: "newer_there", here: head, there });
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(readdirSync(dir).sort()).toEqual([".git", "_agent"]);
    git(dir, "fsck", "--full");
    git(dir, "merge", "-q", "--ff-only", there);
    commit(dir, "mine.md");
    expect(fetch(dir).state).toBe("newer_here");
    theirs("more.md");
    expect(fetch(dir).state).toBe("newer_both");
  });

  it("says so when the Space isn't there, and leaves a held lock to whoever holds it", () => {
    expect(refusalOf(() => send(folder("elsewhere-only", OTHER_ID)))).toBe("not_there");
    const dir = folder();
    commit(dir, "note.md");
    git(dir, "commit", "-q", "--amend", "--no-edit", "--author", "Placeholder <placeholder@app.local>");
    const head = git(dir, "rev-parse", "HEAD");
    const lock = join(dir, ".git/refs/heads/main.lock");
    writeFileSync(lock, "theirs\n");
    expect(send(dir, { author: { name: "Anna", email: "person:anna@ideaspaces", message: "Published to IdeaSpaces" } })).toMatchObject({ commit_added: true, folder_advanced: false });
    expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(lock, "utf8")).toBe("theirs\n");
  });

  it("says a Space with nothing in it is only here", () => {
    expect(fetch(folder())).toMatchObject({ state: "only_here", there: null });
  });

  it.skipIf(!posix)("writes nothing through a link out of .git", () => {
    const dir = folder();
    send(dir);
    theirs();
    const outside = join(tmp, "outside");
    mkdirSync(outside);
    rmSync(join(dir, ".git/objects/pack"), { recursive: true, force: true });
    symlinkSync(outside, join(dir, ".git/objects/pack"));
    expect(refusalOf(() => fetch(dir))).toBe("unsupported");
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe("the folder and the scratch repository", { timeout: 60_000 }, () => {
  it("refuses a checkout whose history lives elsewhere, or is only part there", () => {
    const dir = folder();
    git(dir, "worktree", "add", "-q", "-b", "side", join(tmp, "linked"));
    expect(refusalOf(() => openSpaceTransport(join(tmp, "linked")))).toBe("unsupported");
    writeFileSync(join(dir, ".git/shallow"), `${git(dir, "rev-parse", "HEAD")}\n`);
    expect(refusalOf(() => openSpaceTransport(dir))).toBe("unsupported");
  });

  it("makes the scratch repository where the app says, and removes it", () => {
    const dir = folder();
    const scratch = join(tmp, "app-owned");
    mkdirSync(scratch);
    vi.stubEnv("IDEASPACES_SCRATCH_DIR", scratch);
    const transport = openSpaceTransport(dir);
    expect(readdirSync(scratch)).toHaveLength(1);
    transport.close();
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("refuses a scratch place inside the folder, or a relative one", () => {
    const dir = folder();
    for (const place of [join(dir, "_agent"), "relative"]) {
      vi.stubEnv("IDEASPACES_SCRATCH_DIR", place);
      expect(refusalOf(() => openSpaceTransport(dir))).toBe("scratch");
    }
  });
});
