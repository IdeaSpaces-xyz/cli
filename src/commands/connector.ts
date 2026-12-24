/**
 * `ideaspaces connector …` — build, check, install and try a connector repo.
 *
 * A connector is a repo of the connector kind: its `_agent/agreement.md` says what a program or
 * service is, how a person signs in to it, and what an agent may do with it. The shape check is the
 * protocol's (`checkConnector`, with its conformance vectors); this command adds the parts with a
 * disk, a network or a process in them, so a builder and a host run the same code:
 *
 * - `check`: the folder within the kind's bounds, then the protocol's check.
 * - `provenance`: a published npm package's build record, for a builder to copy into `publisher`.
 * - `get`: `connector.get`, the program (`--plan` says what it would install).
 * - `sign-in` and `sign-out`: one entry of `connector.sign_in`.
 * - `status`: `connector.run.status`; for an MCP server, start it once and list its tools.
 * - `serve`: one agent's way to an MCP server, at the level the person chose (serve.ts).
 * - `try`: all of it into a scratch folder, without a sign-in.
 *
 * This CLI gets a program from npm, runs a program's own sign-in, and asks a CLI's status. A key is taken
 * for one run and never kept: `try` asks for it at the terminal, and a host that keeps it hands it over on
 * `--key-fd`. The kind's other modes are named by `check` and refused here with "not usable here yet".
 *
 * What couldn't be checked is labelled, not refused. Every subcommand answers in JSON with `--json`;
 * `sign-in` and `sign-out` then write one JSON object per line as the tool runs.
 */

