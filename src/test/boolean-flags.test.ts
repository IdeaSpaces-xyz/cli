import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { entries } from "../agent-tools/data.js";
import type { Entry } from "../agent-tools/types.js";
import { parseArgs, parseBool, readBoolean } from "../argv.js";
import { booleanFlags, readBooleanFlags } from "../boolean-flags.js";

const NO = ["off", "false", "no", "0", "OFF", "False"];
const YES = ["on", "true", "yes", "1", "ON", "True"];
const OTHER = ["maybe", "nope", "", "2", "./some/path"];
/** Read by the parser itself, for every command. */
const GLOBAL = ["json", "quiet", "yes", "help"] as const;

/** Every yes-or-no flag of every command, as the catalog declares them: a new one is covered the day it is added. */
const FLAGS = (entries as readonly Entry[])
  .filter((entry) => entry.owner === "cli" && entry.status === "active" && entry.cli)
  .flatMap((entry) => [...booleanFlags(entry)].filter((flag) => !(GLOBAL as readonly string[]).includes(flag))
    .map((flag) => [entry.cli!.argv.join(" "), flag] as const));

function read(argv: string[]) {
  const parsed = parseArgs(argv);
  readBooleanFlags(parsed.command!, parsed.args, parsed.flags);
  return parsed;
}

describe("the one rule", () => {
  it("reads four words each way, whatever their case, and nothing else", () => {
    for (const word of YES) expect(readBoolean(word), word).toBe(true);
    for (const word of NO) expect(readBoolean(word), word).toBe(false);
    for (const word of OTHER) expect(readBoolean(word), word).toBeNull();
    expect(() => parseBool("maybe", true, "stage")).toThrow("--stage takes yes or no");
  });

  it("covers the flags that destroy, overwrite or give", () => {
    const names = FLAGS.map(([command, flag]) => `${command} --${flag}`);
    for (const must of ["forget --delete", "write --force", "commit --all", "create --shared", "push --dry-run", "share person --history", "post --closed"]) {
      expect(names).toContain(must);
    }
  });
});

describe.each(FLAGS)("%s --%s", (command, flag) => {
  const argv = command.split(" ");

  it("reads a word for no as no, in both spellings", () => {
    for (const word of NO) for (const tail of [[`--${flag}`, word], [`--${flag}=${word}`]]) {
      const { flags, args } = read([...argv, ...tail]);
      expect(flags[flag] === undefined || flags[flag] === false, tail.join(" ")).toBe(true);
      expect(args, tail.join(" ")).toEqual(argv.slice(1)); // the word was the flag's, not an argument
    }
  });

  it("reads a word for yes, and the flag alone, as yes", () => {
    for (const tail of [...YES.flatMap((word) => [[`--${flag}`, word], [`--${flag}=${word}`]]), [`--${flag}`]]) {
      expect(read([...argv, ...tail]).flags[flag], tail.join(" ")).toBe(true);
    }
  });

  it("refuses any other value", () => {
    for (const word of OTHER) {
      expect(() => read([...argv, `--${flag}=${word}`]), word).toThrow(`--${flag} takes yes or no`);
    }
  });
});

describe.each(GLOBAL)("--%s, on every command", (flag) => {
  it("reads both words, in both spellings, and refuses another after =", () => {
    for (const [words, value] of [[NO, false], [YES, true]] as const) {
      for (const word of words) for (const tail of [[`--${flag}`, word], [`--${flag}=${word}`]]) {
        const parsed = parseArgs(["publish", ...tail]);
        expect(parsed.global[flag], tail.join(" ")).toBe(value);
        expect(parsed.args).toEqual([]);
      }
    }
    expect(parseArgs(["publish", `--${flag}`]).global[flag]).toBe(true);
    expect(() => parseArgs(["publish", `--${flag}=maybe`])).toThrow(`--${flag} takes yes or no`);
  });
});

