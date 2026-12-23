/**
 * `ideaspaces connector …` — build, check, install and try a connector repo.
 *
 * A connector is a repo of the connector kind: its `_agent/agreement.md` says what a program or
 * service is, how a person signs in to it, and what an agent may do with it. The shape check is the
 * protocol's (`checkConnector`, with its conformance vectors); this command adds the parts with a
 * disk, a network or a process in them, so a builder and a host run the same checks and holes:
 *
 * - `check`: the folder within the kind's bounds, then the protocol's check.
 * - `provenance`: a published npm package's build record, for a builder to copy into `publisher`.
 * - `install-plan` and `install`: the npm_official hole.
 * - `status`: the status hole. `login` and `logout`: the own_login hole.
 * - `try`: all of it into a scratch folder.
 *
 * What couldn't be checked is labelled, not refused. Every subcommand answers in JSON with `--json`;
 * `login` and `logout` then write one JSON object per line as the tool runs.
 */

import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { checkConnector, type ConnectorCheck, type ConnectorFinding } from "@ideaspaces/protocol";
import {
  parseFrontmatter,
  readInstallDeclaration,
  readOwnLoginDeclaration,
  readStatusDeclaration,
  type InstallDeclaration,
  type OwnLoginDeclaration,
  type StatusDeclaration,
} from "@ideaspaces/protocol/connector";
import { configDir } from "../auth/config-dir.js";
import { createOutput, type Output } from "../output.js";
import type { CommandDef, GlobalFlags } from "../types.js";
import { BOUNDS, TooMuch, readConnectorFolder } from "../connector/folder.js";
import { fetcher, plan, provenanceOf, type HoleDeps, type Label, type Plan } from "../connector/npm-official.js";
import { TOOL_ID, installTool, installedTool, type InstallResult } from "../connector/tools.js";
import { toolStatus, type StatusAnswer } from "../connector/status.js";
import { runOwnLogin, type LoginStep } from "../connector/login.js";

type Flags = Record<string, string | boolean>;

const USAGE = {
  check: "ideaspaces connector check [<dir>] [--json]",
  provenance: "ideaspaces connector provenance <package>[@<version>] [--json]",
  "install-plan": "ideaspaces connector install-plan [<dir>] [--version <v>] [--into <tools>] [--id <id>] [--json]",
  install: "ideaspaces connector install [<dir>] --version <v> [--into <tools>] [--id <id>] [--json]",
  status: "ideaspaces connector status [<dir>] [--into <tools>] [--id <id>] [--json]",
  login: "ideaspaces connector login [<dir>] [--option <id>[,<id>…]] [--into <tools>] [--id <id>] [--json]",
  logout: "ideaspaces connector logout [<dir>] [--into <tools>] [--id <id>] [--json]",
  try: "ideaspaces connector try [<dir>] [<empty scratch folder>] [--json]",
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
          limit: error.bound === "too_many_files" ? BOUNDS.files : error.bound === "file_too_large" ? BOUNDS.file_bytes : BOUNDS.total_bytes,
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
};

function finding(f: ConnectorFinding): string {
  const where = [f.field, f.file && (f.line ? `${f.file}:${f.line}` : f.file)].filter(Boolean).join(" in ");
  return `  ${f.code}${where ? `: ${where}` : ""}${f.detail ? ` (${f.detail})` : ""}`;
}

