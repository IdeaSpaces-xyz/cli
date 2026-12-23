/**
 * `ideaspaces connector …` — build and check a connector repo.
 *
 * A connector is a repo of the connector kind: its `_agent/agreement.md` says
 * what a program or service is, how a person signs in to it, and what an agent
 * may do with it. The shape check is the protocol's (`checkConnector`, with its
 * conformance vectors); this command adds the parts with a disk, a network or a
 * process in them, so a builder and a host run the same checks.
 *
 * What couldn't be checked is labelled, not refused. The only refusal is a
 * folder the command can't read as a connector: past a bound, or unreadable.
 */

import { resolve } from "node:path";
import { checkConnector, type ConnectorCheck, type ConnectorFinding } from "@ideaspaces/protocol";
import { createOutput, type Output } from "../output.js";
import type { CommandDef, GlobalFlags } from "../types.js";
import { BOUNDS, TooMuch, readConnectorFolder } from "../connector/folder.js";

type Flags = Record<string, string | boolean>;

const CHECK_USAGE = "ideaspaces connector check [<dir>] [--json]";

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

/** Read a folder and check it. Never throws: what it can't read is in `could_not_read`. */
export async function checkConnectorFolder(dir: string): Promise<CheckReport> {
  const path = resolve(dir);
  try {
    const folder = await readConnectorFolder(path);
    return { path, ...checkConnector(folder), files: folder.bytes.size, hash: folder.hash };
  } catch (error) {
    const could_not_read = error instanceof TooMuch
      ? {
          code: error.bound,
          ...(error.path ? { path: error.path } : {}),
          limit: error.bound === "too_many_files" ? BOUNDS.files : error.bound === "file_too_large" ? BOUNDS.file_bytes : BOUNDS.total_bytes,
        }
      : { code: (error as NodeJS.ErrnoException).code ?? "unreadable" };
    return { path, connector: false, ready: false, missing: [], problems: [], warnings: [], could_not_read };
  }
}

const BOUND_WORDS: Record<string, string> = {
  too_many_files: "more files than a connector may have",
  file_too_large: "a file larger than a connector may have",
  too_large: "more bytes in all than a connector may have",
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

export const connectorCommand: CommandDef = {
  name: "connector",
  description: "Check a connector repo: its shape, its bounds and the holes it declares",
  usage: "ideaspaces connector <check> …",
  subcommands: { check: CHECK_USAGE },
  examples: ["ideaspaces connector check ./my-connector", "ideaspaces connector check --json"],
  help: [
    "A connector is a repo whose _agent/agreement.md says `agreement: connector:repo:<id>`.",
    "",
    "check reads every file outside .git/, never through a symbolic link, within the kind's",
    `bounds (${BOUNDS.files} files, ${BOUNDS.file_bytes / 1024} KiB a file, ${BOUNDS.total_bytes / 1024 / 1024} MiB in all), and runs the`,
    "protocol's connector check: what is missing, what is wrong, the labels a host shows",
    "beside the connector's own words, the kind version, and each declared hole.",
    "It exits 0 when the connector is ready, and 1 when it isn't or couldn't be read.",
  ].join("\n"),
  async run(args, _flags: Flags, global: GlobalFlags) {
    const output = createOutput(global);
    const sub = args[0];
    if (sub === "check") return cmdCheck(args.slice(1), output);
    output.error(`Usage: ${CHECK_USAGE}`);
    return 1;
  },
};
