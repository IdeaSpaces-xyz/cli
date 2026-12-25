// The person, witnessed (Security's terms for the host's record, v24 msg_2d3a967a (a), and msg_de1b952e §1).
// An app that holds the person's press passes a one-use witness for one act on an inherited descriptor, as
// `--person-fd <n>`. The CLI reads it once, closes it before anything it starts, and writes the person only
// for the act it names. Nothing else is taken as the person: not a typed author, an environment variable, the
// Git name or a witness carried any other way. `IDEASPACES_AGENT` is the app's word for which agent writes; a
// folder's Agreement that disagrees is shown, never taken.
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseThreadPost } from "@ideaspaces/protocol";
import { takePersonFd, witnessedPerson } from "../local/person-witness.js";

const BUNDLE = resolve("bundle/ideaspaces.js");
/** --person-fd is the macOS app's witness, read from a pipe or a socket; the app never runs it on Windows. */
const WINDOWS = process.platform === "win32";
const PILOT = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
const SCOUT = "n_bbbbbbbbbbbbbbbbbbbbbbbb";
const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
/** A named pipe holding `text` and closed by its writer: the read end's descriptor, as an app's pipe arrives. */
function pipeWith(dir: string, text: string, name = "witness.fifo"): { fd: number; path: string } {
  const path = join(dir, name);
  execFileSync("mkfifo", [path]);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = openSync(path, "w");
  writeSync(writer, text); closeSync(writer);
  return { fd, path };
}
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();

function agentFolder(dir: string, folder: string, name: string, id?: string): string {
  const at = join(dir, "agents", folder);
  mkdirSync(join(at, "_agent"), { recursive: true });
  writeFileSync(join(at, "_agent", "agreement.md"),
    `---\nname: Agreement — ${name}\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: ${name} works here.\n${id ? `root_node_id: ${id}\n` : ""}---\n`);
  return at;
}

/** The app's environment for the CLI: no terminal, no agent's marks, its own home and an empty Git config. */
function appEnv(dir: string, more: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: join(dir, "no-global-gitconfig"), GIT_CONFIG_NOSYSTEM: "1", IDEASPACES_AUTH: "host", ...more };
}

interface Run { code: number; out: string; err: string; json?: Record<string, any> }
/** The bundle, as an app starts it: `fd` is the descriptor's number in the child, `witness` what the app writes there. */
function cli(cwd: string, args: string[], env: NodeJS.ProcessEnv, witness?: { fd?: number; text: string } | { file: number; fd?: number }): Promise<Run> {
  const at = witness?.fd ?? 3;
  const stdio: Array<"ignore" | "pipe" | number> = ["ignore", "pipe", "pipe"];
  while (stdio.length < at) stdio.push("ignore");
  if (witness) stdio[at] = "file" in witness ? witness.file : "pipe";
  const child = spawn(process.execPath, [BUNDLE, ...args], { cwd, env, stdio });
  let out = "", err = "";
  child.stdout!.on("data", (d) => { out += d; });
  child.stderr!.on("data", (d) => { err += d; });
  if (witness && "text" in witness) { const pipe = child.stdio[at] as NodeJS.WritableStream; pipe.on("error", () => undefined); pipe.end(witness.text); }
  return new Promise((done) => child.on("close", (code) => {
    let json: Record<string, any> | undefined;
    try { json = JSON.parse(out); } catch { /* not JSON */ }
    done({ code: code ?? -1, out, err, json });
  }));
}

/** A Space whose person set the name Ann Lee, with Pilot (its own id) and the Thread lane. */
async function space(inPilot = false): Promise<{ dir: string; pilot: string; lane: string; opening: string }> {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-person-fd-"))); temp.push(dir);
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Home\nsummary: Home.\nroot_node_id: n_0123456789abcdef01234567\n---\n");
  const pilot = agentFolder(dir, "pilot", "Pilot", PILOT);
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "commit.gpgsign", "false");
  git(dir, "config", "user.name", "Ann Lee"); git(dir, "config", "user.email", "ann@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  const made = await cli(inPilot ? pilot : dir, ["threads", "new", "lane", "--about", "Lane", "--json"], appEnv(dir));
  expect(made.code, made.err).toBe(0);
  return { dir, pilot, lane: join(inPilot ? pilot : dir, "_threads", "lane"), opening: made.json!.opening_post_id };
}

