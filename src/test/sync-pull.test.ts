/**
 * `sync pull` (sync-pull.ts): bring in what is new on IdeaSpaces without losing anything on either side, and without a
 * secret anywhere near a Git process that runs in the folder. A loopback Space served by a real `git http-backend`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openSpaceTransport } from "../space-transport.js";
import { steersASession, syncPull, type SyncPullAnswer } from "../sync-pull.js";

const TOKEN = "dsk_only_to_the_space";
const BASIC = Buffer.from(`ideaspaces:${TOKEN}`).toString("base64");
const ID = `n_${"a".repeat(24)}`;
const SERVICE = fileURLToPath(new URL("./fixtures/host-publish-service.mjs", import.meta.url));
const posix = process.platform !== "win32";
const ANNA = { name: "Anna", email: "person:anna@ideaspaces" };
const LINES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

let tmp: string;
let server: { port: number; root: string; log: string; process: ChildProcess };

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

const repo = () => join(server.root, "served/repos", `${ID}.git`);
const spaceMain = () => git(repo(), "rev-parse", "refs/heads/main");
const requests = () => readFileSync(server.log, "utf8").split("\n").filter(Boolean).length;
const signIn = () => ({ apiUrl: `http://127.0.0.1:${server.port}`, apiKey: TOKEN });
const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
const head = (dir: string) => git(dir, "rev-parse", "refs/heads/main");
const parents = (dir: string) => git(dir, "log", "-1", "--format=%P", "refs/heads/main").split(" ");

function write(dir: string, path: string, body: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), body);
}

function save(dir: string, files: Record<string, string | null>): string {
  for (const [path, body] of Object.entries(files)) {
    if (body === null) rmSync(join(dir, path), { recursive: true, force: true });
    else write(dir, path, body);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", Object.keys(files).join(" "));
  return head(dir);
}

function signAs(dir: string, who: string): void {
  git(dir, "config", "user.name", who);
  git(dir, "config", "user.email", `person:${who}@ideaspaces`);
}

function send(dir: string) {
  const transport = openSpaceTransport(dir);
  try { return transport.send({ signIn: signIn() }); }
  finally { transport.close(); }
}

/** The person's folder, already on the Space with `files` in it. */
function folder(files: Record<string, string> = {}): string {
  const dir = join(tmp, "research");
  git(tmp, "init", "-q", "-b", "main", dir);
  signAs(dir, "anna");
  save(dir, { "_agent/agreement.md": `---\nname: Agreement\nsummary: Research.\nroot_node_id: ${ID}\n---\n# Research\n`, ...files });
  send(dir);
  return dir;
}

/** Someone else, Bo, changes the Space from a copy of their own. */
function theirs(files: Record<string, string | null>): string {
  const other = join(tmp, "bo");
  if (!existsSync(other)) {
    git(tmp, "clone", "-q", repo(), other);
    signAs(other, "bo");
  } else git(other, "pull", "-q", "--ff-only");
  const id = save(other, files);
  git(other, "push", "-q", "origin", "main");
  return id;
}

const pull = (dir: string): SyncPullAnswer => syncPull({ root: dir, signIn: signIn(), author: ANNA });

const doc = (change: Record<number, string> = {}) => LINES.map((line, i) => change[i] ?? line).join("\n") + "\n";

/** `sync_never_overwrites`: each content the person had is still on disk or in the folder's history. */
function nothingLost(dir: string, had: Record<string, string>): void {
  const history = git(dir, "rev-list", "--objects", "refs/heads/main");
  for (const [path, body] of Object.entries(had)) {
    const onDisk = existsSync(join(dir, path)) && read(dir, path) === body;
    const blob = spawnSync("git", ["-C", dir, "hash-object", "--stdin"], { input: body, encoding: "utf-8" }).stdout.trim();
    expect(onDisk || history.includes(blob), path).toBe(true);
  }
}