export function describeCheck(report: CheckReport): string {
  if (report.could_not_read) {
    const r = report.could_not_read;
    const what = BOUND_WORDS[r.code] ?? `an error reading it (${r.code})`;
    return `Couldn't read ${report.path} as a connector: ${what}${r.limit ? `, the limit is ${r.limit}` : ""}${r.path ? `, at ${r.path}` : ""}.`;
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
  const holes = Object.entries(report.holes ?? {});
  if (holes.length) {
    lines.push("holes:");
    for (const [step, h] of holes) {
      lines.push(`  ${step}: ${h.hole}, ${h.usable ? "usable" : "not usable as declared"}${h.skipped?.length ? ` (skipped: ${h.skipped.join(", ")})` : ""}`);
    }
  }
  if (report.missing.length) lines.push("missing:", ...report.missing.map((m) => `  ${m}`));
  if (report.problems.length) lines.push("problems:", ...report.problems.map(finding));
  if (report.warnings.length) lines.push("labels:", ...report.warnings.map(finding));
  if (report.hash) lines.push(`files: ${report.files}, hash: ${report.hash}`);
  return lines.join("\n");
}

async function cmdCheck(args: string[], output: Output): Promise<number> {
  const report = await checkConnectorFolder(args[0] ?? ".");
  output.result(report, describeCheck(report));
  return report.ready ? 0 : 1;
}

// ---- what the holes need from a connector folder

/** Thrown with words for the person; the command prints it and exits 1. */
class Refused extends Error {}

interface Connector {
  dir: string;
  id: string;
  report: CheckReport;
  install: InstallDeclaration | null;
  status: StatusDeclaration | null;
  signIn: OwnLoginDeclaration | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

async function readConnector(dir: string, flags: Flags): Promise<Connector> {
  const { report, frontmatter } = await readAndCheck(dir);
  if (!report.connector || !frontmatter) throw new Refused(describeCheck(report));
  const id = typeof flags.id === "string" ? flags.id : basename(report.path).toLowerCase();
  if (!TOOL_ID.test(id)) throw new Refused(`${id} can't name the tool's folder: give one with --id, in lowercase letters, digits and hyphens, up to 40.`);
  const block = isObj(frontmatter.connector) ? frontmatter.connector : {};
  const credential = isObj(block.credential) ? block.credential : {};
  const valid = isObj(credential.valid) ? credential.valid : {};
  return {
    dir: report.path,
    id,
    report,
    install: readInstallDeclaration(block.install),
    status: valid.hole === "status" ? readStatusDeclaration(valid.status) : null,
    signIn: readOwnLoginDeclaration(credential.sign_in),
  };
}

const needInstall = (c: Connector): InstallDeclaration => {
  if (!c.install) throw new Refused(`${c.dir} declares no install this command can use: connector.install with hole: npm_official. Run \`ideaspaces connector check ${c.dir}\` to see why.`);
  return c.install;
};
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
        ...(p.commit ? ["", `built from commit ${p.commit}: the lockfile is read there.`] : []),
      ].join("\n")
    : `${r.package}@${r.version} has ${p ? `a build record that doesn't verify: ${p.why}` : "no build record"}, so npm_official can't install it.`;
  output.result(r, human);
  return p?.verified ? 0 : 1;
}

// ---- install-plan and install

async function cmdInstallPlan(args: string[], flags: Flags, output: Output): Promise<number> {
  const c = await readConnector(args[0] ?? ".", flags);
  const current = await installedTool(toolsDir(flags), c.id);
  const p = await plan(needInstall(c), holeDeps(), {
    ...(typeof flags.version === "string" ? { wanted: flags.version } : {}),
    ...(current ? { installed: current.version } : {}),
  });
  output.result({ id: c.id, installed: current?.version ?? null, ...p }, describePlan(p) + (current ? `\ninstalled now: ${current.version}` : ""));
  return p.ok ? 0 : 1;
}

function describeInstall(r: InstallResult): string {
  return [
    `Installed ${r.plan.package}@${r.installed} for ${r.id}: ${r.files} files, ${(r.downloaded_bytes / 1024 / 1024).toFixed(1)} MB downloaded, no script run.`,
    `in: ${r.folder}`,
    ...describeLabels(r.plan.labels),
  ].join("\n");
}

async function cmdInstall(args: string[], flags: Flags, output: Output): Promise<number> {
  if (typeof flags.version !== "string") throw new Refused(`install takes the exact version the plan showed: ${USAGE.install}. Run install-plan first.`);
  const c = await readConnector(args[0] ?? ".", flags);
  const r = await installTool(toolsDir(flags), c.id, needInstall(c), flags.version, holeDeps());
  output.result(r, describeInstall(r));
  return 0;
}

// ---- status

const STATE_WORDS: Record<StatusAnswer["state"], string> = {
  missing: "isn't installed",
  changed: "changed on disk since it was installed: install it again",
  connected: "is signed in",
  not_connected: "isn't signed in",
  cant_check: "couldn't say whether it's signed in",
};

function describeStatus(id: string, s: StatusAnswer): string {
  const version = "version" in s ? ` ${s.version}` : "";
  const as = s.state === "connected" && s.as ? ` as ${s.as}` : "";
  const why = s.state === "cant_check" ? `: ${s.why}` : "";
  return `${id}${version} ${STATE_WORDS[s.state]}${as}${why}.`;
}

async function cmdStatus(args: string[], flags: Flags, output: Output): Promise<number> {
  const c = await readConnector(args[0] ?? ".", flags);
  if (!c.status || !c.install) throw new Refused(`${c.dir} declares no status this command can run: connector.credential.valid with hole: status, and an install.`);
  const s = await toolStatus(toolsDir(flags), c.id, c.install.run.entry, c.status);
  output.result({ id: c.id, ...s }, describeStatus(c.id, s));
  return s.state === "connected" || s.state === "not_connected" ? 0 : 1;
}

// ---- login and logout

function chosenFlags(decl: OwnLoginDeclaration, flags: Flags): string[] {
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

async function runLogin(which: "login" | "logout", args: string[], flags: Flags, global: GlobalFlags, output: Output): Promise<number> {
  const c = await readConnector(args[0] ?? ".", flags);
  if (!c.signIn || !c.install) throw new Refused(`${c.dir} declares no sign-in this command can run: connector.credential.sign_in with hole: own_login, and an install.`);
  const argv = which === "login" ? [...c.signIn.login, ...chosenFlags(c.signIn, flags)] : c.signIn.logout;
  if (!argv) throw new Refused(`${c.id}'s sign-in declares no logout.`);
  const write = (event: Record<string, unknown>) => process.stdout.write(JSON.stringify(event) + "\n");
  const step = (s: LoginStep) => {
    if (global.json) write(s);
    else process.stdout.write(s.type === "auth_url" ? `Open ${s.url}\n` : `${s.message}\n`);
  };
  const run = await runOwnLogin(toolsDir(flags), c.id, c.install.run.entry, argv, c.signIn.hosts, step);
  const stop = () => run.cancel();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const end = await run.done;
  process.off("SIGINT", stop);
  process.off("SIGTERM", stop);
  const ok = end.exit === 0 && !end.cancelled && !end.timed_out;
  const word = which === "login" ? (ok ? "Signed in" : "Not signed in") : (ok ? "Signed out" : "Not signed out");
  const why = end.cancelled ? ": cancelled" : end.timed_out ? ": it took more than ten minutes" : ok ? "" : `: ${c.id} exited ${end.exit ?? "without an exit code"}`;
  if (global.json) write({ type: "done", [which === "login" ? "signed_in" : "signed_out"]: ok, version: run.version, ...end });
  else output.log(`${word}${why}.`);
  return ok ? 0 : 1;
}

