import { buildSync } from "esbuild";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, promises as fs, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { KeySignInDeclaration } from "@ideaspaces/protocol/connector";
import { askKey, cleanKey, KEY_BYTES, readKeyFd, redactor, shapeLabels, type Terminal } from "../connector/key.js";
import { eachLine, HAND_OVER, keyFrame, NOT_HANDED_OVER, startBriefly, startProgram, type Program } from "../connector/start.js";
import { needNode, NODE_FLAGS } from "../connector/tools.js";

// Made up, and its own word, so finding it anywhere is finding a leak.
const KEY = "SENTINEL-made-up-key-7f3a91";
const WINDOWS = process.platform === "win32";
const ENTRY = "node_modules/stand-in/index.js";
const DECL: KeySignInDeclaration = { id: "api_key", mode: "key", label: "Example API key", env: "EXAMPLE_API_KEY" };

/** A stand-in program: says one JSON line about what it sees, then stays up until its input ends. */
const STAND_IN = `
import { fstatSync, writeFileSync } from "node:fs";
import { fork } from "node:child_process";
import { Worker } from "node:worker_threads";
writeFileSync(new URL("./ran", import.meta.url), "yes");
let fd3 = "closed"; try { fd3 = fstatSync(3).isSocket() ? "socket" : "other"; } catch {}
const seen = { key: process.env.EXAMPLE_API_KEY ?? null, argv: process.argv.slice(2), execArgv: process.execArgv, fd3, env: Object.keys(process.env).sort() };
const mode = process.argv[2];
if (mode === "fork") {
  const child = fork(new URL("./child.mjs", import.meta.url), [], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  child.once("message", (m) => console.log(JSON.stringify({ ...seen, child: m, childPid: child.pid })));
} else if (mode === "worker") {
  new Worker(new URL("./worker.mjs", import.meta.url)).once("message", (m) => console.log(JSON.stringify({ ...seen, worker: m })));
} else console.log(JSON.stringify(seen));
if (mode === "echo") console.error("bad key " + process.env.EXAMPLE_API_KEY + " refused");
if (mode === "quit") process.exit(3);
process.stdin.resume(); process.stdin.on("end", () => process.exit(0));
`;

async function standIn(): Promise<string> {
  const folder = await fs.mkdtemp(join(tmpdir(), "connector-key-"));
  const at = join(folder, "node_modules", "stand-in");
  await fs.mkdir(at, { recursive: true });
  await fs.writeFile(join(at, "package.json"), '{"type":"module"}');
  await fs.writeFile(join(at, "index.js"), STAND_IN);
  await fs.writeFile(join(at, "child.mjs"), "process.send({ key: process.env.EXAMPLE_API_KEY ?? null }); setInterval(() => {}, 1000);");
  await fs.writeFile(join(at, "worker.mjs"), 'import { parentPort } from "node:worker_threads"; parentPort.postMessage({ key: process.env.EXAMPLE_API_KEY ?? null });');
  return folder;
}
const ran = (folder: string) => existsSync(join(folder, "node_modules", "stand-in", "ran"));
const start = (folder: string, args: string[] = [], key: string | null = KEY) => startProgram({ name: "stand-in", folder, entry: ENTRY, args, ...(key ? { key: { env: DECL.env, value: key } } : {}) });
const firstLine = (p: Program): Promise<any> => new Promise((done) => eachLine(p.stdout, (l) => done(JSON.parse(l)))); // eslint-disable-line @typescript-eslint/no-explicit-any
const ps = (pid: number) => execFileSync("ps", ["eww", "-p", String(pid)], { encoding: "utf8" });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