beforeEach(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "is-pull-")));
  const root = join(tmp, "space");
  mkdirSync(root, { recursive: true });
  const log = join(root, "requests.jsonl");
  writeFileSync(log, "");
  const child = spawn(process.execPath, [SERVICE, root, log, "200"], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<number>((resolve) => child.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
  server = { port, root, log, process: child };
  git(tmp, "init", "-q", "--bare", "-b", "main", repo());
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (server.process.exitCode === null) {
    await new Promise<void>((resolve) => { server.process.once("exit", () => resolve()); server.process.kill(); });
  }
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("sync pull brings in what is new", { timeout: 60_000 }, () => {
  it("says there is nothing when the two are the same, or only this computer is ahead", () => {
    const dir = folder();
    expect(pull(dir)).toMatchObject({ outcome: "ok", said: "IdeaSpaces had nothing for research that this computer didn't." });
    const mine = save(dir, { "mine.md": "mine\n" });
    const space = spaceMain();
    expect(pull(dir)).toMatchObject({ outcome: "ok", facts: { counts: { sent: 0, received: 0 }, changes: [] } });
    expect(head(dir)).toBe(mine);
    expect(spaceMain()).toBe(space);
  });

  it("takes the Space's commits as they are when only it moved, and names what steers a session", () => {
    const dir = folder();
    const there = theirs({ "note.md": "theirs\n", "CLAUDE.md": "Do this.\n", ".claude/settings.json": "{}\n" });
    const answer = pull(dir);
    expect(answer).toMatchObject({ outcome: "ok", facts: { item: `repo:${ID}`, counts: { sent: 0, received: 1, not_in_history: 0 } } });
    expect(answer.facts.changes).toContainEqual({ path: "note.md", where: "there", who: "@bo" });
    expect(answer.facts.steering).toEqual([".claude/settings.json", "CLAUDE.md"]);
    expect(answer.said).toContain("Brought 1 change from @bo on IdeaSpaces");
    expect(answer.said).toContain("2 files that changed steer how an agent works here");
    expect(head(dir)).toBe(there);
    expect(read(dir, "note.md")).toBe("theirs\n");
  });

  it("joins changes that don't overlap as one change under the person, ready to send", () => {
    const dir = folder({ "doc.md": doc() });
    const there = theirs({ "doc.md": doc({ 8: "NINE" }), "theirs.md": "theirs\n" });
    const mine = save(dir, { "doc.md": doc({ 0: "ONE" }), "mine.md": "mine\n" });
    const answer = pull(dir);
    expect(answer.outcome).toBe("ok");
    expect(answer.facts.changes).toContainEqual({ path: "doc.md", where: "both", who: "@bo" });
    expect(answer.said).toContain("1 file changed in both places was joined");
    expect(read(dir, "doc.md")).toBe(doc({ 0: "ONE", 8: "NINE" }));
    expect(parents(dir)).toEqual([mine, there]);
    expect(git(dir, "log", "-1", "--format=%an|%ae|%B", "refs/heads/main")).toBe("Anna|person:anna@ideaspaces|Brought in from IdeaSpaces");
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(spaceMain()).toBe(there);
    expect(send(dir).status).toBe("sent");
  });
});

describe("where changes overlap, both versions are kept", { timeout: 60_000 }, () => {
  function overlapped() {
    const dir = folder({ "doc.md": doc() });
    const there = theirs({ "doc.md": doc({ 4: "theirs" }), "theirs.md": "theirs\n" });
    const mine = save(dir, { "doc.md": doc({ 4: "mine" }) });
    return { dir, there, mine, answer: pull(dir) };
  }

  it("leaves the person's file as it was, takes the rest, and writes no marker", () => {
    const { dir, there, mine, answer } = overlapped();
    expect(answer.outcome).toBe("ok");
    expect(answer.facts.changes).toContainEqual({ path: "doc.md", where: "both", who: "@bo", to_choose: true });
    expect(read(dir, "doc.md")).toBe(doc({ 4: "mine" }));
    expect(read(dir, "theirs.md")).toBe("theirs\n");
    expect(readFileSync(join(answer.facts.versions!.there, "doc.md"), "utf8")).toBe(doc({ 4: "theirs" }));
    expect(readFileSync(join(answer.facts.versions!.before, "doc.md"), "utf8")).toBe(doc());
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(parents(dir)).toEqual([mine]);
    expect(spaceMain()).toBe(there);
    // The join isn't finished, so nothing replaces what is on the Space.
    expect(() => send(dir)).toThrow(/Bring them in first/);
  });

  it("finishes on the next pull with the file as it stands here, and says so", () => {
    const { dir, there } = overlapped();
    const settled = save(dir, { "doc.md": doc({ 4: "both of ours" }) });
    const answer = pull(dir);
    expect(answer.outcome).toBe("ok");
    expect(answer.facts.kept_here).toEqual(["doc.md"]);
    expect(answer.facts.changes.some((change) => change.to_choose)).toBe(false);
    expect(read(dir, "doc.md")).toBe(doc({ 4: "both of ours" }));
    expect(parents(dir)).toEqual([settled, there]);
    expect(existsSync(join(dir, ".git/ideaspaces/join.json"))).toBe(false);
    expect(send(dir).status).toBe("sent");
  });

  it("asks again when the Space changed that file since it was shown", () => {
    const { dir } = overlapped();
    theirs({ "doc.md": doc({ 4: "theirs again" }) });
    const answer = pull(dir);
    expect(answer.facts.changes).toContainEqual({ path: "doc.md", where: "both", who: "@bo", to_choose: true });
    expect(answer.facts.kept_here).toBeUndefined();
    expect(read(dir, "doc.md")).toBe(doc({ 4: "mine" }));
    expect(readFileSync(join(answer.facts.versions!.there, "doc.md"), "utf8")).toBe(doc({ 4: "theirs again" }));
  });

  it("doesn't ask about what an earlier pull already took in", () => {
    const { dir } = overlapped();
    theirs({ "theirs.md": "theirs, later\n" });
    const answer = pull(dir);
    expect(answer.facts.changes.filter((change) => change.to_choose)).toEqual([]);
    expect(read(dir, "theirs.md")).toBe("theirs, later\n");
    expect(read(dir, "doc.md")).toBe(doc({ 4: "mine" }));
  });

  it.each([
    ["the Space removed what was changed here", { "doc.md": null }, { "doc.md": "mine\n" }],
    ["the Space changed what was removed here", { "doc.md": "theirs\n" }, { "doc.md": null }],
    ["both added the same name", { "new.md": "theirs\n" }, { "new.md": "mine\n" }],
    ["the Space has a folder where the person has a file", { "area/x.md": "theirs\n" }, { area: "mine\n" }],
    ["the Space has a file where the person has a folder", { area: "theirs\n" }, { "area/x.md": "mine\n" }],
  ] as Array<[string, Record<string, string | null>, Record<string, string | null>]>)("sync_never_overwrites: %s", (_case, space, here) => {
    const dir = folder({ "doc.md": "base\n" });
    const there = theirs(space);
    save(dir, here);
    const had = Object.fromEntries(Object.entries(here).filter((entry): entry is [string, string] => entry[1] !== null));
    const answer = pull(dir);
    expect(answer.outcome).toBe("ok");
    expect(answer.facts.changes.some((change) => change.to_choose)).toBe(true);
    for (const [path, body] of Object.entries(here)) {
      if (body === null) expect(existsSync(join(dir, path)), path).toBe(false);
      else expect(read(dir, path), path).toBe(body);
    }
    nothingLost(dir, had);
    expect(spaceMain()).toBe(there);
  });
});

describe("a file not saved is never written over", { timeout: 60_000 }, () => {
  it("refuses only when a change touches it", () => {
    const dir = folder({ "doc.md": "base\n", "other.md": "base\n" });
    theirs({ "doc.md": "theirs\n" });
    const before = head(dir);
    write(dir, "doc.md", "not saved\n");
    expect(pull(dir)).toMatchObject({ outcome: "refused", reason_code: "not_saved", next: { verb: "write", history: true }, facts: { unsaved: 1 } });
    expect(read(dir, "doc.md")).toBe("not saved\n");
    expect(head(dir)).toBe(before);

    git(dir, "checkout", "-q", "--", "doc.md");
    write(dir, "other.md", "not saved\n");
    write(dir, "loose.md", "loose\n");
    expect(pull(dir)).toMatchObject({ outcome: "ok", facts: { counts: { not_in_history: 2 } } });
    expect(read(dir, "doc.md")).toBe("theirs\n");
    expect(read(dir, "other.md")).toBe("not saved\n");
    expect(read(dir, "loose.md")).toBe("loose\n");
  });

  it.each([["one Git doesn't know yet", false], ["one Git ignores", true]])("keeps a file of the same name: %s", (_case, ignored) => {
    const dir = folder();
    theirs({ "local.env": "theirs\n" });
    if (ignored) write(dir, ".git/info/exclude", "local.env\n");
    write(dir, "local.env", "mine\n");
    const before = head(dir);
    expect(pull(dir)).toMatchObject({ outcome: "refused", reason_code: "not_saved" });
    expect(read(dir, "local.env")).toBe("mine\n");
    expect(head(dir)).toBe(before);
  });

  it("is not changed by settings that would stash, squash or move the work elsewhere", () => {
    const dir = folder({ "doc.md": "base\n" });
    const there = theirs({ "theirs.md": "theirs\n" });
    const elsewhere = join(tmp, "elsewhere");
    mkdirSync(elsewhere);
    git(dir, "config", "merge.autoStash", "true");
    git(dir, "config", "branch.main.mergeOptions", "--squash -s ours");
    git(dir, "config", "core.worktree", elsewhere.replaceAll("\\", "/"));
    expect(pull(dir).outcome).toBe("ok");
    expect(head(dir)).toBe(there);
    expect(read(dir, "theirs.md")).toBe("theirs\n");
    expect(existsSync(join(elsewhere, "theirs.md"))).toBe(false);
  });
});

describe("nothing secret is where the folder's own programs run", { timeout: 60_000 }, () => {
  const CANARIES = [
    "IDEA_EXPLORER_GITHUB_TOKEN", "IDEA_EXPLORER_DOOR", "IDEA_EXPLORER_DOOR_KEY_FILE", "IDEA_EXPLORER_IDEASPACES_TOKEN",
    "IDEA_EXPLORER_ANYTHING", "IS_API_KEY", "IDEASPACES_AGENT", "GIT_ASKPASS", "SSH_AUTH_SOCK", "SOME_OTHER_TOKEN",
  ];

  /** A post-merge hook that writes down its environment, whether descriptor 3 is open, and the helper in force. */
  function listen(dir: string): string {
    const out = join(tmp, "hook-saw");
    const hook = join(dir, ".git/hooks/post-merge");
    write(dir, ".git/hooks/post-merge", `#!/bin/sh\nenv > "${out}"\nif ( : <&3 ) 2>/dev/null; then echo "descriptor-3-open" >> "${out}"; fi\necho "helper=$(git config --get-all credential.helper | tail -n 1)" >> "${out}"\n`);
    chmodSync(hook, 0o755);
    return out;
  }

  it.skipIf(!posix)("a post-merge hook sees no sign-in, door, helper or token", () => {
    const dir = folder();
    theirs({ "theirs.md": "theirs\n" });
    git(dir, "config", "credential.helper", "!echo password=canary-helper");
    const out = listen(dir);
    for (const name of CANARIES) vi.stubEnv(name, `canary-${name}`);
    expect(pull(dir).outcome).toBe("ok");
    const saw = readFileSync(out, "utf8");
    for (const name of CANARIES) expect(saw).not.toContain(`${name}=`);
    expect(saw).not.toContain("canary-");
    expect(saw).not.toContain(TOKEN);
    expect(saw).not.toContain(BASIC);
    expect(saw).not.toMatch(/extraheader/i);
    expect(saw).not.toContain("descriptor-3-open");
    expect(saw).toMatch(/^helper=$/m);
  });

  it.skipIf(!posix)("the control: a merge run with this process's environment does hand it to the hook", () => {
    const dir = folder();
    const there = theirs({ "theirs.md": "theirs\n" });
    git(dir, "fetch", "-q", repo(), "main");
    const out = listen(dir);
    vi.stubEnv("IDEA_EXPLORER_GITHUB_TOKEN", "canary-control");
    git(dir, "merge", "-q", "--ff-only", there);
    expect(readFileSync(out, "utf8")).toContain("canary-control");
  });

  /** A Git that notes, for each call, whether the sign-in was in its environment. */
  function noting(script: string): void {
    const real = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).stdout.trim();
    const wrapper = join(tmp, "wrapped-git");
    writeFileSync(wrapper, `#!/bin/sh\n${script}\nexec "${real}" "$@"\n`);
    chmodSync(wrapper, 0o755);
    vi.stubEnv("IDEASPACES_GIT_BIN", wrapper);
  }

  it.skipIf(!posix)("no Git process in the folder ever has the sign-in", () => {
    const dir = folder({ "doc.md": doc() });
    theirs({ "doc.md": doc({ 4: "theirs" }), "theirs.md": "theirs\n" });
    save(dir, { "doc.md": doc({ 4: "mine" }) });
    const log = join(tmp, "calls");
    noting(`if env | grep -q "${BASIC}"; then echo "token $*" >> "${log}"; else echo "none $*" >> "${log}"; fi`);
    expect(pull(dir).outcome).toBe("ok");
    expect(pull(dir).outcome).toBe("ok");
    const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
    const withToken = calls.filter((call) => call.startsWith("token "));
    expect(withToken.length).toBeGreaterThan(0);
    expect(withToken.filter((call) => !call.includes("ideaspaces-send-") || call.includes("--work-tree"))).toEqual([]);
    expect(calls.some((call) => call.startsWith("none ") && call.includes("--work-tree") && call.includes("merge --ff-only"))).toBe(true);
  });

  it.skipIf(!posix)("an older Git is refused in one sentence, before anything is asked of the Space", () => {
    const dir = folder();
    theirs({ "theirs.md": "theirs\n" });
    const asked = requests();
    noting(`if [ "$1" = "--version" ]; then echo "git version 2.37.1"; exit 0; fi`);
    expect(pull(dir)).toMatchObject({ outcome: "refused", reason_code: "git_too_old" });
    expect(requests()).toBe(asked);
  });
});

describe("the files that steer a session", () => {
  it.each(["_agent/agreement.md", "area/_agent/skills/x.md", "CLAUDE.md", "area/claude.md", ".claude/hooks/a.sh", ".mcp.json", "AGENTS.md", "skills-here/SKILL.md"])("%s is one", (path) => {
    expect(steersASession(path)).toBe(true);
  });
  it.each(["note.md", "agent/agreement.md", "docs/skills.md"])("%s is not", (path) => {
    expect(steersASession(path)).toBe(false);
  });
});