import { existsSync, fstatSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { checkConnector, type ConnectorCheck, type ConnectorFinding } from "@ideaspaces/protocol";
import {
  LEVELS,
  parseFrontmatter,
  readGetDeclaration,
  readRunDeclaration,
  readSignInDeclarations,
  type GetDeclaration,
  type HoleReport,
  type KindLevel,
  type KeySignInDeclaration,
  type McpServerRunDeclaration,
  type OwnSignInDeclaration,
  type RunDeclaration,
  type SignInDeclaration,
} from "@ideaspaces/protocol/connector";
import { parseBool } from "../argv.js";
import { configDir } from "../auth/config-dir.js";
import { createOutput, type Output } from "../output.js";
import type { CommandDef, GlobalFlags } from "../types.js";
import { BOUNDS, TooMuch, readConnectorFolder, type Bound } from "../connector/folder.js";
import { fetcher, plan, provenanceOf, type HoleDeps, type Label, type Plan } from "../connector/get-npm.js";
import { TOOL_ID, installTool, mayInstall, needNode, notRunnable, verifyInstalled, type InstallResult } from "../connector/tools.js";
import { askKey, readHostFd, readKeyFd, redactor, shapeLabels, shutDebugger, type KeyLabel } from "../connector/key.js";
import { startServer, visitServer, type Mark, type Visit } from "../connector/mcp.js";
import { readAccepted, recordTo, serve, type AcceptedTools, type RecordLine } from "../connector/serve.js";
import type { ProgramStart } from "../connector/start.js";
import { oneLine, word } from "../connector/words.js";
import { toolStatus, type StatusAnswer } from "../connector/status.js";
import { cleanLine, runOwnLogin, type SignInStep } from "../connector/sign-in.js";

type Flags = Record<string, string | boolean>;

const USAGE = {
  check: "ideaspaces connector check [<dir>] [--json]",
  provenance: "ideaspaces connector provenance <package>[@<version>] [--json]",
  get: "ideaspaces connector get [<dir>] --plan | --version <v> [--into <tools>] [--tool <name>] [--json]",
  "sign-in": "ideaspaces connector sign-in [<dir>] [--id <sign-in>] [--option <id>[,<id>…]] [--into <tools>] [--tool <name>] [--json]",
  "sign-out": "ideaspaces connector sign-out [<dir>] [--id <sign-in>] [--into <tools>] [--tool <name>] [--json]",
  status: "ideaspaces connector status [<dir>] [--id <sign-in>] [--key-fd <n>] [--into <tools>] [--tool <name>] [--json]",
  serve: "ideaspaces connector serve [<dir>] --level none|read_only|read_and_change --agent <name> --record-fd <n> [--accepted-fd <n>] [--id <sign-in>] [--key-fd <n>] [--into <tools>] [--tool <name>]",
  try: "ideaspaces connector try [<dir>] [<empty scratch folder>] [--id <sign-in>] [--key-fd <n>] [--call <tool> [--arguments <json object>]] [--json]",
};

// ---- check

export interface CheckReport extends ConnectorCheck {
  /** The folder checked, absolute. */
  path: string;
  /** How many files were read, outside `.git/`. */
  files?: number;
  /** `sha256:` over every file read: what a host pins when a person says yes. */
  hash?: string;
  /** Set when the folder couldn't be read as a connector, with which bound or error. */
  could_not_read?: { code: string; path?: string; limit?: number };
}

const LIMITS: Partial<Record<Bound, number>> = { too_many_files: BOUNDS.files, file_too_large: BOUNDS.file_bytes, too_large: BOUNDS.total_bytes };

interface Read { report: CheckReport; frontmatter: Record<string, unknown> | null }

async function readAndCheck(dir: string): Promise<Read> {
  const path = resolve(dir);
  try {
    const folder = await readConnectorFolder(path);
    const report: CheckReport = { path, ...checkConnector(folder), files: folder.bytes.size, hash: folder.hash };
    return { report, frontmatter: folder.agreement_text ? parseFrontmatter(folder.agreement_text) : null };
  } catch (error) {
    const could_not_read = error instanceof TooMuch
      ? {
          code: error.bound,
          ...(error.path ? { path: error.path } : {}),
          ...(LIMITS[error.bound] ? { limit: LIMITS[error.bound] } : {}),
        }
      : { code: (error as NodeJS.ErrnoException).code ?? "unreadable" };
    return { report: { path, connector: false, ready: false, missing: [], problems: [], warnings: [], could_not_read }, frontmatter: null };
  }
}

/** Read a folder and check it. Never throws: what it can't read is in `could_not_read`. */
export async function checkConnectorFolder(dir: string): Promise<CheckReport> {
  return (await readAndCheck(dir)).report;
}

const BOUND_WORDS: Record<string, string> = {
  too_many_files: "more files than a connector may have",
  file_too_large: "a file larger than a connector may have",
  too_large: "more bytes in all than a connector may have",
  ENOENT: "there is no folder there",
  ENOTDIR: "it isn't a folder",
  EACCES: "it can't be read with your permissions",
  symbolic_link: "a symbolic link, which is never followed, so the whole of it can't be checked",
  not_a_file: "something that is neither a file nor a folder",
};

function finding(f: ConnectorFinding): string {
  const where = oneLine([f.field, f.file && (f.line ? `${f.file}:${f.line}` : f.file)].filter(Boolean).join(" in "));
  return `  ${f.code}${where ? `: ${where}` : ""}${f.detail ? ` (${f.detail})` : ""}`;
}

const NOT_USABLE: Record<NonNullable<HoleReport["why"]>, string> = {
  not_here_yet: "not usable here yet",
  unknown_mode: "not a mode the kind names",
  not_as_declared: "not usable as declared",
  needs_another: "needs another declaration that isn't there or can't be used",
};

function describeHole(h: HoleReport): string {
  const more = [
    ...(h.skipped?.length ? [`skipped: ${h.skipped.join(", ")}`] : []),
    ...(h.not_yet?.length ? [`not here yet: ${h.not_yet.join(", ")}`] : []),
  ];
  return `${word(h.mode)}, ${h.usable ? "usable" : NOT_USABLE[h.why ?? "not_as_declared"]}${more.length ? ` (${more.join("; ")})` : ""}`;
}

/** How many unread keys are shown; `--json` has them all. */
const SHOWN = 20;

export function describeCheck(report: CheckReport): string {
  if (report.could_not_read) {
    const r = report.could_not_read;
    const what = BOUND_WORDS[r.code] ?? `an error reading it (${r.code})`;
    return `Couldn't read ${report.path} as a connector: ${what}${r.limit ? `, the limit is ${r.limit}` : ""}${r.path ? `, at ${oneLine(r.path)}` : ""}.`;
  }
  if (!report.connector) {
    const why = report.problems.length
      ? report.problems.map(finding).join("\n")
      : "  its _agent/agreement.md doesn't say `agreement: connector:repo:<id>`";
    return `${report.path} is not a connector:\n${why}`;
  }
  const lines = [`${report.path}: ${report.ready ? "ready" : "not ready"}`];
  if (report.kind_version) {
    const k = report.kind_version;
    lines.push(`kind version: ${k.said ?? "not said"}, this check reads ${k.reads}${k.newer ? " (made for a newer kind: fields this check doesn't know are not checked)" : ""}`);
  }
  const { get, sign_in, run } = report.holes ?? {};
  const holes: Array<[string, HoleReport]> = [
    ...(get ? [["get", get] as [string, HoleReport]] : []),
    ...(sign_in ?? []).map((h): [string, HoleReport] => [`sign_in ${h.id ?? "(no id)"}`, h]),
    ...(run ? [["run", run] as [string, HoleReport]] : []),
  ];
  if (holes.length) lines.push("what a host acts on:", ...holes.map(([name, h]) => `  ${name}: ${describeHole(h)}`));
  else lines.push("what a host acts on: nothing declared (connector.get, connector.sign_in, connector.run)");
  if (report.missing.length) lines.push("missing:", ...report.missing.map((m) => `  ${m}`));
  if (report.problems.length) lines.push("problems:", ...report.problems.map(finding));
  if (report.warnings.length) lines.push("labels:", ...report.warnings.map(finding));
  if (report.not_read?.length) lines.push("declared, not read by this check (a typo, or for another host):", ...report.not_read.slice(0, SHOWN).map((p) => `  ${oneLine(p)}`), ...(report.not_read.length > SHOWN ? [`  and ${report.not_read.length - SHOWN} more: --json names them all`] : []));
  if (report.hash) lines.push(`files: ${report.files}, hash: ${report.hash}`);
  return lines.join("\n");
}

async function cmdCheck(args: string[], output: Output): Promise<number> {
  const report = await checkConnectorFolder(args[0] ?? ".");
  output.result(report, describeCheck(report));
  return report.ready ? 0 : 1;
}

// ---- what the commands need from a connector folder

/** Thrown with words for the person; the command prints it and exits 1. */
class Refused extends Error {}

interface Connector {
  dir: string;
  /** The program's folder under `--into`: `--tool`, or the connector folder's name. */
  tool: string;
  report: CheckReport;
  get: GetDeclaration | null;
  signIns: SignInDeclaration[];
  run: RunDeclaration | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

async function readConnector(dir: string, flags: Flags): Promise<Connector> {
  const { report, frontmatter } = await readAndCheck(dir);
  if (!report.connector || !frontmatter) throw new Refused(describeCheck(report));
  const tool = typeof flags.tool === "string" ? flags.tool : basename(report.path).toLowerCase();
  if (!TOOL_ID.test(tool)) throw new Refused(`${tool} can't name the tool's folder: give one with --tool, in lowercase letters, digits and hyphens, up to 40.`);
  const block = isObj(frontmatter.connector) ? frontmatter.connector : {};
  return {
    dir: report.path,
    tool,
    report,
    get: readGetDeclaration(block.get),
    signIns: readSignInDeclarations(block.sign_in),
    run: readRunDeclaration(block.run),
  };
}

/** Why a declaration can't be used, in one sentence; `reads` is what this command can use. */
function cantUse(c: Connector, name: string, h: HoleReport | undefined, reads: string): Refused {
  const what = !h ? `${c.dir} declares no ${name}` : `${name} in ${c.dir} is ${describeHole(h)}`;
  return new Refused(`${what}. This command uses ${reads}. Run \`ideaspaces connector check ${c.dir}\` to see each declaration.`);
}
const needGet = (c: Connector): GetDeclaration => {
  if (!c.get) throw cantUse(c, "connector.get", c.report.holes?.get, "mode: npm");
  return c.get;
};

/** The program's own sign-in: a key is asked for by whoever keeps it, and this CLI doesn't. */
function needOwn(c: Connector, flags: Flags): OwnSignInDeclaration {
  const signIn = needSignIn(c, flags);
  if (signIn.mode !== "own") throw new Refused(`${signIn.id} in ${c.dir} is a key: the app that runs the connector asks for it and keeps it. This CLI never keeps one. \`ideaspaces connector try ${c.dir}\` asks for it, uses it once and forgets it.`);
  return signIn;
}

/** The entry `--id` names, or the only one the connector declares. */
function needSignIn(c: Connector, flags: Flags): SignInDeclaration {
  const declared = c.report.holes?.sign_in ?? [];
  const reads = "mode: own";
  if (flags.id === undefined) {
    if (declared.length > 1) throw new Refused(`${c.dir} declares ${declared.length} sign-ins: name one with --id. Declared: ${declared.map((h) => `${h.id ?? "(no id)"} (${describeHole(h)})`).join(", ")}.`);
    if (!c.signIns[0]) throw cantUse(c, "connector.sign_in", declared[0], reads);
    return c.signIns[0];
  }
  const found = c.signIns.find((s) => s.id === flags.id);
  if (found) return found;
  const named = declared.find((h) => h.id === flags.id);
  if (named) throw cantUse(c, `connector.sign_in ${named.id}`, named, reads);
  throw new Refused(`${String(flags.id)} isn't a sign-in ${c.dir} declares. Declared: ${declared.map((h) => h.id ?? "(no id)").join(", ") || "none"}.`);
}
const toolsDir = (flags: Flags): string => (typeof flags.into === "string" ? resolve(flags.into) : join(configDir(), "tools"));
const holeDeps = (): HoleDeps => ({ get: fetcher() });

function describeLabels(labels: Label[]): string[] {
  if (!labels.length) return [];
  const byCode = new Map<string, Label[]>();
  for (const l of labels) byCode.set(l.code, [...(byCode.get(l.code) ?? []), l]);
  const out = ["labels:"];
  for (const [code, list] of byCode) {
    if (list.length > 3) out.push(`  ${code}: ${list.length} packages (${list.slice(0, 3).map((l) => l.package).join(", ")}, …): ${list[0]!.detail}`);
    else for (const l of list) out.push(`  ${code}: ${l.package ? `${l.package}: ` : ""}${l.detail}`);
  }
  return out;
}

function describePlan(p: Plan): string {
  const head = p.ok
    ? `${p.package}@${p.version} can be installed: ${p.packages.length} packages, ${(p.size_unpacked / 1024 / 1024).toFixed(1)} MB unpacked.`
    : `${p.package}${p.version ? `@${p.version}` : ""} can't be installed: ${p.why ?? p.blockers[0]}`;
  const lines = [head];
  if (!p.ok && p.blockers.length > 1) lines.push("what stops it:", ...p.blockers.map((b) => `  ${b}`));
  if (p.lockfile) lines.push(`versions from: ${p.lockfile}`);
  lines.push(...p.notes.slice(0, 1).map((n) => `${n}`));
  lines.push(...describeLabels(p.labels));
  return lines.join("\n");
}

// ---- provenance

async function cmdProvenance(args: string[], output: Output): Promise<number> {
  const spec = args[0];
  if (!spec) { output.error(`Usage: ${USAGE.provenance}`); return 1; }
  const at = spec.lastIndexOf("@");
  const [name, version] = at > 0 ? [spec.slice(0, at), spec.slice(at + 1)] : [spec, undefined];
  const r = await provenanceOf(name, version, holeDeps());
  const p = r.provenance;
  const human = p?.verified
    ? [
        `${r.package}@${r.version}: built by ${p.repository} ${p.workflow}@${p.ref}${p.hosted ? " on a GitHub-hosted runner" : ", NOT on a GitHub-hosted runner"}; the registry's signature ${r.registry_signed ? "verifies" : "does NOT verify"}.`,
        "",
        "publisher:",
        `  repository: "${p.repository?.replace(/^git\+/, "").replace(/\.git$/, "")}"`,
        `  owner_id: "${p.owner_id}"`,
        `  repository_id: "${p.repository_id}"`,
        `  workflow: "${p.workflow}"`,
        `  ref: "${p.ref}"`,
        ...(p.ref?.startsWith("refs/tags/") ? ["", "That ref is this release's tag alone. `refs/tags/*`, or a fixed start such as `refs/tags/v*`, stands for any tag that ends in the version, and a person is told that anyone who can push a tag there can release."] : []),
        ...(p.commit ? ["", `built from commit ${p.commit}: the lockfile is read there.`] : []),
      ].join("\n")
    : `${r.package}@${r.version} has ${p ? `a build record that doesn't verify: ${p.why}` : "no build record"}, so connector.get with mode: npm can't install it.`;
  output.result(r, human);
  return p?.verified ? 0 : 1;
}

// ---- get

async function cmdPlan(args: string[], flags: Flags, output: Output): Promise<number> {
  const c = await readConnector(args[0] ?? ".", flags);
  const current = await mayInstall(toolsDir(flags), c.tool, needGet(c));
  const p = await plan(needGet(c), holeDeps(), {
    ...(typeof flags.version === "string" ? { wanted: flags.version } : {}),
    ...(current ? { installed: current.version } : {}),
  });
  output.result({ tool: c.tool, installed: current?.version ?? null, ...p }, describePlan(p) + (current ? `\ninstalled now: ${current.version}` : ""));
  return p.ok ? 0 : 1;
}

function describeInstall(r: InstallResult): string {
  return [
    `Installed ${r.plan.package}@${r.installed} for ${r.tool}: ${r.files} files, ${(r.downloaded_bytes / 1024 / 1024).toFixed(1)} MB downloaded, no script run.`,
    `in: ${r.folder}`,
    ...describeLabels(r.plan.labels),
  ].join("\n");
}

async function cmdGet(args: string[], flags: Flags, output: Output): Promise<number> {
  if (parseBool(flags.plan, false, "plan")) return cmdPlan(args, flags, output);
  if (typeof flags.version !== "string") throw new Refused(`get installs the exact version the plan showed: run it with --plan first, then with --version <v>. Usage: ${USAGE.get}`);
  const c = await readConnector(args[0] ?? ".", flags);
  const r = await installTool(toolsDir(flags), c.tool, needGet(c), flags.version, holeDeps());
  output.result(r, describeInstall(r));
  return 0;
}

// ---- status

const STATE_WORDS: Record<StatusAnswer["state"], string> = {
  missing: "isn't installed",
  changed: "changed on disk since it was installed: get it again",
  another_program: "isn't the program this connector names, so it wasn't asked",
  connected: "is signed in",
  not_connected: "isn't signed in",
  cant_check: "couldn't say whether it's signed in",
};

function describeStatus(id: string, s: StatusAnswer): string {
  const version = "version" in s ? ` ${s.version}` : "";
  const as = s.state === "connected" && s.as ? ` as ${s.as}` : "";
  const why = s.state === "cant_check" ? `: ${s.why}` : s.state === "another_program" ? `: that folder holds ${s.holds}` : "";
  return `${id}${version} ${STATE_WORDS[s.state]}${as}${why}.`;
}

const MARK_WORDS: Record<Mark, string> = {
  reads: "only reads, the server says",
  changes: "changes something, the server says",
  not_marked: "not marked: treated as changing something",
};

function describeVisit(id: string, v: Visit, withKey: boolean): string[] {
  const others = v.started_others;
  return [
    `${id} answers as ${v.name || "a server with no name"}${v.version ? ` ${v.version}` : ""}, over the Model Context Protocol ${v.protocol}: ${v.tools.length} tools.`,
    ...v.tools.map((t) => `  ${oneLine(t.name)}: ${MARK_WORDS[t.mark]}`),
    ...(v.dropped ? [`${v.dropped} listed that can't be used: listed twice, or not a tool.`] : []),
    ...(v.resources ? ["It has resources, not carried yet: their names and descriptions aren't covered by a yes."] : []),
    ...(others === null ? ["Whether it starts other programs wasn't checked."]
      : others ? [`It had started ${others} other program${others === 1 ? "" : "s"}${withKey ? ", which got the key where other programs can read it" : ""}.`] : []),
    ...(withKey && !v.call ? ["Whether its service accepts the key isn't known until a tool is called."] : []),
    ...(v.call ? [`${oneLine(v.call.tool)} ${v.call.ok ? "answered" : "failed"}:`, `  ${oneLine(typeof v.call.answer === "string" ? v.call.answer : JSON.stringify(v.call.answer)).slice(0, 2000)}`] : []),
    ...v.said.map((l) => `  it said: ${l}`),
  ];
}

/** The key a host handed over, read before anything is started that could inherit the descriptor. */
async function handedKey(flags: Flags): Promise<string | null> {
  if (flags["key-fd"] === undefined) return null;
  await shutDebugger();
  return readKeyFd(flags["key-fd"]);
}

const startedWithout = (others: string[]): string[] => (others.length ? [`It started without ${others.join(", ")}: one key is handed over, the one --id names.`] : []);

/** Verified again right before it is started; with its key, when it takes one. */
async function programStart(c: Connector, tools: string, key: KeySignInDeclaration | null, value: string | null): Promise<ProgramStart & { version: string }> {
  const get = needGet(c);
  const copy = await verifyInstalled(tools, c.tool, get);
  if (!copy.ok) throw new Refused(notRunnable(c.tool, copy));
  return { name: c.tool, folder: copy.folder, version: copy.installed.version, entry: get.run.entry, args: (c.run as McpServerRunDeclaration).args, ...(key && value !== null ? { key: { env: key.env, value } } : {}) };
}

const needsKey = (c: Connector, key: KeySignInDeclaration): Refused =>
  new Refused(`${c.tool} needs its key (${key.id}), so it wasn't started. The app that keeps the key hands it over on --key-fd. To try it with a key of your own: ideaspaces connector try ${c.dir}`);

async function cmdServerStatus(c: Connector, flags: Flags, output: Output, value: string | null): Promise<number> {
  const key = keyOf(c, flags);
  if (key && value === null) throw needsKey(c, key);
  const start = await programStart(c, toolsDir(flags), key, value);
  let v: Visit;
  try { v = await visitServer(start, redactor(value)); } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    output.result({ tool: c.tool, state: "cant_check", version: start.version, why }, `${c.tool} ${start.version} couldn't be asked: ${why}`);
    return 1;
  }
  const others = otherKeys(c, key);
  output.result({ tool: c.tool, state: "answers", version: start.version, ...(others.length ? { keys_not_given: others } : {}), server: v }, [...describeVisit(c.tool, v, key !== null), ...startedWithout(others)].join("\n"));
  return 0;
}

