/**
 * Starting a connector's program so that it runs beside the host, with its key when it has one.
 *
 * - **What starts:** the installed copy's entry, whose files were just re-hashed (`verifyInstalled`), by this
 *   Node at its absolute path, never through a shell. Its environment is built here (`serverEnvironment`).
 * - **The key goes through a pipe, not the environment it starts with.** `ps` shows any program of the same
 *   person the environment a program started with. So Node first runs a few lines of ours (`HAND_OVER`),
 *   which read the key from descriptor 3, set the declared variable inside the process, close the
 *   descriptor and answer; only then does the program's own code load.
 * - **Those lines are in an argument, not a file.** They ship inside this bundle, and nobody can change them
 *   on disk. The argument holds no key.
 * - **It fails closed.** When any step of that fails, the process ends before the program's code runs, and
 *   `startProgram` rejects.
 * - **No debugger:** `--disable-sigusr1`, and no NODE_OPTIONS is passed on.
 * - **Stopping it** stops the process group it leads, so what it started goes with it; on Windows, its tree.
 *
 * While the program runs, it, everything it loads and everything it starts can read the key. A child it
 * starts gets the variable in the environment it starts with, where `ps` does show it.
 */

import { execFile, spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import type { Duplex, Readable, Writable } from "node:stream";
import { KEY_BYTES, KeyError, type Redact } from "./key.js";
import { cleanLine } from "./sign-in.js";
import { NODE_FLAGS, toolEnvironment } from "./tools.js";

const KEY_FD = 3;
/** What the process exits with when it couldn't take its key. Nothing of the program ran. */
export const NOT_HANDED_OVER = 78;

/**
 * Runs in the program's process, before the program. Not in its worker threads, which Node starts with the same
 * arguments and which share the variable already; and it takes itself out of the arguments a forked child would inherit.
 */
const HAND_OVER_SOURCE = `
import { closeSync, readSync, writeSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
if (isMainThread) {
  try {
    const until = Date.now() + 10000, pause = new Int32Array(new SharedArrayBuffer(4));
    const read = (n) => {
      const b = Buffer.alloc(n);
      for (let at = 0; at < n;) {
        let got;
        try { got = readSync(${KEY_FD}, b, at, n - at, null); }
        catch (e) { if (e.code !== "EAGAIN" || Date.now() > until) throw e; Atomics.wait(pause, 0, 0, 5); continue; }
        if (!got) throw new Error("ended early");
        at += got;
      }
      return b;
    };
    const size = read(4).readUInt32BE(0);
    if (size < 3 || size > ${KEY_BYTES + 128}) throw new Error("size");
    const body = read(size), cut = body.indexOf(10);
    if (cut < 1) throw new Error("shape");
    const name = body.toString("utf8", 0, cut), value = body.toString("utf8", cut + 1);
    body.fill(0);
    process.env[name] = value;
    if (!value || process.env[name] !== value) throw new Error("not set");
    process.execArgv = process.execArgv.filter((a) => !a.startsWith("--import=data:text/javascript,"));
    writeSync(${KEY_FD}, "k");
    closeSync(${KEY_FD});
  } catch { process.exit(${NOT_HANDED_OVER}); }
}
`;
export const HAND_OVER = `--import=data:text/javascript,${encodeURIComponent(HAND_OVER_SOURCE)}`;

/** The variable and its value, with their length first, so the reader needs no end of file. */
export function keyFrame(env: string, key: string): Buffer {
  const body = Buffer.from(`${env}\n${key}`, "utf8");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length);
  const frame = Buffer.concat([size, body]);
  body.fill(0);
  return frame;
}

/** What a tool runs with, and a temp folder and a language for one that stays running. */
export function serverEnvironment(cwd: string): NodeJS.ProcessEnv {
  const base = toolEnvironment(cwd);
  if (process.platform === "win32") return base;
  return { ...base, ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}), LANG: process.env.LANG ?? "en_US.UTF-8" };
}

export interface Program { child: ChildProcess; stdin: Writable; stdout: Readable; stderr: Readable; stop(): Promise<void> }
export interface ProgramStart {
  /** The program's name for a person. */
  name: string;
  /** The installed copy's folder, just verified, and the entry under it. */
  folder: string;
  entry: string;
  args?: readonly string[];
  key?: { env: string; value: string };
}

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

