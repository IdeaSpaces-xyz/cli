import { writeSync } from "node:fs";
import { commandHelp, findCommand_, printHelp, printPowerHelp } from "./router.js";
import { handleError } from "./errors.js";
import { createOutput } from "./output.js";
import { STATUS_SECTIONS } from "./commands/status.js";
import { parseArgs } from "./argv.js";
import { takeTokenFd } from "./host-token-flag.js";
import { endWithHostSignal } from "./host-signal.js";
import { takePersonFd } from "./local/person-witness.js";
import { afterCommand } from "./update-check.js";
import { CLI_VERSION } from "./version.js";
import { catalogFlagError } from "./agent-tools/flags.js";
import { readBooleanFlags } from "./boolean-flags.js";
import { READING_COMMAND, withCallSettings } from "./git.js";

// ─── Main ──────────────────────────────────────────────────────────

/**
 * Replace a stream's `write` with a synchronous fd write (partial-write-safe,
 * retrying on EAGAIN). `process.stdout.write()` is non-blocking to a pipe:
 * output past the OS pipe buffer (~64 KB) is queued in the stream, and the CLI
 * calls `process.exit()` right after a command — terminating before the queued
 * tail drains. That truncated large output (e.g. a 100 KB `conversation get`) at
 * 64 KB, so the desktop read invalid JSON. The Node "drain before exit" trick
 * doesn't help the bun-compiled sidecar (bun's `process.exit()` doesn't await
 * it); a synchronous fd write blocks until the bytes reach the OS, in any
 * runtime. Installed here, in the real entry (never imported by tests), so test
 * stubs of `process.stdout.write` are untouched.
 */
function installSyncWriter(stream: NodeJS.WriteStream, fd: number): void {
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    let offset = 0;
    while (offset < buf.length) {
      try {
        offset += writeSync(fd, buf, offset, buf.length - offset);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EAGAIN") continue;
        throw err;
      }
    }
    const cb = rest.find((a) => typeof a === "function") as
      | ((e?: Error | null) => void)
      | undefined;
    cb?.();
    return true;
  }) as typeof stream.write;
}
installSyncWriter(process.stdout, 1);
installSyncWriter(process.stderr, 2);

let parsed: ReturnType<typeof parseArgs>;
try {
  parsed = parseArgs(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\nRun: ideaspaces --help\n`);
  process.exit(1);
}
const { global, command, args, flags } = parsed;

// Propagate explicit --git-bin to process.env.IDEASPACES_GIT_BIN so all
// downstream git operations, subprocesses, and protocol adapters honor the override.
if (global.gitBin) {
  process.env.IDEASPACES_GIT_BIN = global.gitBin;
}

if (!command && (flags.version !== undefined || flags.v !== undefined)) {
  const unknown = Object.keys(flags).find(flag => flag !== "version" && flag !== "v");
  if (unknown) { process.stderr.write(`Unknown flag for version: --${unknown}\n`); process.exit(1); }
  process.stdout.write(global.json ? `${JSON.stringify({ version: CLI_VERSION })}\n` : `${CLI_VERSION}\n`);
  process.exit(0);
}

if (!command || global.help && !command) {
  printHelp();
  process.exit(0);
}

// Handle "power" namespace
let resolvedCommand = command;
let resolvedArgs = args;

if (command === "power") {
  if (!args[0]) {
    printPowerHelp();
    process.exit(0);
  }
  resolvedCommand = args[0];
  resolvedArgs = args.slice(1);
}

// `status <section>` is the canonical spelling of a CLI-owned section whose
// definition still lives under its legacy name; `--help` should reach it.
if (command === "status" && args[0] !== undefined && Object.hasOwn(STATUS_SECTIONS, args[0])) {
  resolvedCommand = STATUS_SECTIONS[args[0]].name;
  resolvedArgs = args.slice(1);
}

const cmd = findCommand_(resolvedCommand);
if (!cmd) {
  process.stderr.write(`Unknown command: ${resolvedCommand}\nRun: ideaspaces --help\n`);
  process.exit(1);
}

if (global.help) {
  const help = commandHelp(cmd, resolvedArgs);
  if (!help) {
    process.stderr.write(`Unknown ${cmd.name} subcommand: ${resolvedArgs[0]}\nRun: ideaspaces ${cmd.name} --help\n`);
    process.exit(1);
  }
  process.stdout.write(help);
  process.exit(0);
}

// The protocol's own reads start Git with this process's environment, so the CLI's settings have to be in it.
// The commands that only read get the read setting too. None of them starts an agent, which would inherit it.
Object.assign(process.env, withCallSettings(process.env), ["map", "look", "navigate", "status", "search", "catalog", "board"].includes(cmd.name) ? READING_COMMAND : {});

try {
  // First, so a refusal below still leaves it closed: the person's witness, read once (person-witness.ts).
  takePersonFd(global.personFd, cmd.name, resolvedArgs[0]);
  const flagError = catalogFlagError(cmd.name, resolvedArgs, flags);
  if (flagError) throw new Error(flagError);
  // Before anything reads them: every yes-or-no flag as a boolean, or the command doesn't start.
  readBooleanFlags(cmd.name, resolvedArgs, flags);
  // Before the command does anything: read the host's token once and close the fd.
  takeTokenFd(global.tokenFd, cmd.name);
  const exitCode = await cmd.run(resolvedArgs, flags, global);
  afterCommand({ command: cmd.name, json: global.json, quiet: global.quiet });
  process.exit(endWithHostSignal(cmd.name, exitCode));
} catch (err) {
  const output = createOutput(global);
  const exitCode = handleError(err, output, { json: global.json, command: cmd.name });
  afterCommand({ command: cmd.name, json: global.json, quiet: global.quiet });
  process.exit(endWithHostSignal(cmd.name, exitCode));
}