async function cmdStatus(args: string[], flags: Flags, output: Output): Promise<number> {
  const value = await handedKey(flags);
  const c = await readConnector(args[0] ?? ".", flags);
  if (!c.run) throw cantUse(c, "connector.run", c.report.holes?.run, "mode: cli and mode: mcp_server");
  if (c.run.mode === "mcp_server") return cmdServerStatus(c, flags, output, value);
  if (!c.run.status) throw new Refused(`${c.dir} declares no connector.run.status, so there is no way to ask ${c.tool} whether it's signed in.`);
  const s = await toolStatus(toolsDir(flags), c.tool, needGet(c), c.run.status);
  output.result({ tool: c.tool, ...s }, describeStatus(c.tool, s));
  return s.state === "connected" || s.state === "not_connected" ? 0 : 1;
}

// ---- sign-in and sign-out

function chosenFlags(decl: OwnSignInDeclaration, flags: Flags): string[] {
  if (flags.option === undefined) return decl.options.filter((o) => o.default).map((o) => o.flag);
  const ids = typeof flags.option === "string" ? flags.option.split(",").map((s) => s.trim()).filter(Boolean) : [];
  const out: string[] = [];
  for (const id of ids) {
    const o = decl.options.find((x) => x.id === id);
    if (!o) {
      const offered = decl.options.map((x) => x.id).join(", ") || "none";
      throw new Refused(`${id} isn't an option this sign-in offers${decl.skipped.includes(id) ? " (it's declared, but not as one plain flag, so it's never offered)" : ""}. Offered: ${offered}.`);
    }
    out.push(o.flag);
  }
  return out;
}