/** Stop a program and what it started: asked first, then ended after two seconds. */
export async function stopProgram(child: ChildProcess, graceMs = 2000): Promise<void> {
  const { pid } = child;
  if (pid === undefined) return;
  const ended = new Promise<void>((resolve) => { if (running(child)) child.once("exit", () => resolve()); else resolve(); });
  if (process.platform === "win32") {
    // Windows has no process group to signal, and ends what a program started only when asked for the tree.
    if (running(child)) await new Promise<void>((resolve) => execFile(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve()));
    if (running(child)) child.kill();
    return ended;
  }
  const signal = (s: NodeJS.Signals | 0): boolean => { try { process.kill(-pid, s); return true; } catch { return false; } };
  signal("SIGTERM");
  const until = Date.now() + graceMs;
  // The group may outlive the program that led it: what it started is ended too.
  while (Date.now() < until && signal(0)) await new Promise((r) => setTimeout(r, 20));
  signal("SIGKILL");
  return ended;
}

/**
 * Start the program, and resolve once its own code may run: at once without a key, and with one only after
 * the process says it has it. Rejects, with nothing of the program run, when the key couldn't be handed over.
 */
export async function startProgram(p: ProgramStart, timeoutMs = 15_000): Promise<Program> {
  const child = spawn(process.execPath, [...NODE_FLAGS, ...(p.key ? [HAND_OVER] : []), join(p.folder, ...p.entry.split("/")), ...(p.args ?? [])], {
    cwd: p.folder,
    env: serverEnvironment(p.folder),
    stdio: p.key ? ["pipe", "pipe", "pipe", "pipe"] : ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  // A program that ends while it's written to is heard as its exit, not as a broken pipe.
  child.stdin!.on("error", () => undefined);
  // This process ending in any way it can still act on ends the program too.
  const last = () => { if (child.pid !== undefined && running(child)) try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch { /* gone */ } };
  process.once("exit", last);
  child.once("exit", () => process.off("exit", last));
  const program: Program = { child, stdin: child.stdin!, stdout: child.stdout!, stderr: child.stderr!, stop: () => stopProgram(child) };
  await new Promise<void>((resolve, reject) => {
    child.once("error", (e) => reject(new Error(`Couldn't start ${p.name}: ${(e as NodeJS.ErrnoException).code ?? "unknown error"}.`)));
    if (!p.key) { child.once("spawn", () => resolve()); return; }
    const pipe = child.stdio[KEY_FD] as Duplex;
    const failed = () => { clearTimeout(timer); pipe.destroy(); void program.stop(); reject(new KeyError(`Couldn't hand ${p.name} its key, so it wasn't started.`)); };
    const timer = setTimeout(failed, timeoutMs);
    child.once("exit", failed);
    pipe.on("error", failed);
    pipe.once("end", failed);
    pipe.once("data", () => {
      clearTimeout(timer);
      child.off("exit", failed);
      pipe.off("end", failed);
      pipe.off("error", failed);
      pipe.on("error", () => undefined);
      pipe.destroy();
      resolve();
    });
    const frame = keyFrame(p.key.env, p.key.value);
    pipe.write(frame, () => frame.fill(0));
  });
  return program;
}

export interface FirstStart { running: boolean; exit?: number | null; said: string[] }

/** Start the program with its key, watch it for a moment, and stop it: did it take the key, and did it stay up. */
export async function startBriefly(p: ProgramStart, redact: Redact, ms = 3000): Promise<FirstStart> {
  const program = await startProgram(p);
  const said: string[] = [];
  eachLine(program.stderr, (l) => { const line = cleanLine(redact.text(l)); if (line && said.length < 20) said.push(line); });
  program.stdout.resume();
  const { child } = program;
  if (running(child)) await new Promise<void>((resolve) => { const t = setTimeout(resolve, ms); child.once("close", () => { clearTimeout(t); resolve(); }); });
  const up = running(child);
  await program.stop();
  return up ? { running: true, said } : { running: false, exit: child.exitCode, said };
}

/** Whole lines of a stream, each at most 64 KiB; a longer one is dropped whole, so no part of it is shown. */
export function eachLine(stream: Readable, line: (s: string) => void, cap = 64 * 1024): void {
  let rest = "", skipping = false;
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    const parts = (rest + chunk).split("\n");
    rest = parts.pop() ?? "";
    for (const part of parts) {
      if (skipping) { skipping = false; continue; }
      if (part.length <= cap) line(part.replace(/\r$/, ""));
    }
    if (rest.length > cap) { rest = ""; skipping = true; }
  });
  stream.on("end", () => { if (rest && !skipping) line(rest); rest = ""; });
}