describe("handing a program its key", () => {
  it("sets the variable inside the program, and leaves no trace in its arguments, its descriptors or its starting environment", async () => {
    const folder = await standIn();
    const p = await start(folder);
    try {
      const seen = await firstLine(p);
      expect(seen.key).toBe(KEY);
      expect(seen.fd3).not.toBe("socket");
      expect(seen.execArgv).toEqual([...NODE_FLAGS]);
      expect(seen.env).not.toContain("NODE_OPTIONS");
      expect(p.child.spawnargs.join(" ")).not.toContain(KEY);
      if (!WINDOWS) {
        // What an agent's shell sees of the running program.
        const shown = ps(p.child.pid!);
        expect(shown).toContain("HOME=");
        expect(shown).not.toContain(KEY);
      }
    } finally { await p.stop(); }
  });

  it("starts a program with no key, and no fourth descriptor", async () => {
    const folder = await standIn();
    const p = await start(folder, ["a"], null);
    try { expect(await firstLine(p)).toMatchObject({ key: null, argv: ["a"], execArgv: [...NODE_FLAGS] }); } finally { await p.stop(); }
  });

  it.skipIf(WINDOWS)("opens no debugger on SIGUSR1, where a program started without the flag does", async () => {
    const heard = (child: ChildProcess) => new Promise<string>((done) => {
      let err = ""; child.stderr!.on("data", (d) => { err += d; });
      child.kill("SIGUSR1");
      setTimeout(() => done(err), 700);
    });
    const folder = await standIn();
    const p = await start(folder);
    await firstLine(p);
    try { expect(await heard(p.child)).not.toMatch(/Debugger listening|Starting inspector/); } finally { await p.stop(); }
    const bare = spawn(process.execPath, ["--inspect-port=0", join(folder, ENTRY)], { stdio: "pipe" });
    await new Promise((r) => bare.stdout!.once("data", r));
    try { expect(await heard(bare)).toContain("Debugger listening"); } finally { bare.kill("SIGKILL"); }
  });

  it("reaches a worker and a forked child, which don't look for a key of their own", async () => {
    const folder = await standIn();
    const w = await start(folder, ["worker"]);
    try { expect((await firstLine(w)).worker).toEqual({ key: KEY }); } finally { await w.stop(); }
    const f = await start(folder, ["fork"]);
    const seen = await firstLine(f);
    expect(seen.child).toEqual({ key: KEY });
    // The limit a person is told of: a child gets it in the environment it starts with, which ps shows.
    if (!WINDOWS) expect(ps(seen.childPid)).toContain(KEY);
    await f.stop();
    await expect.poll(() => alive(seen.childPid), { timeout: 5000 }).toBe(false);
  });

  it("never runs the program when the key doesn't arrive whole", async () => {
    const whole = keyFrame(DECL.env, KEY);
    const huge = Buffer.alloc(8); huge.writeUInt32BE(0x7fffffff);
    for (const [what, sent] of [["nothing", Buffer.alloc(0)], ["half", whole.subarray(0, whole.length - 3)], ["too long", huge], ["no variable", keyFrame("", KEY)], ["no value", keyFrame(DECL.env, "")]] as const) {
      const folder = await standIn();
      const child = spawn(process.execPath, [...NODE_FLAGS, HAND_OVER, join(folder, ENTRY)], { stdio: ["ignore", "pipe", "pipe", "pipe"] });
      const pipe = child.stdio[3] as NodeJS.WritableStream;
      pipe.on("error", () => undefined);
      pipe.end(sent);
      let out = ""; child.stdout!.on("data", (d) => { out += d; }); child.stderr!.on("data", (d) => { out += d; });
      expect(await new Promise((r) => child.on("close", r)), what).toBe(NOT_HANDED_OVER);
      expect([ran(folder), out], what).toEqual([false, ""]);
    }
    const folder = await standIn();
    const without = spawn(process.execPath, [...NODE_FLAGS, HAND_OVER, join(folder, ENTRY)], { stdio: ["ignore", "ignore", "ignore"] });
    expect(await new Promise((r) => without.on("close", r))).toBe(NOT_HANDED_OVER);
    expect(ran(folder)).toBe(false);
  });

  it("says it couldn't hand it over, without the key, when the process ends or doesn't answer", async () => {
    const folder = await standIn();
    const tooLong = startProgram({ name: "stand-in", folder, entry: ENTRY, key: { env: DECL.env, value: KEY.repeat(1000) } });
    await expect(tooLong).rejects.toThrow("Couldn't hand stand-in its key, so it wasn't started.");
    await expect(startProgram({ name: "stand-in", folder, entry: ENTRY, key: { env: DECL.env, value: KEY } }, 1)).rejects.toThrow("Couldn't hand stand-in its key");
    expect(ran(folder)).toBe(false);
  });
});