async function runSignIn(which: "sign-in" | "sign-out", args: string[], flags: Flags, global: GlobalFlags, output: Output): Promise<number> {
  const c = await readConnector(args[0] ?? ".", flags);
  const signIn = needOwn(c, flags);
  const get = needGet(c);
  const argv = which === "sign-in" ? [...signIn.login, ...chosenFlags(signIn, flags)] : signIn.logout;
  if (!argv) throw new Refused(`${c.tool}'s sign-in ${signIn.id} declares no logout.`);
  const write = (event: Record<string, unknown>) => process.stdout.write(JSON.stringify(event) + "\n");
  const step = (s: SignInStep) => {
    if (global.json) write(s);
    else process.stdout.write(s.type === "auth_url" ? `Open ${s.url}\n` : `${s.message}\n`);
  };
  const run = await runOwnLogin(toolsDir(flags), c.tool, get, argv, signIn.hosts, step);
  const stop = () => run.cancel();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const end = await run.done;
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  const ok = end.exit === 0 && !end.cancelled && !end.timed_out;
  const word = which === "sign-in" ? (ok ? "Signed in" : "Not signed in") : (ok ? "Signed out" : "Not signed out");
  const why = end.cancelled ? ": cancelled" : end.timed_out ? ": it took more than ten minutes" : ok ? "" : `: ${c.tool} exited ${end.exit ?? "without an exit code"}`;
  if (global.json) write({ type: "done", id: signIn.id, [which === "sign-in" ? "signed_in" : "signed_out"]: ok, version: run.version, ...end });
  else output.log(`${word}${why}.`);
  return ok ? 0 : 1;
}

