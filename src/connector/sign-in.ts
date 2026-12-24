/**
 * `connector.sign_in` with `mode: own`: a connector's tool signs in with its own login, when the person asks.
 *
 * Nothing here holds a token: the tool writes its sign-in where it always does.
 *
 * - **What it runs:** the installed copy, re-hashed first, by this Node, with the connector's
 *   declared `login` (or `logout`), from that entry of the list, plus the flags of the options the person chose.
 *   An option whose flag isn't one plain argument is never offered.
 * - **What it shows:** each line the tool prints, cleaned of control characters, as a `progress` step
 *   for the person to read; a tool's device code often arrives as prose, and prose is never parsed. A
 *   web address in a line becomes an `auth_url` step only when it is https on a host the connector names
 *   (the entry's `hosts`): each new one, up to three.
 * - **How it ends:** exit 0 is signed in; anything else, or ten minutes, or a cancel, is not, and says so.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { NODE_FLAGS, toolEnvironment, verifyInstalled } from "./tools.js";

/** One step the person sees. */
export type SignInStep = { type: "progress"; message: string } | { type: "auth_url"; url: string; instructions?: string; opened: false };

/** A printed line, as a person may read it: escapes and control characters gone, at most 300 characters. */
export function cleanLine(line: string): string {
  return line
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .trim()
    .slice(0, 300);
}

/** The first https address on a declared host in a line, or none. */
export function declaredUrl(line: string, hosts: readonly string[]): string | null {
  for (const m of line.matchAll(/https:\/\/[^\s"'<>`]+/g)) {
    try {
      const u = new URL(m[0].replace(/[.,;:)\]]+$/, ""));
      if (u.protocol === "https:" && !u.username && !u.password && !u.port && hosts.includes(u.hostname)) return u.href;
    } catch { /* not an address */ }
  }
  return null;
}

export type Spawner = (entry: string, args: string[], cwd: string) => ChildProcess;
export const spawnTool: Spawner = (entry, args, cwd) =>
  spawn(process.execPath, [...NODE_FLAGS, entry, ...args], { cwd, stdio: ["ignore", "pipe", "pipe"], env: toolEnvironment(cwd), windowsHide: true });

export interface SignInEnd { exit: number | null; cancelled: boolean; timed_out: boolean }
export interface SignInRun { version: string; done: Promise<SignInEnd>; cancel(): void }

/**
 * Run the installed copy's login or logout once, streaming its lines as steps. Refuses before running
 * anything when no copy is installed or a byte of it changed. `args` are the declared argv and the chosen
 * options' flags, already checked against the declaration.
 */
export async function runOwnLogin(
  tools: string, id: string, entry: string, args: string[], hosts: readonly string[], step: (s: SignInStep) => void,
  opts: { spawner?: Spawner; timeoutMs?: number } = {},
): Promise<SignInRun> {
  const check = await verifyInstalled(tools, id);
  if (!check.ok) throw new Error(check.why === "none" ? `${id} isn't installed: run \`ideaspaces connector get\` first.` : `The installed ${id} changed on disk: get it again first.`);
  const child = (opts.spawner ?? spawnTool)(join(check.folder, ...entry.split("/")), args, check.folder);
  let lines = 0, cancelled = false, timedOut = false;
  const urls = new Set<string>();
  const show = (raw: string) => {
    const line = cleanLine(raw);
    if (!line || lines >= 100) return;
    lines++;
    // Each new address on a declared host, up to three: a tool may print the bare page first and the one
    // with the code filled in after it.
    const url = declaredUrl(line, hosts);
    if (url && !urls.has(url) && urls.size < 3) { urls.add(url); step({ type: "auth_url", url, instructions: line, opened: false }); }
    else step({ type: "progress", message: line });
  };
  const read = (stream: NodeJS.ReadableStream | null) => {
    let rest = "";
    stream?.setEncoding?.("utf8");
    stream?.on("data", (chunk: string) => {
      rest += chunk;
      if (rest.length > 64 * 1024) rest = rest.slice(-64 * 1024);
      const parts = rest.split(/\r?\n|\r/);
      rest = parts.pop() ?? "";
      for (const raw of parts) show(raw);
    });
    // The last line, printed without a newline before the tool exits.
    stream?.on("end", () => { if (rest) show(rest); rest = ""; });
  };
  read(child.stdout);
  read(child.stderr);
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGTERM"); }, opts.timeoutMs ?? 10 * 60_000);
  const done = new Promise<SignInEnd>((resolve) => {
    child.on("error", () => { clearTimeout(timer); resolve({ exit: null, cancelled, timed_out: timedOut }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ exit: typeof code === "number" ? code : null, cancelled, timed_out: timedOut }); });
  });
  return { version: check.installed.version, done, cancel: () => { cancelled = true; child.kill("SIGTERM"); } };
}