function witness(person: string, act: { thread: string; reply_to: string; kind?: string; body: string; supersedes?: string; to?: string[] }, expires = Date.now() + 60_000): string {
  return JSON.stringify({ person, act: { thread: act.thread, reply_to: act.reply_to, kind: act.kind ?? "post", body_sha256: sha(act.body), ...(act.supersedes ? { supersedes: act.supersedes } : {}),
    ...(act.to ? { to: act.to } : {}) }, expires });
}
const header = (path: string) => (parseThreadPost(readFileSync(path, "utf8"), path) as any).post.frontmatter as Record<string, unknown>;
const posts = (lane: string) => readdirSync(lane).filter((name) => name.endsWith(".md") && name !== "README.md");
const post = (s: { lane: string; opening: string }, body: string, more: string[] = []) => ["threads", "post", s.lane, "--reply-to", s.opening, "--message", body, ...more, "--json"];

describe.skipIf(!existsSync(BUNDLE) || WINDOWS)("--person-fd: the person, witnessed by the app (requires npm run build)", { timeout: 60_000 }, () => {
  it("scouts_app_call_green_through_witness: the app's reply is written as the person, for the act the witness names", async () => {
    const s = await space();
    const ran = await cli(s.dir, post(s, "Yes, go.", ["--person-fd", "3"]), appEnv(s.dir), { text: witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "Yes, go." }) });
    expect(ran.code, ran.err).toBe(0);
    const fm = header(ran.json!.path);
    expect(fm.author).toBe("Ann Lee");
    expect(fm.written_by).toBeUndefined();
  });

  it("person_act_without_witness_refused: the app's old call, --author with the person's name, writes nothing", async () => {
    const s = await space();
    const before = posts(s.lane).length;
    const ran = await cli(s.dir, post(s, "Yes, go.", ["--author", "Ann Lee"]), appEnv(s.dir));
    expect(ran.code).not.toBe(0);
    expect(ran.err + ran.out).toMatch(/Only a person at a terminal can name the person writing/);
    expect(posts(s.lane).length).toBe(before);
  });

  it("witness_for_another_act_refused: another body, parent, kind, Thread or correction is refused, and nothing is written", async () => {
    const s = await space();
    const other = (await cli(s.dir, ["threads", "new", "other", "--about", "Other", "--json"], appEnv(s.dir))).json!;
    const before = posts(s.lane).length;
    const acts = [
      { thread: s.lane, reply_to: s.opening, body: "Something else." },
      { thread: s.lane, reply_to: "msg_another", body: "Yes, go." },
      { thread: s.lane, reply_to: s.opening, body: "Yes, go.", kind: "closure" },
      { thread: other.path, reply_to: s.opening, body: "Yes, go." },
      { thread: s.lane, reply_to: s.opening, body: "Yes, go.", supersedes: "msg_someone" },
    ];
    for (const act of acts) {
      const ran = await cli(s.dir, post(s, "Yes, go."), appEnv(s.dir), undefined);
      expect(ran.code).toBe(0); // control: the same call with no witness writes nobody's post
      const refused = await cli(s.dir, post(s, "Yes, go.", ["--person-fd", "3"]), appEnv(s.dir), { text: witness("Ann Lee", act) });
      expect(refused.code, JSON.stringify(act)).not.toBe(0);
      expect(refused.err + refused.out).toMatch(/witness is for another post/);
    }
    expect(posts(s.lane).length).toBe(before + acts.length);
    for (const name of posts(s.lane)) expect(header(join(s.lane, name)).author).not.toBe("Ann Lee");
  });

  // Security on the open-Thread column (v24 msg_e9b06661): who is asked decides who is woken once wakes exist, so the witness
  // names the whole act, `to` too (the app's Ask… in the box).
  it("witness_binds_to: the person's ask writes only for the names the witness asked, in any order; another to, or none, is refused", async () => {
    const s = await space();
    agentFolder(s.dir, "scout", "Scout", SCOUT);
    const act = { thread: s.lane, reply_to: s.opening, body: "Which bed?" };
    const asked = await cli(s.dir, post(s, "Which bed?", ["--to=Scout,Pilot", "--person-fd", "3"]), appEnv(s.dir), { text: witness("Ann Lee", { ...act, to: ["Pilot", "Scout"] }) });
    expect(asked.code, asked.err).toBe(0);
    expect(header(asked.json!.path).to).toEqual(["Scout", "Pilot"]);
    const before = posts(s.lane).length;
    const cases: Array<{ flags: string[]; to?: string[] }> = [
      { flags: ["--to=Pilot"], to: ["Scout"] },
      { flags: ["--to=Pilot,Scout"], to: ["Pilot"] },
      { flags: ["--to=Pilot"] },
      { flags: [], to: ["Pilot"] },
    ];
    for (const one of cases) {
      const refused = await cli(s.dir, post(s, "Which bed?", [...one.flags, "--person-fd", "3"]), appEnv(s.dir), { text: witness("Ann Lee", { ...act, ...(one.to ? { to: one.to } : {}) }) });
      expect(refused.code, JSON.stringify(one)).not.toBe(0);
      expect(refused.err + refused.out).toMatch(/witness is for another post/);
    }
    expect(posts(s.lane).length).toBe(before);
  });

  it("witness_to_shape_refused: a witness whose to isn't a list of one-line names is not the app's", async () => {
    const s = await space();
    for (const to of ["Pilot", [""], ["Pi\nlot"], [7]]) {
      const text = JSON.stringify({ person: "Ann Lee", act: { thread: s.lane, reply_to: s.opening, kind: "post", body_sha256: sha("Which bed?"), to }, expires: Date.now() + 60_000 });
      const refused = await cli(s.dir, post(s, "Which bed?", ["--to=Pilot", "--person-fd", "3"]), appEnv(s.dir), { text });
      expect(refused.code, JSON.stringify(to)).not.toBe(0);
      expect(refused.err + refused.out).toMatch(/did not send the app's witness/);
    }
  });

  it("witness_expired_refused: a witness past its minute writes nothing", async () => {
    const s = await space();
    const ran = await cli(s.dir, post(s, "Late.", ["--person-fd", "3"]), appEnv(s.dir), { text: witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "Late." }, Date.now() - 1) });
    expect(ran.code).not.toBe(0);
    expect(ran.err + ran.out).toMatch(/expired/);
  });

  it("person_fd_with_agent_marker_refused: in a shell an agent's host marked, the witness is refused", async () => {
    const s = await space();
    for (const marker of [{ IDEASPACES_READER: "conversation-7" }, { IDEASPACES_AGENT: JSON.stringify({ name: "Pilot", agent: `agent:${PILOT}` }) }, { CLAUDECODE: "1" }, { PI_SESSION_ID: "p" }]) {
      const ran = await cli(s.dir, post(s, "As you.", ["--person-fd", "3"]), appEnv(s.dir, marker), { text: witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "As you." }) });
      expect(ran.code, JSON.stringify(marker)).not.toBe(0);
      expect(ran.err + ran.out).toMatch(/agent's shell/);
    }
  });

  it("refuses --author beside --person-fd, and --person-fd on any verb but threads post, closing it either way", async () => {
    const s = await space();
    const both = await cli(s.dir, post(s, "Hi.", ["--person-fd", "3", "--author", "Scout"]), appEnv(s.dir), { text: witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "Hi." }) });
    expect(both.code).not.toBe(0);
    expect(both.err + both.out).toMatch(/omit --author/);
    const open = await cli(s.dir, ["threads", "open", s.lane, "--person-fd", "3", "--json"], appEnv(s.dir), { text: "{}" });
    expect(open.code).not.toBe(0);
    expect(open.err + open.out).toMatch(/--person-fd is read only by `ideaspaces threads post`/);
  });

  it("person_fd_not_a_pipe_refused_unread, through the bundle: a file on the descriptor writes nothing", async () => {
    const s = await space();
    const file = join(s.dir, "witness.json");
    writeFileSync(file, witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "From a file." }));
    const fd = openSync(file, "r");
    try {
      const ran = await cli(s.dir, post(s, "From a file.", ["--person-fd", "3"]), appEnv(s.dir), { file: fd });
      expect(ran.code).not.toBe(0);
      expect(ran.err + ran.out).toMatch(/--person-fd 3 is not the app's pipe/);
    } finally { closeSync(fd); }
    expect(posts(s.lane).map((name) => header(join(s.lane, name)).author)).not.toContain("Ann Lee");
  });

  it("witness_in_env_or_argv_ignored: a witness anywhere but an inherited descriptor names nobody", async () => {
    const s = await space();
    const text = witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "From env." });
    const env = appEnv(s.dir, { IDEASPACES_PERSON_FD: text, IDEASPACES_PERSON: text, IDEASPACES_WITNESS: text, PERSON_FD: "3" });
    const plain = await cli(s.dir, post(s, "From env."), env);
    expect(plain.code, plain.err).toBe(0);
    expect(header(plain.json!.path).author).toBeUndefined();
    const argv = await cli(s.dir, post(s, "From env.", ["--person-fd", text]), env);
    expect(argv.code).not.toBe(0);
    expect(argv.err + argv.out).toMatch(/descriptor number of 3 or more/);
  });

  it("person_env_or_git_name_alone_is_refused: IDEA_EXPLORER_PERSON and the Git name are never the witness", async () => {
    const s = await space();
    const person = join(s.dir, "person.json");
    writeFileSync(person, JSON.stringify({ name: "Ann Lee" }));
    const env = appEnv(s.dir, { IDEA_EXPLORER_PERSON: person });
    const typed = await cli(s.dir, post(s, "As Ann.", ["--author", "Ann Lee"]), env);
    expect(typed.code).not.toBe(0);
    const unnamed = await cli(s.dir, post(s, "As Ann."), env);
    expect(unnamed.code, unnamed.err).toBe(0);
    expect(header(unnamed.json!.path).author).toBeUndefined();
  });

  it("person_fd_not_inherited_by_git_or_hooks: the commit's hook finds the descriptor closed", async () => {
    const s = await space();
    const seen = join(s.dir, "hook-saw");
    const hook = join(s.dir, ".git", "hooks", "pre-commit");
    // fd 7, a socket as the app's pipe is: Git opens no socket of its own there.
    writeFileSync(hook, `#!/bin/sh\nif [ -S /dev/fd/7 ]; then echo open > "${seen}"; else echo closed > "${seen}"; fi\n`);
    chmodSync(hook, 0o755);
    // Control: the same hook, started with a socket on fd 7, says open.
    await new Promise((done) => spawn(hook, [], { stdio: ["ignore", "ignore", "ignore", "ignore", "ignore", "ignore", "ignore", "pipe"] }).on("close", done));
    expect(readFileSync(seen, "utf8").trim()).toBe("open");
    const ran = await cli(s.dir, post(s, "Hooked.", ["--person-fd", "7"]), appEnv(s.dir), { fd: 7, text: witness("Ann Lee", { thread: s.lane, reply_to: s.opening, body: "Hooked." }) });
    expect(ran.code, ran.err).toBe(0);
    expect(ran.json!.committed).toBe(true);
    expect(readFileSync(seen, "utf8").trim()).toBe("closed");
  });

  // Security's HR1-C (v24 msg_c55e55fb): a fresh Node on macOS holds FIFOs of its own (kqueue, libuv's pipes); pointed at one,
  // the CLI aborted or hung. With nothing inherited, every descriptor from 3 to 32 is refused unread, at once.
  it("person_fd_never_inherited_refused_unread: each of 3 to 32 is refused within 2 s, with no abort and no hang", async () => {
    const s = await space();
    const before = posts(s.lane).length;
    const results: string[] = [];
    for (let fd = 3; fd <= 32; fd++) {
      const started = Date.now();
      const child = spawn(process.execPath, [BUNDLE, ...post(s, "Nobody's.", ["--person-fd", String(fd)])], { cwd: s.dir, env: appEnv(s.dir), stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      child.stdout!.on("data", (d) => { out += d; }); child.stderr!.on("data", (d) => { out += d; });
      const killer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>((done) => child.on("close", (c, sig) => done([c, sig])));
      clearTimeout(killer);
      const ms = Date.now() - started;
      if (signal || code === 0 || code === 134 || ms >= 2_000 || !/--person-fd \d+ is not the app's pipe/.test(out)) results.push(`fd ${fd}: code ${code} signal ${signal} ${ms} ms ${out.trim().slice(0, 120)}`);
    }
    expect(results).toEqual([]);
    expect(posts(s.lane).length).toBe(before);
  });
});

// The close, seen from inside the process that read it: on macOS a Node child inherits no descriptor it wasn't given, so the
// hook above can't see a CLI that forgot to close one; Linux gives them. The built module runs in a child given a socket on
// fd 3, as the app gives it, and says whether fd 3 is still open after it.
describe.skipIf(WINDOWS)("--person-fd in process: the descriptor is closed once read, taken or refused", { timeout: 60_000 }, () => {
  const line = () => JSON.stringify({ person: "Ann Lee", act: { thread: "/x/_threads/a", reply_to: "msg_1", kind: "post", body_sha256: sha("b") }, expires: Date.now() + 60_000 });
  const DIST = resolve("dist/local/person-witness.js");
  /** The built module in a child with a socket on fd 3 holding `text`: it takes the fd for `verb`, and reports. */
  function takeInChild(verb: string, text: string): Promise<{ closed: boolean; person?: string; again?: string; refused?: string }> {
    const script = `import { fstatSync } from "node:fs"; import { takePersonFd, witnessedPerson } from ${JSON.stringify(DIST)};
      let refused; try { takePersonFd("3", "threads", ${JSON.stringify(verb)}); } catch (e) { refused = e.message; }
      let closed = false; try { fstatSync(3); } catch (e) { closed = e.code === "EBADF"; }
      const act = { thread: "/x/_threads/a", replyTo: "msg_1", kind: "post", body: "b" };
      process.stdout.write(JSON.stringify({ closed, refused, person: witnessedPerson(act, {}), again: witnessedPerson(act, {}) }));`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout!.on("data", (d) => { out += d; });
    const pipe = child.stdio[3] as NodeJS.WritableStream; pipe.on("error", () => undefined); pipe.end(text);
    return new Promise((done) => child.on("close", () => done(JSON.parse(out))));
  }
  it.skipIf(!existsSync(DIST))("closes the descriptor after reading it, and when the verb refuses it (requires npm run build)", async () => {
    expect(await takeInChild("post", line())).toEqual({ closed: true, person: "Ann Lee" }); // read once: `again` is undefined
    const refused = await takeInChild("open", line());
    expect(refused.closed).toBe(true);
    expect(refused.refused).toMatch(/only by `ideaspaces threads post`/);
  });

  // Security's Low A (v24 msg_10881929): `--person-fd=3` as a model's value made the CLI read and close one of Node's own
  // descriptors. Only a pipe is the app's; anything else is refused, and is neither read nor closed.
  it("person_fd_not_a_pipe_refused_unread: a file or a named pipe on the descriptor is refused, neither read nor closed", () => {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-person-fd-"))); temp.push(dir);
    const file = join(dir, "w.json");
    writeFileSync(file, line());
    for (const verb of ["post", "open"]) {
      const fd = openSync(file, "r");
      try {
        expect(() => takePersonFd(String(fd), "threads", verb)).toThrow(/--person-fd \d+ is not the app's pipe/);
        expect(fstatSync(fd).isFile()).toBe(true); // not closed
        const back = Buffer.alloc(4096);
        expect(back.subarray(0, readSync(fd, back, 0, back.length, null)).toString()).toBe(readFileSync(file, "utf8")); // not read
      } finally { closeSync(fd); }
    }
    // A FIFO, as kqueue and libuv's own descriptors show on macOS: refused, unread, open.
    const held = line();
    const fifo = pipeWith(dir, held);
    try {
      expect(() => takePersonFd(String(fifo.fd), "threads", "post")).toThrow(/--person-fd \d+ is not the app's pipe/);
      expect(fstatSync(fifo.fd).isFIFO()).toBe(true); // not closed
      const back = Buffer.alloc(4096);
      expect(back.subarray(0, readSync(fifo.fd, back, 0, back.length, null)).toString()).toBe(held); // not read
    } finally { closeSync(fifo.fd); }
    expect(witnessedPerson({ thread: "/x/_threads/a", replyTo: "msg_1", kind: "post", body: "b" }, {})).toBeUndefined();
  });

  // Security's Low B: the CLI's own suite holds that the witness comes from the descriptor alone, as the engine's holds
  // where a press is minted. A witness read from the environment turns this red here, not only in the app's suite.
  it("person_witness_reads_no_environment: the module takes the witness from the descriptor alone", () => {
    const text = readFileSync(resolve("src/local/person-witness.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    // process.env only as the marks check's default, and env read only by that check.
    expect(text.match(/process\.env/g)).toEqual(["process.env"]);
    expect(text).toMatch(/env: NodeJS\.ProcessEnv = process\.env/);
    expect(text.match(/\benv\b(?!:)/g)?.length).toBe(2); // the marks check: AGENT_MARKS.some((key) => (env[key] ?? "")…)
    expect(text).toMatch(/AGENT_MARKS\.some\(\(key\) => \(env\[key\] \?\? ""\)\.trim\(\)\)/);
    // The witness is held only from what the descriptor sent.
    expect(text.match(/\bheld = /g)).toEqual(["held = ", "held = "]);
    expect(text).toMatch(/held = parsed as Witness;/);
    expect(text).toMatch(/held = null;/);
    expect(text).not.toMatch(/readFileSync|getenv|IDEASPACES_PERSON|WITNESS/);
  });
});

describe.skipIf(!existsSync(BUNDLE))("IDEASPACES_AGENT: the app's word for which agent writes (requires npm run build)", { timeout: 60_000 }, () => {
  it("copied_agreement_id_is_not_that_agent: the host's agent is written, and the folder's copied id is shown, never taken", async () => {
    const s = await space(true);
    writeFileSync(join(s.pilot, "_agent", "agreement.md"), `---\nname: Agreement — Pilot\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\nsummary: Pilot.\nroot_node_id: ${SCOUT}\n---\n`);
    const env = { ...appEnv(s.dir), IDEASPACES_AGENT: JSON.stringify({ name: "Pilot", agent: `agent:${PILOT}` }) };
    const ran = await cli(s.pilot, post(s, "From Pilot."), env);
    expect(ran.code, ran.err).toBe(0);
    expect(header(ran.json!.path).written_by).toEqual({ agent: `agent:${PILOT}`, name: "Pilot" });
    expect(ran.err + ran.out).toMatch(new RegExp(`Agreement says agent:${SCOUT}`));
  });

  it("an agent the app names without an id is written by name", async () => {
    const s = await space(true);
    const control = await cli(s.pilot, post(s, "The folder's."), appEnv(s.dir));
    expect(header(control.json!.path).written_by).toEqual({ agent: `agent:${PILOT}`, name: "Pilot" }); // control: the folder names Pilot
    const named = await cli(s.pilot, post(s, "By name."), appEnv(s.dir, { IDEASPACES_AGENT: JSON.stringify({ name: "Pilot" }) }));
    expect(named.code, named.err).toBe(0);
    expect(header(named.json!.path)).toMatchObject({ author: "Pilot" });
    expect(header(named.json!.path).written_by).toBeUndefined();
  });

  it("a conversation with no agent and no Space to name is refused, and nothing is written", async () => {
    const s = await space(true);
    const env = appEnv(s.dir, { IDEASPACES_AGENT: "none", IDEASPACES_SIGNS_AS: "Ann Lee" });
    const before = readdirSync(s.lane).length;
    for (const args of [post(s, "Nobody's."), ["threads", "new", "another", "--about", "Another", "--json"]]) {
      const none = await cli(s.dir, args, env);
      expect(none.code).not.toBe(0);
      expect(none.err + none.out).toMatch(/would name nobody\. Nothing was written\. An agent can post it/);
    }
    expect(readdirSync(s.lane).length).toBe(before);
    expect(existsSync(join(s.dir, "_threads", "another"))).toBe(false);
  });

  it("a conversation with no agent writes as its Space, beside the person, with what the app says and not the folder", async () => {
    const s = await space(true);
    const by = { agent: `agent:${SCOUT}`, name: "Home", space: true };
    const env = appEnv(s.dir, { IDEASPACES_AGENT: JSON.stringify(by), IDEASPACES_SIGNS_AS: "Ann Lee" });
    const ran = await cli(s.dir, post(s, "From the Space."), env);
    expect(ran.code, ran.err).toBe(0);
    expect(header(ran.json!.path)).toMatchObject({ author: "Ann Lee", written_by: by });
    const opened = await cli(s.dir, ["threads", "new", "another", "--about", "Another", "--json"], env);
    expect(opened.code, opened.err).toBe(0);
    const opening = readdirSync(opened.json!.path).find((name) => /^\d.*\.md$/.test(name))!;
    expect(header(join(opened.json!.path, opening))).toMatchObject({ author: "Ann Lee", written_by: by });
    // Its mark reads as the Space's in the Thread, never as the person's beside it.
    const marked = await cli(s.dir, ["threads", "post", s.lane, "--kind", "mark", "--mark", "claimed", "--message", "Taking it.", "--reply-to", ran.json!.id, "--json"], env);
    expect(marked.code, marked.err).toBe(0);
    const read = await cli(s.dir, ["threads", "open", s.lane, "--depth", "full"], env);
    expect(read.out).toContain("claimed (claimed by Home, Ann Lee's Space)");
    expect(read.out).not.toContain("claimed (claimed by Ann Lee)");
    // A Space's line with no address, or a `space` that isn't true, isn't the app's line.
    for (const value of [{ name: "Home", space: true }, { ...by, space: "yes" }]) {
      const bad = await cli(s.dir, post(s, "Hm."), appEnv(s.dir, { IDEASPACES_AGENT: JSON.stringify(value) }));
      expect(bad.code).not.toBe(0);
    }
  });

  it("refuses an IDEASPACES_AGENT that isn't the app's line, or names the person", async () => {
    const s = await space(true);
    const control = await cli(s.pilot, post(s, "Fine."), appEnv(s.dir, { IDEASPACES_AGENT: JSON.stringify({ name: "Scout" }) }));
    expect(control.code, control.err).toBe(0);
    for (const value of ["Pilot", JSON.stringify({ name: "human" }), JSON.stringify({ name: "Ann Lee", agent: `agent:${PILOT}` }), JSON.stringify({ name: "Pilot", agent: "n_x" })]) {
      const ran = await cli(s.pilot, post(s, "Hm."), appEnv(s.dir, { IDEASPACES_AGENT: value }));
      expect(ran.code, value).not.toBe(0);
      expect(ran.err + ran.out, value).toMatch(/IDEASPACES_AGENT|An agent needs its own name/);
    }
  });
});