// ---- serve

const isLevel = (v: unknown): v is KindLevel => typeof v === "string" && (LEVELS as readonly string[]).includes(v);

/** Standard output carries the protocol from here on, so whatever else there is to say goes to the error stream. */
async function cmdServe(args: string[], flags: Flags): Promise<number> {
  const tell = (line: string) => process.stderr.write(`${line}\n`);
  // The host's descriptors first, so that nothing started here could inherit them.
  const value = await handedKey(flags);
  const accepted: AcceptedTools = flags["accepted-fd"] === undefined ? {} : readAccepted(readHostFd(flags["accepted-fd"], "--accepted-fd", "the accepted tools", 1024 * 1024).toString("utf8"));
  if (flags["record-fd"] === undefined) throw new Refused("serve starts nothing without a record of what it does: --record-fd <n>, a descriptor the host opened.");
  const fd = /^\d+$/.test(String(flags["record-fd"])) ? Number(flags["record-fd"]) : 0;
  try { if (fd < 3) throw new Error(); fstatSync(fd); } catch { throw new Refused("--record-fd needs a descriptor the host opened, 3 or more."); }
  const record = recordTo(fd);
  const { level, agent } = flags;
  if (!isLevel(level)) throw new Refused(`serve needs the level the person chose for this agent: --level ${LEVELS.join(", ")}.`);
  if (typeof agent !== "string" || !oneLine(agent).trim()) throw new Refused("serve needs the name of the agent it serves, for the record: --agent <name>.");
  const c = await readConnector(args[0] ?? ".", flags);
  if (c.run?.mode !== "mcp_server") throw cantUse(c, "connector.run", c.report.holes?.run, "mode: mcp_server");
  const installed = await verifyInstalled(toolsDir(flags), c.tool, needGet(c));
  if (!installed.ok) throw new Refused(notRunnable(c.tool, installed));
  const key = keyOf(c, flags);
  if (key && value === null && level !== "none") throw needsKey(c, key);
  const others = otherKeys(c, key);
  if (others.length && level !== "none") tell(`${c.tool} starts without ${others.join(", ")}: one key is handed over, the one --id names.`);
  if (flags["accepted-fd"] === undefined && level !== "none") tell(`No accepted tools were given (--accepted-fd), so every tool of ${c.tool} is off.`);
  const who = oneLine(agent).trim().slice(0, 100);
  const leave = () => process.exit(130);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, leave);
  let lines = 0;
  const why = await serve({
    connector: c.tool, version: installed.installed.version, agent: who, level, accepted, record,
    input: process.stdin, output: process.stdout,
    async start(version, onChanged) {
      const program = await programStart(c, toolsDir(flags), key, value);
      if (key) record({ event: "key_handed", connector: c.tool, agent: who, sign_in: key.id });
      return startServer(program, { redact: redactor(value), onChanged, ...(version ? { version } : {}), onSaid: (l) => { if (lines++ < 200) tell(`${c.tool}: ${l}`); } });
    },
  });
  if (why === "server_ended") tell(`${c.tool} stopped.`);
  if (why === "no_record") tell("The record couldn't be written, so this stopped.");
  return why === "closed" ? 0 : 1;
}