// The real CLI, on folders made for the test and removed after it.
const BUNDLE = resolve("bundle/ideaspaces.js");
describe.skipIf(!existsSync(BUNDLE))("what a no leaves alone (requires npm run build)", () => {
  let base: string;
  let home: string;
  let origin: string;
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ username: "owner", repos: [{ repo_id: "repo_abc", root_node_id: "n_0123456789abcdef01234567" }] }));
  });

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "cli-boolean-"));
    home = join(base, "home");
    mkdirSync(home);
    writeFileSync(join(home, "gitconfig"), "[user]\n\tname = Test\n\temail = test@example.test\n[core]\n\tautocrlf = false\n");
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(base, { recursive: true, force: true });
  });
  beforeEach(() => { requests.length = 0; });

  const env = () => ({ PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    GIT_CONFIG_GLOBAL: join(home, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", IS_API_KEY: "test-key", IS_API_URL: origin, IS_WEB_URL: origin });
  async function cli(cwd: string, ...args: string[]) {
    const child = spawn(process.execPath, [BUNDLE, ...args], { cwd, env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const code = await new Promise<number>((done) => child.on("close", (c) => done(c ?? -1)));
    return { code, out, err };
  }
  const folder = (name: string) => {
    const dir = mkdtempSync(join(base, `${name}-`));
    writeFileSync(join(dir, "keep.md"), "kept\n");
    return dir;
  };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: env(), encoding: "utf8" }).trim();
  const repo = (name: string) => {
    const dir = folder(name);
    git(dir, "init", "--initial-branch=main");
    git(dir, "add", "keep.md");
    git(dir, "commit", "-m", "first");
    return dir;
  };

  it.each(["--delete false", "--delete no", "--delete off", "--delete 0", "--delete=false"])("forget <folder> %s deletes nothing", async (tail) => {
    const dir = folder("forget");
    await cli(base, "forget", dir, ...tail.split(" "));
    expect(readFileSync(join(dir, "keep.md"), "utf8")).toBe("kept\n");
  }, 30_000);

  it("forget with another word does nothing at all, and --delete still deletes", async () => {
    const dir = folder("forget");
    const refused = await cli(base, "forget", dir, "--delete", "maybe");
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("Nothing was done");
    expect(existsSync(join(dir, "keep.md"))).toBe(true);
    expect((await cli(base, "forget", dir, "--delete")).code).toBe(0);
    expect(existsSync(dir)).toBe(false);
  }, 30_000);

  it("write --force false doesn't overwrite", async () => {
    const dir = repo("write");
    for (const tail of [["--force", "false"], ["--force=no"], ["--force", "maybe"]]) {
      const result = await cli(dir, "write", "keep.md", "--content", "# replaced", ...tail);
      expect(result.code, tail.join(" ")).not.toBe(0);
      expect(readFileSync(join(dir, "keep.md"), "utf8")).toBe("kept\n");
    }
    const forced = await cli(dir, "write", "keep.md", "--content", "# replaced", "--force");
    expect(forced.code, forced.err).toBe(0);
    expect(readFileSync(join(dir, "keep.md"), "utf8")).toContain("# replaced");
  }, 60_000);

  it("commit --all false commits nothing", async () => {
    const dir = repo("commit");
    writeFileSync(join(dir, "staged.md"), "staged\n");
    git(dir, "add", "staged.md");
    const head = git(dir, "rev-parse", "HEAD");
    for (const tail of [["--all", "false"], ["--all=0"], ["--all", "maybe"]]) {
      expect((await cli(dir, "commit", "-m", "x", ...tail)).code, tail.join(" ")).not.toBe(0);
      expect(git(dir, "rev-parse", "HEAD")).toBe(head);
    }
    const all = await cli(dir, "commit", "-m", "x", "--all");
    expect(all.code, all.err).toBe(0);
    expect(git(dir, "rev-parse", "HEAD")).not.toBe(head);
  }, 60_000);

  it("create --shared off plans what no flag plans, not what --shared does", async () => {
    const dir = folder("create");
    writeFileSync(join(dir, "package.json"), "{}\n");
    const plan = async (...tail: string[]) => (await cli(dir, "create", "--json", ...tail)).out;
    const plain = await plan();
    expect(plain).not.toBe("");
    for (const tail of [["--shared", "off"], ["--shared=false"]]) expect(await plan(...tail), tail.join(" ")).toBe(plain);
    expect(await plan("--shared")).not.toBe(plain);
    expect(existsSync(join(dir, "_agent"))).toBe(false);
  }, 60_000);

  it("--yes no is no: share visibility public only shows its plan", async () => {
    const link = `${origin}/repos/n_0123456789abcdef01234567`;
    for (const tail of [["--yes", "no"], ["--yes", "false"], ["--yes=0"]]) {
      const result = await cli(base, "share", "visibility", "public", "--repo", link, "--json", ...tail);
      expect(JSON.parse(result.out), tail.join(" ")).toMatchObject({ applied: false });
    }
    const refused = await cli(base, "share", "visibility", "public", "--repo", link, "--yes=maybe");
    expect(refused.code).toBe(1);
    expect(requests.filter((line) => !line.startsWith("GET "))).toEqual([]);
  }, 60_000);
});
