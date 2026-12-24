/**
 * `connector.run.status`: is a connector's tool signed in, asked of the tool itself, when someone asks.
 *
 * - **What it runs:** the installed copy, re-hashed first (`verifyInstalled`), by this Node, with the
 *   argv the connector declares (`connector.run.status.argv`). Never a program found on
 *   the machine, never a shell.
 * - **What it reads:** the exit code and both streams, as JSON only: a tool may print its answer on
 *   either. "Not connected" is what the declaration types as such, and is read first; "connected" is
 *   exit 0 with a JSON object on stdout; anything else is "can't check", with its exit code, never a guess.
 * - **What it gives:** missing, changed, another_program, connected, not_connected or cant_check, and who, as one
 *   clean line. A value shaped like a secret is dropped, whatever field it stood in.
 * - **What it costs:** it sends the person's sign-in to the tool's service, and the tool may refresh it.
 */

import { execFile } from "node:child_process";
import { join } from "node:path";
import { findSecretValues, type GetDeclaration, type StatusDeclaration } from "@ideaspaces/protocol/connector";
import { oneLine } from "./words.js";
import { NODE_FLAGS, toolEnvironment, verifyInstalled } from "./tools.js";

export type StatusAnswer =
  | { state: "missing" }
  | { state: "changed" }
  | { state: "another_program"; holds: string }
  | { state: "connected"; version: string; as?: string }
  | { state: "not_connected"; version: string }
  | { state: "cant_check"; version: string; why: string; exit: number | null };

export interface Ran { exit: number | null; stdout: string; stderr: string; timed_out: boolean }
export type Runner = (entry: string, argv: string[], cwd: string) => Promise<Ran>;

const CAP = 256 * 1024;
export const runTool: Runner = (entry, argv, cwd) => new Promise((resolve) => {
  execFile(process.execPath, [...NODE_FLAGS, entry, ...argv], { cwd, timeout: 30_000, maxBuffer: CAP, env: toolEnvironment(cwd), windowsHide: true }, (error, stdout, stderr) => {
    const e = error as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean; signal?: string }) | null;
    const exit = !e ? 0 : typeof e.code === "number" ? e.code : null;
    resolve({ exit, stdout: String(stdout), stderr: String(stderr), timed_out: !!e?.killed || e?.signal === "SIGTERM" });
  });
});

const jsonObject = (text: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(text.trim());
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
};

/** Who is signed in, as one line a person may read; nothing for a value shaped like a secret. */
function nameToShow(value: unknown): string | undefined {
  if (typeof value !== "string" || findSecretValues(value, "").length) return undefined;
  const line = oneLine(value).trim().slice(0, 200);
  return line || undefined;
}

/** What one run says, by the declaration's types only. */
export function readStatus(decl: StatusDeclaration, version: string, ran: Ran): StatusAnswer {
  if (ran.timed_out) return { state: "cant_check", version, why: "it didn't answer within 30 seconds", exit: null };
  const n = decl.not_connected;
  if (n && ran.exit === n.exit) {
    const holds = (said: Record<string, unknown> | null) => !!said && Object.entries(n.json).every(([k, v]) => said[k] === v);
    if (holds(jsonObject(ran.stdout)) || holds(jsonObject(ran.stderr))) return { state: "not_connected", version };
  }
  if (ran.exit === 0) {
    const out = jsonObject(ran.stdout);
    if (!out) return { state: "cant_check", version, why: "it answered, but not with JSON", exit: 0 };
    const as = decl.as ? nameToShow(out[decl.as]) : undefined;
    return { state: "connected", version, ...(as ? { as } : {}) };
  }
  return { state: "cant_check", version, why: ran.exit === null ? "it stopped without an exit code" : `it exited ${ran.exit}`, exit: ran.exit };
}

/** Re-hash the installed copy, then run its declared status once and read it by type. */
export async function toolStatus(tools: string, id: string, get: GetDeclaration, decl: StatusDeclaration, run: Runner = runTool): Promise<StatusAnswer> {
  const check = await verifyInstalled(tools, id, get);
  if (!check.ok) return check.why === "another_program" ? { state: "another_program", holds: check.holds } : { state: check.why === "none" ? "missing" : "changed" };
  return readStatus(decl, check.installed.version, await run(join(check.folder, ...get.run.entry.split("/")), decl.argv, check.folder));
}
