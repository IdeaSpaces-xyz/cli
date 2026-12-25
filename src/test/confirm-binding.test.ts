/**
 * How a folder came to be tied to its repo (`bound_by`), and what confirms a tie only the folder's own Git remote made: the repo
 * itself, asked past the folder's settings. A loopback Space served by a real `git http-backend`.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boundByOrigin, findSpaceFor, saveSpace, type HostedSpaceRecord } from "../auth/spaces.js";
import { pullCommand } from "../commands/pull.js";
import { pushCommand } from "../commands/push.js";
import { syncCommand } from "../commands/sync.js";
import { openSpaceTransport } from "../space-transport.js";

vi.mock("../auth/git-credential-helper.js", () => ({ registerGitCredentialHelper: async () => {} }));

const ID = `n_${"a".repeat(24)}`;
const KEY = "dsk_only_to_the_space";
const SERVICE = fileURLToPath(new URL("./fixtures/host-publish-service.mjs", import.meta.url));
const G = { json: true, quiet: true, yes: false, help: false };
const RECORD: HostedSpaceRecord = { repo_id: "r1", slug: "research", namespace: "anna" };

let tmp: string, api: string, bare: string, child: ChildProcess, cwd: string, out: string, stop: () => void;

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
/** A folder that declares the repo's id, with a history of its own. */
function folder(name: string, note = name): string {
  const dir = join(tmp, name);
  git(tmp, "init", "-q", "-b", "main", dir);
  git(dir, "config", "user.name", "anna"); git(dir, "config", "user.email", "person:anna@ideaspaces");
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent/agreement.md"), `---\nname: Agreement\nsummary: ${note}.\nroot_node_id: ${ID}\n---\n# ${note}\n`);
  save(dir, "note.md");
  return realpathSync(dir);
}
function save(dir: string, path: string): void {
  writeFileSync(join(dir, path), `${path}\n`); git(dir, "add", "-A"); git(dir, "commit", "-q", "-m", path);
}
/** The person's repo on IdeaSpaces, and a folder here that holds it, with its canonical origin. */
function mine(): string {
  const dir = folder("research");
  const transport = openSpaceTransport(dir);
  try { transport.send({ signIn: { apiUrl: api, apiKey: KEY } }); } finally { transport.close(); }
  track(dir);
  return dir;
}
function track(dir: string, at = bare): void {
  git(dir, "remote", "add", "origin", `${api}/repos/${ID}.git`);
  // The service wants no sign-in here, so Git reaches it as the folder's config says: at the repo itself, or somewhere else.
  git(dir, "config", `url.${at}.insteadOf`, `${api}/repos/${ID}.git`);
  git(dir, "fetch", "-q", "origin"); git(dir, "branch", "-q", "-u", "origin/main");
}
const run = async (command: typeof pullCommand, dir: string) => { process.chdir(dir); out = ""; return command.run([], {}, G); };
const how = (dir: string) => (findSpaceFor(dir) as HostedSpaceRecord | null)?.bound_by;

