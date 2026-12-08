import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BUNDLE = resolve("bundle/ideaspaces.js");
const TOKEN = "host-token-sync-5c1e9a";
const windows = process.platform === "win32";

// The real CLI, the app's sign-in on a real inherited pipe, a Space with commits on both sides, and an origin that
// is the fake service itself, so a fetch and an API call would both reach it.
describe.skipIf(!existsSync(BUNDLE))("sync under an app's sign-in (requires npm run build)", () => {
  let base: string;
  let work: string;
  let spy: string;
  let log: string;
  let config: string;
  let origin: string;
  const requests: string[] = [];
  const server = createServer((req, res) => { requests.push(`${req.method} ${req.url}`); res.statusCode = 500; res.end(); });

  const author = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...author }, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (cwd: string, file: string) => { writeFileSync(join(cwd, file), file); git(cwd, "add", file); git(cwd, "commit", "-m", `add ${file}`); };

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "cli-sync-host-"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const bare = join(base, "remote.git");
    work = join(base, "work");
    const other = join(base, "other");
    git(base, "init", "--bare", "--initial-branch=main", bare);
    git(base, "clone", bare, work);
    commit(work, "a.md");
    git(work, "push", "-u", "origin", "HEAD:main");
    git(base, "clone", bare, other);
    commit(other, "theirs-1.md");
    git(other, "push");
    git(work, "fetch");
    commit(other, "theirs-2.md"); // there, and not heard of here
    git(other, "push");
    commit(work, "mine.md");
    git(work, "remote", "set-url", "origin", `${origin}/repos/n_0123456789abcdef01234567.git`);
    config = join(base, "gitconfig");
    writeFileSync(config, "[core]\n\tautocrlf = false\n");
    // Stands in for Git and records, for each process: its arguments, and whether it was handed the token in its
    // environment, its arguments or the descriptor the CLI was given. It never writes the environment down.
    log = join(base, "git.log");
    spy = join(base, "git-spy.sh");
    writeFileSync(spy, [
      "#!/bin/sh",
      "held=no",
      `if env | grep -qF '${TOKEN}'; then held=env; fi`,
      `case "$*" in *'${TOKEN}'*) held=argv ;; esac`,
      "if (: <&3) 2>/dev/null; then held=fd3; fi",
      `printf '%s\\t%s\\n' "$held" "$*" >> '${log}'`,
      `exec '${windows ? "git" : execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()}' "$@"`,
      "",
    ].join("\n"));
    chmodSync(spy, 0o755);
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(base, { recursive: true, force: true });
  });

  const env = () => ({
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: base, USERPROFILE: base,
    GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", IDEASPACES_AUTH: "host",
    ...(windows ? {} : { IDEASPACES_GIT_BIN: spy }),
  });

  async function sync(args: string[], token = true) {
    const child = spawn(process.execPath, [BUNDLE, "sync", ...args, "--json", ...(token ? ["--token-fd", "3"] : [])], {
      cwd: work, env: env(), stdio: ["ignore", "pipe", "pipe", token ? "pipe" : "ignore"],
    });
    let out = ""; let err = "";
    child.stdout!.on("data", (d) => { out += d; });
    child.stderr!.on("data", (d) => { err += d; });
    if (token) (child.stdio[3] as Socket).end(JSON.stringify({ api_url: origin, access_token: TOKEN }));
    const code = await new Promise<number>((done) => child.on("close", (c) => done(c ?? -1)));
    expect(out + err).not.toContain(TOKEN);
    return { code, out, err };
  }

  const gitRuns = () => readFileSync(log, "utf8").trim().split("\n").map((line) => line.split("\t") as [string, string]);

  it("reports what this computer knows, and sends, fetches and writes nothing", async () => {
    const tracking = git(work, "rev-parse", "origin/main");
    const result = await sync([]);
    expect(result.code, result.err).toBe(0);
    const report = JSON.parse(result.out);
    expect(report).toMatchObject({ ahead: 1, behind: 1, fetched: false, incoming: null, source: null, remote: { state: "not_yet" } });
    expect(report.outgoing.paths).toEqual(["mine.md"]);
    expect(requests).toEqual([]);
    expect(git(work, "rev-parse", "origin/main")).toBe(tracking);
    expect(readFileSync(config, "utf8")).toBe("[core]\n\tautocrlf = false\n");
  }, 30_000);

  it.each(["push", "pull"])("answers `sync %s` not_yet, with nothing sent", async (word) => {
    const result = await sync([word]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out).error.state).toBe("not_yet");
    expect(requests).toEqual([]);
  }, 30_000);

  it("still refuses without the app's sign-in", async () => {
    const result = await sync([], false);
    expect(result.code).toBe(75); // host_needed (host-signal.test.ts)
    expect(result.err).toContain("IDEASPACES_AUTH=host");
    expect(requests).toEqual([]);
  }, 30_000);

  it.skipIf(windows)("starts no Git process that holds the token, and none that talks to a remote", () => {
    const runs = gitRuns();
    expect(runs.length).toBeGreaterThan(3); // the spy was the Git the CLI ran
    expect(runs.filter(([held]) => held !== "no")).toEqual([]);
    expect(runs.filter(([, args]) => /(^|\s)(fetch|pull|push|clone|ls-remote|credential)(\s|$)|config\b.*--global/.test(args))).toEqual([]);
  });

  it.skipIf(windows)("would see a Git process that did hold it", () => {
    execFileSync(spy, ["--version"], { env: { PATH: process.env.PATH, SOMETHING: TOKEN }, stdio: "ignore" });
    expect(gitRuns().at(-1)![0]).toBe("env");
  });
});