// ---- try

interface TryReport {
  check: CheckReport;
  scratch: string;
  plan?: Plan;
  install?: Omit<InstallResult, "plan">;
  status?: StatusAnswer;
  stopped?: string;
}

function describeTry(t: TryReport): string {
  const lines = [describeCheck(t.check), ""];
  if (t.plan) lines.push(describePlan(t.plan), "");
  if (t.install) lines.push(`Installed into ${t.install.folder}: ${t.install.files} files, ${(t.install.downloaded_bytes / 1024 / 1024).toFixed(1)} MB downloaded, no script run; ${t.install.checked === "version" ? `it answered --version with ${t.install.installed}` : "it was not run before it was switched in (labelled)"}.`);
  if (t.status) lines.push(`status: ${describeStatus(t.install?.id ?? "the tool", t.status)}`);
  if (t.stopped) lines.push(`Stopped: ${t.stopped}`);
  lines.push(`scratch: ${t.scratch} (remove it when you're done)`);
  return lines.join("\n");
}

async function cmdTry(args: string[], flags: Flags, output: Output): Promise<number> {
  const dir = args[0] ?? ".";
  let scratch: string;
  if (args[1]) {
    scratch = resolve(args[1]);
    if (existsSync(scratch) && readdirSync(scratch).length) throw new Refused(`${scratch} isn't empty: try installs only into an empty scratch folder.`);
  } else scratch = mkdtempSync(join(tmpdir(), "connector-try-"));
  const t: TryReport = { check: (await readAndCheck(dir)).report, scratch };
  const done = (): number => { output.result(t, describeTry(t)); return t.stopped ? 1 : 0; };
  if (!t.check.connector) { t.stopped = "it isn't a connector"; return done(); }
  const c = await readConnector(dir, flags);
  if (!c.install) { t.stopped = "it declares no install to try (connector.install with hole: npm_official)"; return done(); }
  t.plan = await plan(c.install, holeDeps());
  if (!t.plan.ok || !t.plan.version) { t.stopped = "the plan can't be installed"; return done(); }
  try {
    const { plan: _plan, ...installed } = await installTool(scratch, c.id, c.install, t.plan.version, holeDeps());
    t.install = installed;
  } catch (error) {
    t.stopped = error instanceof Error ? error.message : String(error);
    return done();
  }
  if (c.status) t.status = await toolStatus(scratch, c.id, c.install.run.entry, c.status);
  return done();
}