beforeEach(async () => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "is-bound-")));
  cwd = process.cwd();
  const root = join(tmp, "space"); mkdirSync(root); writeFileSync(join(root, "log"), "");
  child = spawn(process.execPath, [SERVICE, root, join(root, "log"), "200"], { stdio: ["ignore", "pipe", "inherit"] });
  const port = await new Promise<number>((resolve) => child.stdout!.once("data", (d) => resolve(Number(String(d).trim()))));
  api = `http://127.0.0.1:${port}`;
  bare = join(root, "served/repos", `${ID}.git`);
  git(tmp, "init", "-q", "--bare", "-b", "main", bare);
  vi.stubEnv("HOME", join(tmp, "home")); vi.stubEnv("IS_API_URL", api); vi.stubEnv("IS_API_KEY", KEY);
  const write = process.stdout.write;
  process.stdout.write = ((chunk: unknown) => { out += String(chunk); return true; }) as typeof process.stdout.write;
  stop = () => { process.stdout.write = write; };
});
afterEach(async () => {
  stop(); process.chdir(cwd); vi.unstubAllEnvs();
  await new Promise<void>((resolve) => { child.once("exit", () => resolve()); child.kill(); });
  rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("how a folder was tied", { timeout: 60_000 }, () => {
  it("sync says when only the folder's own remote ties it, until a pull confirms it", async () => {
    const dir = mine();
    saveSpace(dir, { ...RECORD, root_node_id: ID, bound_by: "origin" });
    expect(await run(syncCommand, dir)).toBe(0);
    expect(JSON.parse(out).bound_by).toBe("origin");
    out = ""; await syncCommand.run([], {}, { ...G, json: false, quiet: false });
    expect(out).toContain("Only this folder's own Git remote says it is this repo");

    expect(await run(pullCommand, dir)).toBe(0);
    expect(how(dir)).toBe("pull");
    out = ""; await syncCommand.run([], {}, { ...G, json: false, quiet: false });
    expect(out).not.toContain("Only this folder's own Git remote");
  });

  it("a push confirms it too, and so does a pull on a record from before this was noted", async () => {
    const dir = mine();
    saveSpace(dir, { ...RECORD, root_node_id: ID, bound_by: "origin" });
    save(dir, "more.md");
    expect(await run(pushCommand, dir)).toBe(0);
    expect(git(bare, "rev-parse", "main")).toBe(git(dir, "rev-parse", "HEAD"));
    expect(how(dir)).toBe("push");

    saveSpace(dir, { ...RECORD, root_node_id: ID });
    await run(pullCommand, dir);
    expect(how(dir)).toBe("pull");
    // Once is enough: the first answer stays.
    await run(pushCommand, dir);
    expect(how(dir)).toBe("pull");
  });

  it("a folder made to look like it stays unconfirmed, though its own pull and push succeed", async () => {
    mine();
    const posing = folder("posing", "someone else's");
    const elsewhere = join(tmp, "elsewhere.git"); git(tmp, "clone", "-q", "--bare", posing, elsewhere);
    track(posing, elsewhere);
    saveSpace(posing, { ...RECORD, root_node_id: ID, bound_by: "origin" });
    expect(await run(pullCommand, posing)).toBe(0);
    expect(how(posing)).toBe("origin");
    save(posing, "more.md");
    expect(await run(pushCommand, posing)).toBe(0);
    expect(git(elsewhere, "rev-parse", "main")).toBe(git(posing, "rev-parse", "HEAD"));
    expect(how(posing)).toBe("origin");
  });

  it("nothing is confirmed signed out, and a folder with no record gets none", async () => {
    const dir = mine();
    await run(pullCommand, dir);
    expect(findSpaceFor(dir)).toBeNull();
    saveSpace(dir, { ...RECORD, root_node_id: ID, bound_by: "origin" });
    vi.stubEnv("IS_API_KEY", "");
    expect(await run(pullCommand, dir)).toBe(0);
    expect(how(dir)).toBe("origin");
  });

  it("the origin never replaces a better tie to the same id, and never keeps one to another", () => {
    const now = { ...RECORD, root_node_id: ID };
    expect(boundByOrigin(now, { ...now, bound_by: "clone" }).bound_by).toBe("clone");
    expect(boundByOrigin(now, { ...now, root_node_id: `n_${"b".repeat(24)}`, bound_by: "clone" }).bound_by).toBe("origin");
    expect(boundByOrigin(now, { ...RECORD, bound_by: "clone" }).bound_by).toBe("origin");
    expect(boundByOrigin(now, null).bound_by).toBe("origin");
  });

  it("a word it doesn't know confirms nothing, and the record is still read", () => {
    const dir = folder("odd");
    saveSpace(dir, { ...RECORD, root_node_id: ID });
    const file = join(tmp, "home/.ideaspaces/spaces.json");
    const kept = JSON.parse(readFileSync(file, "utf8")) as Record<string, object>;
    for (const path of Object.keys(kept)) kept[path] = { ...kept[path], bound_by: "trust me" };
    writeFileSync(file, JSON.stringify(kept));
    expect(findSpaceFor(dir)).toEqual({ ...RECORD, root_node_id: ID });
  });
});
