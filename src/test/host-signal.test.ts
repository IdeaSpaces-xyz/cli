import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const BUNDLE = resolve("bundle/ideaspaces.js");
const TOKEN = "host-token-signal-9d2f4a";
const THREAD = "x_0123456789abcdef0123456789abcdef";
const REPO = "n_0123456789abcdef01234567";
const NEEDED = '{"schema":"ideaspaces.host.needed.v1"}';
const REFUSED = '{"schema":"ideaspaces.host.signin_refused.v1"}';

// The real CLI as an app runs it, because the signal is the process's exit and its last stderr line.
describe.skipIf(!existsSync(BUNDLE))("what the CLI tells the app about its sign-in (requires npm run build)", () => {
  let home: string;
  let origin: string;
  let answer: { status: number; body: string };
  const requests: string[] = [];
  const server = createServer((req, res) => { requests.push(`${req.method} ${req.url}`); res.writeHead(answer.status, { "Content-Type": "application/json" }); res.end(answer.body); });

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "cli-host-signal-"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await new Promise((done) => server.close(done));
    rmSync(home, { recursive: true, force: true });
  });
  beforeEach(() => { requests.length = 0; answer = { status: 401, body: '{"detail":"no"}' }; });

  async function cli(args: string[], { token = true, host = true } = {}) {
    const child = spawn(process.execPath, [BUNDLE, ...args, ...(token ? ["--token-fd", "3"] : [])], {
      cwd: home,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home, IS_API_URL: origin, IS_WEB_URL: origin, ...(host ? { IDEASPACES_AUTH: "host" } : { IS_API_KEY: TOKEN }) },
      stdio: ["ignore", "pipe", "pipe", token ? "pipe" : "ignore"],
    });
    let out = ""; let err = "";
    child.stdout!.on("data", (d) => { out += d; });
    child.stderr!.on("data", (d) => { err += d; });
    if (token) (child.stdio[3] as Socket).end(JSON.stringify({ api_url: origin, access_token: TOKEN }));
    const code = await new Promise<number>((done) => child.on("close", (c) => done(c ?? -1)));
    expect(out + err).not.toContain(TOKEN);
    return { code, out, err, last: err.trimEnd().split("\n").at(-1) };
  }

  const REMOTE: string[][] = [
    ["whoami"],
    ["vaults", "--json"],
    ["repos"],
    ["threads", "open", THREAD],
    ["post", THREAD, "--reply-to", "msg_a", "--message", "Hello"],
    ["share", "list", "--repo", "REPO"],
    ["request", "list"],
  ];
  const at = (args: string[]) => args.map((a) => (a === "REPO" ? `${origin}/repos/${REPO}` : a));

  it.each(REMOTE)("exits 75 and sends nothing when it needs the service and got no sign-in: %s %s", async (...args) => {
    const result = await cli(at(args.filter((a): a is string => typeof a === "string")), { token: false });
    expect([result.code, result.last], result.err).toEqual([75, NEEDED]);
    expect(requests).toEqual([]);
  }, 30_000);

  it.each(REMOTE)("exits 79 when the service answers 401 to the app's token: %s %s", async (...args) => {
    const result = await cli(at(args.filter((a): a is string => typeof a === "string")));
    expect(requests.length).toBeGreaterThan(0);
    expect([result.code, result.last], result.err).toEqual([79, REFUSED]);
  }, 30_000);

  it.each([403, 404, 500])("takes no words for a refused sign-in: a %i that says 401 and expired", async (status) => {
    answer = { status, body: '{"detail":"Session expired (401)","state":"expired"}' };
    const result = await cli(["threads", "open", THREAD]);
    expect(result.code).toBe(1);
    expect(result.err).not.toContain("ideaspaces.host.");
  }, 30_000);

  it("says nothing for the app's own sign-in commands, a local command, or a terminal", async () => {
    for (const args of [["login"], ["logout"]]) {
      const refused = await cli(args, { token: false });
      expect(refused.code, args[0]).not.toBe(75);
      expect(refused.err, args[0]).not.toContain("ideaspaces.host.");
    }
    const local = await cli(["capabilities", "--json"], { token: false });
    expect(local.code).toBe(0);
    expect(local.err).not.toContain("ideaspaces.host.");
    // At a terminal a 401 is the person's own sign-in, in words as before.
    const terminal = await cli(["vaults", "--json"], { token: false, host: false });
    expect(requests.length).toBeGreaterThan(0);
    expect(terminal.code).toBe(1);
    expect(terminal.err).not.toContain("ideaspaces.host.");
  }, 60_000);
});
