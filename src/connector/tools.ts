/**
 * Where a connector's tool is installed, and how it is switched.
 *
 * - **Its own folder:** `<tools>/<id>/<version>-<platform>-<arch>/`, in a folder the host names with
 *   `--into` (an app keeps it in its own data, where no agent's file tool reaches). `current.json` names
 *   the version in use; it is replaced whole, never edited.
 * - **Staged, then switched:** a new version is unpacked into a staging folder, its every file hashed,
 *   and its program run once with `--version` by this Node. Only if that answers with the version does
 *   the folder move into place and `current.json` change. The version before stays, so a failed switch
 *   leaves the working one; older ones are removed.
 * - **Checked before a run:** `verifyInstalled` re-hashes every file against the list written at
 *   install. A changed byte, even with its time restored, is "changed on disk", and the copy isn't run
 *   until it is installed again. The record also says which package it is and whose, and a connector that
 *   names another one doesn't run it, whatever the folder is called.
 * - **Removes only what it made:** version folders, staging folders and its own record. A folder that holds
 *   anything else and no record of ours is somebody's work, and nothing is installed into it.
 */

import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { constants, promises as fs } from "node:fs";
import { join } from "node:path";
import { installInto, plan, type HoleDeps, type GetDeclaration, type Plan } from "./get-npm.js";

export const TOOL_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const CURRENT = "current.json";
const FILES = ".files.json";

/** Before the script, on every Node this starts: no debugger for another process of the same person to open. */
export const NODE_FLAGS: readonly string[] = ["--disable-sigusr1"];

/** Every program is started with those flags, so a Node that doesn't know them starts none, and says why. */
export function needNode(knows = process.allowedNodeEnvironmentFlags.has("--disable-sigusr1"), version = process.version): void {
  if (!knows) throw new Error(`This runs a connector's program, and Node ${version} can't start one with its debugger switched off, which would let other programs read what it holds. Use Node 22.14 or later.`);
}

/** Whose program it is: the package, and the repository its build record named, by its lasting ids. */
export interface Program { package: string; repository: string; owner_id: string; repository_id: string }
export interface Installed { version: string; at: number; files: number; folder: string; program?: Program }

const programOf = (get: GetDeclaration): Program => ({ package: get.package, repository: get.publisher.repository, owner_id: String(get.publisher.owner_id), repository_id: String(get.publisher.repository_id) });
/** The same package from the same repository. Its address may change; its ids don't. */
const sameProgram = (a: Program | undefined, b: Program): boolean => !!a && a.package === b.package && a.owner_id === b.owner_id && a.repository_id === b.repository_id;
const nameProgram = (p: Program | undefined): string => (p ? `${p.package} from ${p.repository}` : "a program with no record of whose it is");

/** The names this command makes in a tool's folder, and the only ones it removes. */
const OURS = /^(?:\d+\.\d+\.\d+-[a-z0-9]+-[a-z0-9]+|\.staging-[0-9a-f]{12}|\.old-[0-9a-f]{12}|\.current\.json-[0-9a-f]{12}|current\.json)$/;

export const slot = (version: string, platform = process.platform, arch = process.arch) => `${version}-${platform}-${arch}`;

/** The version in use, from `current.json`; null when none is installed or the record can't be read. */
export async function installedTool(tools: string, id: string): Promise<Installed | null> {
  if (!TOOL_ID.test(id)) return null;
  try {
    const v = JSON.parse(await fs.readFile(join(tools, id, CURRENT), "utf8")) as Partial<Installed>;
    return typeof v.version === "string" && VERSION.test(v.version) && typeof v.at === "number" && typeof v.files === "number" && v.folder === slot(v.version)
      ? (v as Installed) : null;
  } catch { return null; }
}