// ---- try

interface TryReport {
  check: CheckReport;
  scratch: string;
  plan?: Plan;
  install?: Omit<InstallResult, "plan">;
  status?: StatusAnswer;
  /** For a connector whose program takes a key: which one. */
  key?: { id: string; label: string; env: string; labels: KeyLabel[]; not_given?: true; others?: string[] };
  /** For an MCP server: what one start of it showed. */
  server?: Visit;
  stopped?: string;
}

/** The keys a connector declares beside this one, usable or not, by id: its program starts without them, which is always said. */
const otherKeys = (c: Connector, key: KeySignInDeclaration | null): string[] =>
  (key ? (c.report.holes?.sign_in ?? []).filter((h) => h.mode === "key" && h.id !== key.id).map((h) => h.id ?? "(no id)") : []);

/** The key this connector's program takes: the entry `--id` names, or the only one declared. Of several, none is chosen for the person. */
function keyOf(c: Connector, flags: Flags): KeySignInDeclaration | null {
  const usable = new Set((c.report.holes?.sign_in ?? []).filter((h) => h.usable && h.mode === "key").map((h) => h.id));
  const keys = c.signIns.filter((s): s is KeySignInDeclaration => s.mode === "key" && usable.has(s.id));
  if (flags.id === undefined) {
    // One that is declared and can't be used is said, never left out: the program would start without its key.
    const all = (c.report.holes?.sign_in ?? []).filter((h) => h.mode === "key"), declared = all[0];
    if (all.length > 1) throw new Refused(`${c.dir} declares ${all.length} keys, and one is handed over here, so nothing was started. Name it with --id: ${all.map((h) => `${h.id ?? "(no id)"} (${describeHole(h)})`).join(", ")}. The program then starts without the others.`);
    if (!keys[0] && declared) throw cantUse(c, `connector.sign_in ${declared.id ?? "(no id)"}`, declared, "a key whose fields read");
    return keys[0] ?? null;
  }
  const named = keys.find((k) => k.id === flags.id);
  if (!named) throw new Refused(`${String(flags.id)} isn't a key ${c.dir} can use here. Usable keys: ${keys.map((k) => k.id).join(", ") || "none"}.`);
  return named;
}