// ---- the command

const HELP = [
  "A connector is a repo whose _agent/agreement.md says `agreement: connector:repo:<id>`.",
  "",
  "check reads every file outside .git/, never through a symbolic link, within the kind's bounds",
  `(${BOUNDS.files} files, ${BOUNDS.file_bytes / 1024} KiB a file, ${BOUNDS.total_bytes / 1024 / 1024} MiB in all), and runs the protocol's connector check:`,
  "what is missing, what is wrong, the labels a host shows beside the connector's own words, the",
  "kind version, and each declared hole. It exits 0 when the connector is ready.",
  "",
  "install-plan and install use the npm_official hole: the registry's signature on every package,",
  "the package's provenance against the declared publisher, the versions from the publisher's own",
  "lockfile (pnpm or npm), a waiting period, and no install script, ever. What couldn't be checked",
  "is labelled; what was checked and failed installs nothing. A tool goes into --into (default",
  "~/.ideaspaces/tools), in <id>/<version>-<platform>-<arch>, and is checked before every run.",
  "",
  "status, login and logout run the installed tool's own commands, as the connector declares them.",
  "The tool keeps its own sign-in. With --json, login and logout write one JSON object per line.",
  "",
  "try checks, plans, installs into a scratch folder and asks the status: all a builder can measure.",
].join("\n");

export const connectorCommand: CommandDef = {
  name: "connector",
  description: "Check, install and try a connector repo: its shape, its bounds and the holes it declares",
  usage: "ideaspaces connector <check|provenance|install-plan|install|status|login|logout|try> …",
  subcommands: USAGE,
  examples: [
    "ideaspaces connector check ./my-connector",
    "ideaspaces connector provenance wrangler",
    "ideaspaces connector try ./my-connector",
    "ideaspaces connector install-plan ./wrangler --json",
    "ideaspaces connector install ./wrangler --version 4.176.0",
    "ideaspaces connector login ./wrangler --json",
  ],
  help: HELP,
  async run(args, flags: Flags, global: GlobalFlags) {
    const output = createOutput(global);
    const [sub, ...rest] = args;
    try {
      switch (sub) {
        case "check": return await cmdCheck(rest, output);
        case "provenance": return await cmdProvenance(rest, output);
        case "install-plan": return await cmdInstallPlan(rest, flags, output);
        case "install": return await cmdInstall(rest, flags, output);
        case "status": return await cmdStatus(rest, flags, output);
        case "login": return await runLogin("login", rest, flags, global, output);
        case "logout": return await runLogin("logout", rest, flags, global, output);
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