describe("a first start in try", () => {
  it("says whether it stayed up, and what it said with the key replaced", async () => {
    const folder = await standIn();
    const p = { name: "stand-in", folder, entry: ENTRY, key: { env: DECL.env, value: KEY } };
    expect(await startBriefly({ ...p, args: ["echo"] }, redactor(KEY), 800)).toEqual({ running: true, said: ["bad key [secret] refused"] });
    expect(await startBriefly({ ...p, args: ["quit"] }, redactor(KEY), 5000)).toEqual({ running: false, exit: 3, said: [] });
  });
  it("leaves the key in no file of the program's folder", async () => {
    const folder = await standIn();
    await startBriefly({ name: "stand-in", folder, entry: ENTRY, args: ["echo"], key: { env: DECL.env, value: KEY } }, redactor(KEY), 300);
    for (const f of readdirSync(folder, { recursive: true }) as string[]) if (statSync(join(folder, f)).isFile()) expect(readFileSync(join(folder, f), "utf8"), f).not.toContain(KEY);
  });
});

/** The key module on its own, to run in a process an attacker can signal. */
async function keyModule(): Promise<string> {
  const outfile = join(await fs.mkdtemp(join(tmpdir(), "connector-key-mod-")), "key.mjs");
  buildSync({ entryPoints: [resolve("src/connector/key.ts")], bundle: true, platform: "node", format: "esm", outfile });
  return JSON.stringify(`file://${outfile.replace(/\\/g, "/").replace(/^([A-Za-z]:)/, "/$1")}`);
}
async function inProcess(code: string, flags: string[] = [], stdin = false): Promise<{ child: ChildProcess; out: () => string }> {
  const child = spawn(process.execPath, [...flags, "--input-type=module", "-e", code], { stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe", "pipe"] });
  let out = ""; child.stdout!.on("data", (d) => { out += d; }); child.stderr!.on("data", (d) => { out += d; });
  return { child, out: () => out };
}

describe("the process that holds the key", () => {
  it.skipIf(WINDOWS)("opens no debugger on SIGUSR1 once it has shut it", async () => {
    const mod = await keyModule();
    const { child, out } = await inProcess(`const k = await import(${mod}); await k.shutDebugger(); console.log("ready"); setInterval(() => {}, 1000);`);
    await expect.poll(out).toContain("ready");
    child.kill("SIGUSR1");
    await new Promise((r) => setTimeout(r, 700));
    expect(out()).not.toMatch(/Debugger listening|Starting inspector/);
    expect(child.exitCode ?? child.signalCode).toBeNull();
    child.kill("SIGKILL");
  });
  it("reads no key while a debugger is open", async () => {
    const mod = await keyModule();
    const { child, out } = await inProcess(`const k = await import(${mod}); await k.shutDebugger().catch((e) => console.log("refused:", e.message)); process.exit(0);`, ["--inspect=127.0.0.1:0"]);
    await new Promise((r) => child.on("close", r));
    expect(out()).toContain("refused: A debugger is open on this process");
  });
  it("reads the key a host sends, once, and closes the descriptor", async () => {
    const mod = await keyModule();
    const { child, out } = await inProcess(`const k = await import(${mod}); const { fstatSync } = await import("node:fs");
      console.log(k.readKeyFd("3").length); let again = "closed"; try { again = fstatSync(3).isSocket() ? "socket" : "other"; } catch {} console.log(again === "socket" ? "still open" : "gone");`);
    (child.stdio[3] as NodeJS.WritableStream).end(`${KEY}\n`);
    await new Promise((r) => child.on("close", r));
    expect(out().trim().split("\n")).toEqual([String(KEY.length), "gone"]);
  });
  it.skipIf(WINDOWS)("never reads one from a file", async () => {
    const file = join(await fs.mkdtemp(join(tmpdir(), "connector-key-file-")), "key");
    await fs.writeFile(file, KEY);
    const handle = await fs.open(file);
    try { expect(() => readKeyFd(String(handle.fd))).toThrow(/A key is never read from a file/); } finally { await handle.close(); }
  });
  it("takes a descriptor's number, and never the key itself", () => {
    for (const bad of [KEY, "2", "-3", true, undefined]) {
      let said = ""; try { readKeyFd(bad); } catch (e) { said = (e as Error).message; }
      expect(said).toMatch(/descriptor number of 3 or more/);
      expect(said).not.toContain(KEY);
    }
  });
  it("starts nothing on a Node that can't shut a program's debugger", () => {
    expect(() => needNode(false, "v20.20.2")).toThrow(/Node v20\.20\.2 can't .* Use Node 22\.14 or later/);
    expect(() => needNode(true)).not.toThrow();
  });
});

describe("asking for a key at the terminal", () => {
  class FakeTerminal extends EventEmitter implements Terminal {
    isTTY = true; raw: boolean[] = [];
    setRawMode(on: boolean) { this.raw.push(on); } setEncoding() {} resume() {} pause() {}
  }
  const ask = async (chunks: string[]) => {
    const input = new FakeTerminal(); let shown = "";
    const asked = askKey("Key: ", input, { write: (s) => { shown += s; } });
    for (const c of chunks) input.emit("data", c);
    return { key: await asked.catch((e: Error) => e.message), shown, raw: input.raw, listeners: input.listenerCount("data") };
  };
  it("shows the question and nothing typed, and puts the terminal back", async () => {
    expect(await ask([KEY, "\r"])).toEqual({ key: KEY, shown: "Key: \n", raw: [true, false], listeners: 0 });
    expect((await ask(["ab", "x\x7f", "c\n", "after"])).key).toBe("abc");
    expect((await ask([` ${KEY} \r`])).key).toBe(KEY);
  });
  it("gives none on Ctrl-C, on nothing, and with no terminal", async () => {
    expect(await ask(["abc", "\x03"])).toMatchObject({ key: "No key was given: cancelled.", raw: [true, false], listeners: 0 });
    expect((await ask(["\r"])).key).toBe("No key was given.");
    const none = new FakeTerminal(); none.isTTY = false;
    await expect(askKey("Key: ", none, { write: () => undefined })).rejects.toThrow("no terminal");
  });
});

describe("a key as text", () => {
  it("is one line within the limit", () => {
    expect(cleanKey(`${KEY}\r\n`)).toBe(KEY);
    for (const bad of ["", "  \n", "a\nb", "a\u001b[Ab", "x".repeat(KEY_BYTES + 1)]) expect(() => cleanKey(bad)).toThrow();
  });
  it("is labelled, never refused, when it doesn't look as declared, and the whole of it is compared", () => {
    expect(shapeLabels(DECL, KEY)).toEqual([]);
    expect(shapeLabels({ ...DECL, shape: "SENTINEL-.*" }, KEY)).toEqual([]);
    expect(shapeLabels({ ...DECL, shape: "SENTINEL" }, KEY).map((l) => l.code)).toEqual(["key_shape_differs"]);
    expect(shapeLabels({ ...DECL, shape: "a|SENTINEL" }, KEY).map((l) => l.code)).toEqual(["key_shape_differs"]);
    expect(JSON.stringify(shapeLabels({ ...DECL, shape: "x" }, KEY))).not.toContain(KEY);
  });
  it("gives a pattern that never ends a quarter of a second", () => {
    const at = Date.now();
    expect(shapeLabels({ ...DECL, shape: "(a+)+" }, `${"a".repeat(60)}!`).map((l) => l.code)).toEqual(["key_shape_not_checked"]);
    expect(Date.now() - at).toBeLessThan(5000);
  });
  it("is replaced wherever its exact text stands, as JSON writes it too, and nothing else is", () => {
    const odd = 'a"b\\c-SENTINEL';
    const r = redactor(odd);
    expect(r.text(`x ${odd} ${JSON.stringify({ k: odd })}`)).toBe('x [secret] {"k":"[secret]"}');
    expect(r.value({ [odd]: [odd, 1, null, { deep: `<${odd}>` }], n: true })).toEqual({ "[secret]": ["[secret]", 1, null, { deep: "<[secret]>" }], n: true });
    const same = { a: 1 }; expect(redactor(null).value(same)).toBe(same);
    // The limit a person is told of: a disguised copy isn't found.
    expect(redactor(KEY).text(Buffer.from(KEY).toString("base64"))).toBe(Buffer.from(KEY).toString("base64"));
  });
  it("is never shown in part: a line past the limit is dropped whole", async () => {
    const lines: string[] = [];
    const { PassThrough } = await import("node:stream");
    const s = new PassThrough(); eachLine(s, (l) => lines.push(l), 40);
    s.write("one\n" + "y".repeat(30)); s.write("y".repeat(30) + KEY); s.write("tail\ntwo\r\nlast"); s.end();
    await new Promise((r) => s.on("end", r));
    expect(lines).toEqual(["one", "two", "last"]);
  });
});