function describeKey(k: NonNullable<TryReport["key"]>, tool: string): string[] {
  if (k.not_given) return [`key: ${k.id} wasn't given, so ${tool} wasn't started. Run this in a terminal to type it; it's used once and not kept.`];
  return [...k.labels.map((l) => `key: ${l.detail}.`), ...startedWithout(k.others ?? [])];
}

/** The one call `try` makes: by a person at a terminal, of a tool they name, with what they typed. */
function callOf(flags: Flags): { tool: string; arguments: Record<string, unknown> } | null {
  if (flags.call === undefined) { if (flags.arguments !== undefined) throw new Refused("--arguments goes with --call <tool>."); return null; }
  if (typeof flags.call !== "string" || !flags.call) throw new Refused("--call names one tool.");
  let given: unknown = {};
  if (flags.arguments !== undefined) try { given = JSON.parse(String(flags.arguments)); } catch { given = null; }
  if (!isObj(given)) throw new Refused("--arguments is one JSON object, such as '{\"query\":\"tea\"}'.");
  return { tool: flags.call, arguments: given };
}

function describeTry(t: TryReport): string {
  const lines = [describeCheck(t.check), ""];
  if (t.plan) lines.push(describePlan(t.plan), "");
  if (t.install) lines.push(`Installed into ${t.install.folder}: ${t.install.files} files, ${(t.install.downloaded_bytes / 1024 / 1024).toFixed(1)} MB downloaded, no script run; ${t.install.checked === "version" ? `it answered --version with ${t.install.installed}` : "it was not run before it was switched in (labelled)"}.`);
  if (t.status) lines.push(`status: ${describeStatus(t.install?.tool ?? "the tool", t.status)}`);
  if (t.key) lines.push(...describeKey(t.key, t.install?.tool ?? "the program"));
  if (t.server) {
    if (t.key) lines.push(`key: handed to ${t.install?.tool ?? "the program"} as ${t.key.env}, inside the program only.`);
    lines.push(...describeVisit(t.install?.tool ?? "the program", t.server, !!t.key));
  }
  if (t.stopped) lines.push(`Stopped: ${t.stopped}`);
  lines.push(`scratch: ${t.scratch} (remove it when you're done)`);
  return lines.join("\n");
}

async function cmdTry(args: string[], flags: Flags, output: Output): Promise<number> {
  const dir = args[0] ?? ".";
  let given = await handedKey(flags);
  const call = callOf(flags);
  let scratch: string;
  if (args[1]) {
    scratch = resolve(args[1]);
    if (existsSync(scratch) && readdirSync(scratch).length) throw new Refused(`${scratch} isn't empty: try installs only into an empty scratch folder.`);
  } else scratch = mkdtempSync(join(tmpdir(), "connector-try-"));
  const t: TryReport = { check: (await readAndCheck(dir)).report, scratch };
  const done = (): number => { output.result(t, describeTry(t)); return t.stopped ? 1 : 0; };
  if (!t.check.connector) { t.stopped = "it isn't a connector"; return done(); }
  const c = await readConnector(dir, flags);
  if (!c.get) { t.stopped = cantUse(c, "connector.get", c.report.holes?.get, "mode: npm").message; return done(); }
  // Before anything is fetched: which key it would be.
  let key: KeySignInDeclaration | null = null;
  try { if (c.run?.mode === "mcp_server") key = keyOf(c, flags); } catch (error) { t.stopped = (error as Error).message; return done(); }
  t.plan = await plan(c.get, holeDeps());
  if (!t.plan.ok || !t.plan.version) { t.stopped = "the plan can't be installed"; return done(); }
  try {
    const { plan: _plan, ...installed } = await installTool(scratch, c.tool, c.get, t.plan.version, holeDeps());
    t.install = installed;
  } catch (error) {
    t.stopped = error instanceof Error ? error.message : String(error);
    return done();
  }
  if (c.run?.mode === "cli" && c.run.status) t.status = await toolStatus(scratch, c.tool, c.get, c.run.status);
  if (c.run?.mode !== "mcp_server") {
    if (call) t.stopped = "--call needs a connector whose run is an mcp_server";
    return done();
  }
  try {
    if (key) {
      const others = otherKeys(c, key);
      t.key = { id: key.id, label: key.label, env: key.env, labels: [], ...(others.length ? { others } : {}) };
      if (given === null && !process.stdin.isTTY) { t.key.not_given = true; return done(); }
      if (given === null) {
        await shutDebugger();
        given = await askKey(`${cleanLine(key.label)}, for ${c.get.package}@${t.install.installed} as ${key.env} (not shown, not kept): `);
      }
      t.key.labels = shapeLabels(key, given);
    }
    // Ctrl-C ends this process by its exit handlers, which end the program with it.
    const leave = () => process.exit(130);
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, leave);
    t.server = await visitServer(await programStart(c, scratch, key, given), redactor(key ? given : null), call ?? undefined);
    if (t.server.call && !t.server.call.ok) t.stopped = `${oneLine(t.server.call.tool)} answered with an error`;
  } catch (error) {
    t.stopped = error instanceof Error ? error.message : String(error);
  }
  return done();
}