async function walk(dir: string, rel = "", out: string[] = []): Promise<string[]> {
  for (const e of (await fs.readdir(join(dir, rel), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(dir, p, out);
    else if (e.isFile() && p !== FILES) out.push(p);
    else if (!e.isFile() && !e.isDirectory()) throw new Error(`${p} is neither a file nor a folder`);
  }
  return out;
}

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
async function hashFile(path: string): Promise<string> {
  const handle = await fs.open(path, OPEN_FLAGS);
  try {
    if (!(await handle.stat()).isFile()) throw new Error("not a regular file");
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

async function hashes(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const p of await walk(dir)) out[p] = await hashFile(join(dir, ...p.split("/")));
  return out;
}

export type Verified = { ok: true; installed: Installed; folder: string } | NotRunnable;
export type NotRunnable = { ok: false; why: "none" | "changed_on_disk" } | { ok: false; why: "another_program"; holds: string };

/** Why an installed copy isn't run, for a person, with what to do. */
export function notRunnable(id: string, v: NotRunnable): string {
  if (v.why === "none") return `${id} isn't installed: run \`ideaspaces connector get\` first.`;
  if (v.why !== "another_program") return `The installed ${id} changed on disk: get it again first.`;
  return `The folder ${id} holds ${v.holds}, not the program this connector names, so it wasn't run. Give this connector's program a folder of its own with --tool.`;
}

/** The installed copy is the program `get` names, and every file is the one written at install: a changed, added or missing one is "changed on disk". */
export async function verifyInstalled(tools: string, id: string, get: GetDeclaration): Promise<Verified> {
  const installed = await installedTool(tools, id);
  if (!installed) return { ok: false, why: "none" };
  if (!sameProgram(installed.program, programOf(get))) return { ok: false, why: "another_program", holds: nameProgram(installed.program) };
  const folder = join(tools, id, installed.folder);
  try {
    const want = JSON.parse(await fs.readFile(join(folder, FILES), "utf8")) as Record<string, string>;
    const got = await hashes(folder);
    const same = Object.keys(want).length === Object.keys(got).length && Object.entries(want).every(([p, h]) => got[p] === h);
    return same ? { ok: true, installed, folder } : { ok: false, why: "changed_on_disk" };
  } catch { return { ok: false, why: "changed_on_disk" }; }
}

/**
 * The environment a tool runs with: the person's home, so it finds its own sign-in; a system PATH, so it
 * can open the browser; nothing else of this process's environment.
 */
export function toolEnvironment(cwd: string): NodeJS.ProcessEnv {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot ?? "C:\\Windows";
    const pick = (k: string) => (process.env[k] ? { [k]: process.env[k] } : {});
    return { SystemRoot: root, PATH: `${root}\\System32;${root}`, ...pick("USERPROFILE"), ...pick("APPDATA"), ...pick("LOCALAPPDATA"), ...pick("TEMP"), ...pick("TMP"), HOME: process.env.USERPROFILE ?? cwd, NODE_ENV: "production" };
  }
  return { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? cwd, NODE_ENV: "production" };
}

/** Run the program once, by this Node, with `--version`; it answers with the version or the switch doesn't happen. */
export type SmokeCheck = (entry: string, cwd: string, version: string) => Promise<boolean>;
export const versionAnswers: SmokeCheck = (entry, cwd, version) => new Promise((resolve) => {
  execFile(process.execPath, [...NODE_FLAGS, entry, "--version"], { cwd, timeout: 60_000, maxBuffer: 64 * 1024, env: toolEnvironment(cwd), windowsHide: true },
    (error, stdout) => resolve(!error && String(stdout).split(/\s+/).includes(version)));
});

export interface InstallResult {
  /** The program's folder under `--into`. */
  tool: string;
  installed: string;
  folder: string;
  downloaded_bytes: number;
  files: number;
  scripts_run: 0;
  /** How the new copy was checked before it was switched in: `version`, or `none` (labelled in the plan). */
  checked: "version" | "none";
  plan: Plan;
}

/** The connector's `run.check`, as this install does it: a word it doesn't know runs nothing, labelled. */
export const runCheckOf = (decl: GetDeclaration): "version" | "none" => ((decl.run.check ?? "version") === "version" ? "version" : "none");

export interface ToolParts { plan: typeof plan; installInto: typeof installInto; smoke: SmokeCheck }
const REAL: ToolParts = { plan, installInto, smoke: versionAnswers };

/**
 * The copy in use there, or null, when a program may be installed in that folder. Throws when the folder holds
 * another connector's program, or somebody's files and none of ours.
 */
export async function mayInstall(tools: string, id: string, decl: GetDeclaration): Promise<Installed | null> {
  const base = join(tools, id);
  const current = await installedTool(tools, id);
  if (current) {
    // A copy from before the record said whose it is may be replaced, and isn't run until it is.
    if (current.program && !sameProgram(current.program, programOf(decl))) throw new Error(`${base} holds ${nameProgram(current.program)}, so nothing was installed there. Give this one a folder of its own with --tool.`);
    return current;
  }
  let names: string[] = [];
  try { names = await fs.readdir(base); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${base} can't be used for a program (${(error as NodeJS.ErrnoException).code ?? "unknown error"}).`); }
  if (names.some((n) => !OURS.test(n) && n !== ".DS_Store")) throw new Error(`${base} already holds files this command didn't make, so nothing was installed there and nothing was touched. Choose another place with --into, or another name with --tool.`);
  return null;
}

/**
 * Install the version the person was shown. The plan is made again, and must name that version; the copy
 * is fetched, checked, staged, its program run once, and only then switched to. On any failure the copy
 * in use stays.
 */
export async function installTool(tools: string, id: string, decl: GetDeclaration, version: string, deps: HoleDeps, parts: ToolParts = REAL): Promise<InstallResult> {
  if (!TOOL_ID.test(id)) throw new Error(`${id} isn't a tool id: lowercase letters, digits and hyphens, up to 40.`);
  if (!VERSION.test(version)) throw new Error(`${version} isn't a version to install: give the exact one the plan showed, such as 1.2.3.`);
  const base = join(tools, id);
  const current = await mayInstall(tools, id, decl);
  const p: Plan = await parts.plan(decl, deps, { wanted: version, ...(current ? { installed: current.version } : {}) });
  if (!p.ok || p.version !== version) throw new Error(`Couldn't verify the release, so nothing was installed: ${p.blockers[0] ?? p.why ?? "it changed since it was shown"}.`);
  await fs.mkdir(base, { recursive: true });
  const staging = join(base, `.staging-${randomBytes(6).toString("hex")}`);
  try {
    const done = await parts.installInto(p, staging, deps);
    await fs.writeFile(join(staging, FILES), JSON.stringify(await hashes(staging)));
    const checked = runCheckOf(decl);
    if (checked === "version" && !(await parts.smoke(join(staging, ...decl.run.entry.split("/")), staging, version)))
      throw new Error(`the program didn't answer with ${version} when run with --version`);
    if (checked === "none") {
      p.labels.push({ code: "not_run_before_use", package: decl.package, detail: decl.run.check === "none" ? "the connector says its program can't be checked by running it, so it wasn't run before it was switched in" : `the connector asks for a check this CLI doesn't know (${decl.run.check}), so the program wasn't run before it was switched in` });
    }
    const folder = slot(version);
    // A reinstall of the version in use replaces it only after the new copy answered.
    const target = join(base, folder);
    const aside = join(base, `.old-${randomBytes(6).toString("hex")}`);
    const had = await fs.stat(target).then(() => true, () => false);
    if (had) await fs.rename(target, aside);
    await fs.rename(staging, target);
    const record: Installed = { version, at: Date.now(), files: done.files, folder, program: programOf(decl) };
    const tmp = join(base, `.${CURRENT}-${randomBytes(6).toString("hex")}`);
    await fs.writeFile(tmp, JSON.stringify(record));
    await fs.rename(tmp, join(base, CURRENT));
    // Keep the one before; remove anything older that this command made, and what was set aside.
    const keep = new Set([folder, ...(current && current.folder !== folder ? [current.folder] : [])]);
    for (const name of await fs.readdir(base)) {
      if (name === CURRENT || keep.has(name) || !OURS.test(name)) continue;
      await fs.rm(join(base, name), { recursive: true, force: true });
    }
    return { tool: id, installed: version, folder: target, downloaded_bytes: done.downloaded_bytes, files: done.files, scripts_run: 0, checked, plan: p };
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    const why = error instanceof Error ? error.message : "unknown";
    throw new Error(why.startsWith("Couldn't verify") ? why : `Couldn't verify the release, so nothing was installed: ${why.slice(0, 200)}.`);
  }
}
