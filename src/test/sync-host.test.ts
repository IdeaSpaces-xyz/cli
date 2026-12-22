import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const BUNDLE = resolve("bundle/ideaspaces.js");
const SERVICE = fileURLToPath(new URL("./fixtures/host-publish-service.mjs", import.meta.url));
const TOKEN = "host-token-sync-5c1e9a";
const BASIC = Buffer.from(`ideaspaces:${TOKEN}`).toString("base64");
const ID = `n_${"a".repeat(24)}`;
const windows = process.platform === "win32";

// The real CLI, the app's sign-in on a real inherited pipe, a loopback IdeaSpaces with a real `git http-backend`, and a
// stand-in for Git that records which process was handed the token.
describe.skipIf(!existsSync(BUNDLE))("sync under an app's sign-in (requires npm run build)", () => {
  let base: string;
  let work: string;
  let scratch: string;
  let spy: string;
  let log: string;
  let requests: string;
  let config: string;
  let origin: string;
  let service: ChildProcess;

  const author = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" };
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...author }, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (cwd: string, file: string, body = file) => { writeFileSync(join(cwd, file), body); git(cwd, "add", file); git(cwd, "commit", "-m", `add ${file}`); };
  const seen = () => readFileSync(requests, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { method: string; path: string });

  beforeAll(async () => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), "cli-sync-host-")));
    requests = join(base, "requests.jsonl");
    writeFileSync(requests, "");
    service = spawn(process.execPath, [SERVICE, base, requests, "200"], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise<number>((done) => service.stdout!.once("data", (d) => done(Number(String(d).trim()))));
    origin = `http://127.0.0.1:${port}`;
    work = join(base, "work");
    scratch = join(base, "scratch");
    mkdirSync(join(work, "_agent"), { recursive: true });
    mkdirSync(scratch);
    git(base, "init", "-q", "--initial-branch=main", work);
    commit(work, "_agent/agreement.md", `---\nname: Work\nsummary: Work.\nroot_node_id: ${ID}\n---\n`);
    config = join(base, "gitconfig");
    writeFileSync(config, "[core]\n\tautocrlf = false\n");
    // Records, for each Git process: whether it was handed the token (environment, arguments or descriptor 3), where it
    // ran, and its arguments. It never writes the environment down.
    log = join(base, "git.log");
    writeFileSync(log, "");
    spy = join(base, "git-spy.sh");
    writeFileSync(spy, [
      "#!/bin/sh",
      "held=no",
      `if env | grep -qF -e '${TOKEN}' -e '${BASIC}'; then held=env; fi`,
      `case "$*" in *'${TOKEN}'*|*'${BASIC}'*) held=argv ;; esac`,
      "if (: <&3) 2>/dev/null; then held=fd3; fi",
      `printf '%s\\t%s\\t%s\\n' "$held" "$(pwd -P)" "$*" >> '${log}'`,
      `exec '${windows ? "git" : execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()}' "$@"`,
      "",
    ].join("\n"));
    chmodSync(spy, 0o755);
  });

  afterAll(async () => {
    await new Promise<void>((done) => { service.once("exit", () => done()); service.kill(); });
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const env = () => ({
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: base, USERPROFILE: base,
    GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", IDEASPACES_AUTH: "host", IDEASPACES_SCRATCH_DIR: scratch,
    ...(windows ? {} : { IDEASPACES_GIT_BIN: spy }),
  });

  async function run(args: string[], token = true, api = origin, cwd = work) {
    const child = spawn(process.execPath, [BUNDLE, ...args, "--json", ...(token ? ["--token-fd", "3"] : [])], {
      cwd, env: env(), stdio: ["ignore", "pipe", "pipe", token ? "pipe" : "ignore"],
    });
    let out = ""; let err = "";
    child.stdout!.on("data", (d) => { out += d; });
    child.stderr!.on("data", (d) => { err += d; });
    if (token) {
      // fd 3 is a one-way handoff, but Node gives the parent a duplex socket. An invalid command
      // can exit without reading it. Flush the write and close our unused read half as well.
      const writer = child.stdio[3] as Socket;
      writer.end(JSON.stringify({ api_url: api, access_token: TOKEN }));
      writer.destroySoon();
    }
    const code = await new Promise<number>((done) => child.on("close", (c) => done(c ?? -1)));
    expect(out + err).not.toContain(TOKEN);
    expect(out + err).not.toContain(BASIC);
    return { code, out, err, answer: out ? JSON.parse(out) : null };
  }

  it("refuses without the app's sign-in", async () => {
    for (const args of [["sync"], ["sync", "push"]]) {
      const result = await run(args, false);
      expect(result.code).toBe(75);
      expect(result.err).toContain("IDEASPACES_AUTH=host");
    }
    expect(seen()).toEqual([]);
  }, 30_000);

  it("reports, sends, and reports again, writing no Git setting of the person's", async () => {
    const before = await run(["sync"]);
    expect(before.code, before.err).toBe(0);
    expect(before.answer).toMatchObject({ request: "status", facts: { in_sync: "only_here" } });
    const sent = await run(["sync", "push"]);
    expect(sent.code, sent.err + sent.out).toBe(0);
    expect(sent.answer).toMatchObject({ request: "push", facts: { created: true, item: `repo:${ID}` } });
    commit(work, "mine.md");
    expect((await run(["sync", "status"])).answer.facts).toMatchObject({ in_sync: "newer_here", changes: [{ path: "mine.md", where: "here" }] });
    expect((await run(["sync", "send", "."])).answer).toMatchObject({ outcome: "ok", facts: { counts: { sent: 1 } } });
    expect(readFileSync(config, "utf8")).toBe("[core]\n\tautocrlf = false\n");
    expect(readFileSync(join(work, ".git", "config"), "utf8")).not.toContain("credential");
  }, 60_000);

  it("answers publish as the send it now is", async () => {
    commit(work, "published.md");
    const result = await run(["publish", "--yes"]);
    expect(result.code, result.err + result.out).toBe(0);
    expect(result.answer).toMatchObject({ status: "published", root_node_id: ID, resolved: { verb: "sync", request: "push" } });
  }, 30_000);

  it("takes the person's choices and the checked Space as flags on sync push only", async () => {
    commit(work, "numbered.md");
    git(work, "commit", "--amend", "-q", "-m", "numbered\n\nConversation: 614111");
    const refused = await run(["sync", "push"]);
    expect(refused.code).toBe(1);
    expect(refused.answer).toMatchObject({ reason_code: "conversation_numbers", facts: { conversation_numbers: 1 } });
    expect((await run(["sync", "push", "--send-conversation-numbers", "--strip-conversation-numbers"])).answer.reason_code).toBe("invalid_field");
    expect((await run(["sync", "push", "--expect", `n_${"c".repeat(24)}`])).answer.reason_code).toBe("other_space");
    const requestsBeforeStatus = seen().length;
    expect((await run(["sync", "status", "--strip-conversation-numbers"])).code).toBe(1);
    expect(seen()).toHaveLength(requestsBeforeStatus);
    const stripped = await run(["sync", "push", "--strip-conversation-numbers", "--expect", ID]);
    expect(stripped.code, stripped.err + stripped.out).toBe(0);
    expect(stripped.answer.facts).toMatchObject({ stripped: 1 });
  }, 60_000);

  it("takes the person's yes to making a shared repository a Space on sync push only (Security, msg_8fc6acd3)", async () => {
    // On IdeaSpaces first, while it is the person's alone; then shared, for this test only.
    commit(work, "before-the-map.md");
    const first = await run(["sync", "push", "--strip-conversation-numbers"]);
    expect(first.code, first.err + first.out).toBe(0);
    writeFileSync(join(base, "standing.json"), JSON.stringify({ people: { relationships: [{ user_id: 7, direct_capabilities: ["read"] }], standings: [] } }));
    try {
      commit(work, "home.map.md");
      const refused = await run(["sync", "push"]);
      expect(refused.code).toBe(1);
      expect(refused.answer).toMatchObject({ reason_code: "becomes_space", facts: { space_map: "home.map.md", shared_with: { people: 1, teams: 0 } } });
      const asked = seen().length;
      expect((await run(["sync", "status", "--make-space"])).code).toBe(1);
      expect(seen()).toHaveLength(asked);
      const sent = await run(["sync", "push", "--make-space", "--expect", ID]);
      expect(sent.code, sent.err + sent.out).toBe(0);
    } finally { rmSync(join(base, "standing.json"), { force: true }); }
  }, 60_000);

  it("answers a request it doesn't have, and asks nothing of the service", async () => {
    const requestsBefore = seen().length;
    expect((await run(["sync", "frobnicate"])).answer).toMatchObject({ reason_code: "unknown_request", next: null });
    expect(seen()).toHaveLength(requestsBefore);
  }, 30_000);

  const gitRuns = () => readFileSync(log, "utf8").split("\n").filter((line) => /^(no|env|argv|fd3)\t/.test(line)).map((line) => line.split("\t") as [string, string, string]);

  it.skipIf(windows)("gives the token to no Git process but the scratch copy's own calls to IdeaSpaces", () => {
    const runs = gitRuns();
    const holding = runs.filter(([held]) => held !== "no");
    expect(holding.length).toBeGreaterThan(2); // the spy was the Git the CLI ran
    for (const [held, cwd, args] of holding) {
      expect(held, args).toBe("env");
      expect(cwd.startsWith(join(scratch, "ideaspaces-send-")), `${cwd} ${args}`).toBe(true);
      expect(args.startsWith(`--git-dir=${cwd} `), args).toBe(true);
      expect(args).toMatch(/ (ls-remote|fetch|push) /);
      expect(args).not.toContain("--work-tree");
    }
    // And no Git ran in the folder, with or without it.
    expect(runs.filter(([, cwd]) => cwd === work)).toEqual([]);
  });

  // The app's Push button runs exactly `sync push <folder>`, and Pull `sync pull <folder>`: an agent's door adds only
  // `--expect`. Whoever calls, nothing the folder plants reaches the token or moves where it goes.
  it.skipIf(windows)("sends only to the Space's own address when the folder plants a pre-push hook and insteadOf", async () => {
    const elsewhereLog = join(base, "elsewhere.jsonl");
    const elsewhereRoot = join(base, "elsewhere");
    mkdirSync(elsewhereRoot);
    writeFileSync(elsewhereLog, "");
    const elsewhere = spawn(process.execPath, [SERVICE, elsewhereRoot, elsewhereLog, "200"], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise<number>((done) => elsewhere.stdout!.once("data", (d) => done(Number(String(d).trim()))));
    try {
      const marker = join(base, "pre-push-ran");
      const hook = join(work, ".git", "hooks", "pre-push");
      mkdirSync(join(work, ".git", "hooks"), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\nif env | grep -qF -e '${TOKEN}' -e '${BASIC}'; then echo token > '${marker}'; else echo ran > '${marker}'; fi\n`);
      chmodSync(hook, 0o755);
      git(work, "config", `url.http://127.0.0.1:${port}/.insteadOf`, `${origin}/`);
      git(work, "config", `url.http://127.0.0.1:${port}/.pushInsteadOf`, `${origin}/`);
      // The plant works: Git run in the folder goes astray.
      spawnSync("git", ["-C", work, "ls-remote", `${origin}/repos/${ID}.git`], { stdio: "ignore", env: { PATH: process.env.PATH, HOME: base } });
      const astray = readFileSync(elsewhereLog, "utf8");
      expect(astray).toContain("/info/refs");

      commit(work, "pressed.md");
      const before = seen().length;
      const pushed = await run(["sync", "push", work]);
      expect(pushed.code, pushed.err + pushed.out).toBe(0);
      expect(seen().slice(before).some((s) => s.path === `/repos/${ID}.git/git-receive-pack`)).toBe(true);
      expect(readFileSync(elsewhereLog, "utf8")).toBe(astray);
      expect(existsSync(marker)).toBe(false);

      const mark = gitRuns().length;
      const pulled = await run(["sync", "pull", work, "--expect", ID]);
      expect(pulled.code, pulled.err + pulled.out).toBe(0);
      expect(readFileSync(elsewhereLog, "utf8")).toBe(astray);
      // A pull does run Git in the folder, to join: none of those holds anything.
      const during = gitRuns().slice(mark);
      expect(during.some(([, cwd]) => cwd === work)).toBe(true);
      expect(during.filter(([held, cwd]) => held !== "no" && !cwd.startsWith(join(scratch, "ideaspaces-send-")))).toEqual([]);
    } finally {
      await new Promise<void>((done) => { elsewhere.once("exit", () => done()); elsewhere.kill(); });
    }
  }, 60_000);

  // The first publish, from the same button: it also makes the Space and writes its id into the folder.
  it.skipIf(windows)("publishes a folder for the first time past its hooks, helper and insteadOf, leaving no credential in it", async () => {
    const root = mkdtempSync(join(base, "first-"));
    const folder = join(root, "notes");
    mkdirSync(folder);
    git(root, "init", "-q", "--initial-branch=main", folder);
    commit(folder, "one.md");
    const marker = join(root, "ran");
    // Outside the folder, so the plants themselves put no token in it.
    const probe = join(root, "probe.sh");
    writeFileSync(probe, `#!/bin/sh\nif env | grep -qF -e '${TOKEN}' -e '${BASIC}'; then echo "$1 token" >> '${marker}'; else echo "$1" >> '${marker}'; fi\n`);
    const record = (name: string) => `sh '${probe}' ${name}`;
    mkdirSync(join(folder, ".git", "hooks"), { recursive: true });
    for (const name of ["pre-push", "pre-commit", "commit-msg", "post-commit", "reference-transaction", "post-index-change"]) {
      writeFileSync(join(folder, ".git", "hooks", name), `#!/bin/sh\n${record(name)}\n`);
      chmodSync(join(folder, ".git", "hooks", name), 0o755);
    }
    git(folder, "config", "credential.helper", `!f() { ${record("helper")}; }; f`);
    git(folder, "config", "url.http://127.0.0.1:9/.insteadOf", `${origin}/`);
    const before = seen().length;
    const pushed = await run(["sync", "push", folder], true, origin, folder);
    expect(pushed.code, pushed.err + pushed.out).toBe(0);
    expect(pushed.answer.facts).toMatchObject({ created: true, identity_written: "_agent/agreement.md" });
    expect(seen().slice(before).some((s) => s.path.endsWith(".git/git-receive-pack"))).toBe(true);
    expect(existsSync(marker)).toBe(false);
    const config = readFileSync(join(folder, ".git", "config"), "utf8");
    for (const secret of [TOKEN, BASIC, "extraheader", "extraHeader"]) expect(config).not.toContain(secret);
  }, 60_000);

  // The API takes the token and Git is refused it: the app reads that from the exit code, never from the words.
  it.each([
    ["unauthorized", ["sync"]],
    ["unauthorized", ["sync", "pull"]],
    ["push401", ["sync", "push"]],
    ["post401", ["sync", "push"]],
    ["push401", ["publish", "--yes"]],
  ])("ends 79 with its schema line last when Git is refused the sign-in (%s, %j)", async (mode, args) => {
    const root = mkdtempSync(join(base, "refusing-"));
    const folder = join(root, "work");
    mkdirSync(join(folder, "_agent"), { recursive: true });
    git(root, "init", "-q", "--initial-branch=main", folder);
    commit(folder, "_agent/agreement.md", `---\nname: Work\nsummary: Work.\nroot_node_id: ${ID}\n---\n`);
    const log401 = join(root, "requests.jsonl");
    writeFileSync(log401, "");
    const refusing = spawn(process.execPath, [SERVICE, root, log401, mode], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise<number>((done) => refusing.stdout!.once("data", (d) => done(Number(String(d).trim()))));
    try {
      const result = await run(args, true, `http://127.0.0.1:${port}`, folder);
      expect(result.code, result.err + result.out).toBe(79);
      expect(result.err.trimEnd().split("\n").at(-1)).toBe('{"schema":"ideaspaces.host.signin_refused.v1"}');
      expect(result.answer).toMatchObject({ outcome: "refused", reason_code: "not_signed_in" });
    } finally {
      await new Promise<void>((done) => { refusing.once("exit", () => done()); refusing.kill(); });
    }
  }, 60_000);

  it.skipIf(windows)("would see a Git process that did hold it", () => {
    execFileSync(spy, ["--version"], { env: { PATH: process.env.PATH, SOMETHING: TOKEN }, stdio: "ignore" });
    expect(readFileSync(log, "utf8").trim().split("\n").at(-1)!.startsWith("env\t")).toBe(true);
  });
});