// ---- the command

const HELP = [
  "A connector is a repo whose _agent/agreement.md says `agreement: connector:repo:<id>`.",
  "",
  "check reads every file outside .git/, never through a symbolic link, within the kind's bounds",
  `(${BOUNDS.files} files, ${BOUNDS.file_bytes / 1024} KiB a file, ${BOUNDS.total_bytes / 1024 / 1024} MiB in all), and runs the protocol's connector check:`,
  "what is missing, what is wrong, the labels a host shows beside the connector's own words, the",
  "kind version, and what a host acts on: connector.get, connector.sign_in and connector.run, each",
  "with its mode. It exits 0 when the connector is ready. A mode this CLI can't use yet is named, not",
  "refused: today it uses get: npm, sign_in: key (with run: mcp_server) and own, and run: mcp_server and cli.",
  "",
  "get --plan says what would be installed; get --version <v> installs it: the registry's signature on every package,",
  "the package's provenance against the declared publisher, the versions from the publisher's own",
  "lockfile (pnpm or npm), a waiting period, and no install script, ever. What couldn't be checked",
  "is labelled; what was checked and failed installs nothing. A tool goes into --into (default",
  "~/.ideaspaces/tools), in <tool>/<version>-<platform>-<arch>, and is checked before every run. --tool",
  "names that folder; without it, the connector folder's own name does.",
  "It is never installed into a folder that holds anything else, and only that connector's program is run from it.",
  "What get didn't make, or what changed since, is never removed.",
  "",
  "status, sign-in and sign-out run the installed tool's own commands, as the connector declares them.",
  "A connector may declare several sign-ins: --id names one. The tool keeps its own sign-in. With",
  "--json, sign-in and sign-out write one JSON object per line.",
  "",
  "serve is one agent's way to an MCP server, for the app that runs the agent. It speaks the Model Context",
  "Protocol on its standard streams and holds the level: a tool that is off isn't listed, and a call to it is",
  "refused before the server hears of it. On is a tool the person accepted, whose text hasn't changed since,",
  "and that the level allows: at read_only, the ones the server marks as only reading, unless the person",
  'chose otherwise. The app sends what was accepted on --accepted-fd, {"<tool>":{"hash":"sha256:…"}} with',
  "read_only and read_and_change as the person's own choices, and the hashes status --json gives. With nothing",
  "sent, every tool is off. Each call goes to --record-fd as one JSON line, with no argument and no answer;",
  "without a record, serve doesn't start. What a tool does, or what its arguments let it do, isn't held. The",
  "server's own instructions, its prompts, its resources, and what it asks of its client aren't carried.",
  "A connector with more than one key needs --id, and its program starts with that key only, which is said.",
  "",
  "try checks, plans, installs into a scratch folder and asks the status: all a builder can measure.",
  "For an MCP server it starts it once and lists its tools; --call <tool> --arguments <json> makes one call,",
  "which is what shows that the service accepts the key.",
  "When the program takes a key, try asks for it at the terminal without showing it, starts the program",
  "with it once, stops it and forgets it. The key goes through a pipe, never into an argument, a file or",
  "the environment the program starts with. A host hands it over on --key-fd <n> instead.",
].join("\n");

export const connectorCommand: CommandDef = {
  name: "connector",
  description: "Check, install and try a connector repo: its shape, its bounds and what it declares",
  usage: "ideaspaces connector <check|provenance|get|sign-in|sign-out|status|serve|try> …",
  subcommands: USAGE,
  examples: [
    "ideaspaces connector check ./my-connector",
    "ideaspaces connector provenance wrangler",
    "ideaspaces connector try ./my-connector",
    "ideaspaces connector get ./wrangler --plan --json",
    "ideaspaces connector get ./wrangler --version 4.176.0",
    "ideaspaces connector sign-in ./wrangler --json",
  ],
  help: HELP,
  async run(args, flags: Flags, global: GlobalFlags) {
    const output = createOutput(global);
    const [sub, ...rest] = args;
    try {
      if (flags.key !== undefined) throw new Refused("A key is never given as an argument: other programs can read those, and a shell keeps them in its history. If that was a real key, replace it at its provider. `try` asks for it at the terminal.");
      if (sub === "sign-in" || sub === "sign-out" || sub === "status" || sub === "serve" || sub === "try" || (sub === "get" && !parseBool(flags.plan, false, "plan"))) needNode();
      switch (sub) {
        case "check": return await cmdCheck(rest, output);
        case "provenance": return await cmdProvenance(rest, output);
        case "get": return await cmdGet(rest, flags, output);
        case "sign-in": return await runSignIn("sign-in", rest, flags, global, output);
        case "sign-out": return await runSignIn("sign-out", rest, flags, global, output);
        case "status": return await cmdStatus(rest, flags, output);
        case "serve": return await cmdServe(rest, flags);
        case "try": return await cmdTry(rest, flags, output);
        default:
          output.error(`Usage: ${connectorCommand.usage}`);
          return 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (global.json) output.result({ ok: false, error: message }, message);
      else output.error(message);
      return 1;
    }
  },
};
