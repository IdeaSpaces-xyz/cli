import { normalizeGitBin } from "./git.js";
import type { GlobalFlags } from "./types.js";

// Flags that take no argument on any command (e.g. `ideaspaces map --orientation`).
const BOOLEAN_COMMAND_FLAGS = new Set(["hosted", "read-only", "orientation", "threads", "no-check-links", "no-commit", "send-conversation-numbers", "strip-conversation-numbers", "make-space"]);
// Flags one command repeats to give a list. Elsewhere the same name keeps its
// single value (`map add --root <index>` is not `search --root <dir>`).
const LIST_FLAGS: Record<string, string> = { root: "search" };
function setFlag(flags: Record<string, string | boolean>, key: string, value: string, command?: string): void {
  if (LIST_FLAGS[key] !== undefined && LIST_FLAGS[key] === command) {
    const previous: unknown = flags[key];
    (flags as Record<string, unknown>)[key] = [...(Array.isArray(previous) ? previous : []), value];
  } else if (key === "reach") {
    // Only agent run consumes this array; keep paths with commas intact.
    const previous: unknown = flags.reach;
    (flags as Record<string, unknown>).reach = [...(Array.isArray(previous) ? previous : []), value];
  } else {
    flags[key] = value;
  }
}

export interface ParsedArgs {
  global: GlobalFlags;
  command: string | undefined;
  args: string[];
  flags: Record<string, string | boolean>;
}

const YES_WORDS: ReadonlySet<string> = new Set(["on", "true", "yes", "1"]);
const NO_WORDS: ReadonlySet<string> = new Set(["off", "false", "no", "0"]);
export const BOOLEAN_WORDS = "on/off, true/false, yes/no, 1/0";

/** The one reading of a yes-or-no value: null for anything that is neither. */
export function readBoolean(value: unknown): boolean | null {
  if (typeof value === "boolean") return value;
  const word = typeof value === "string" ? value.trim().toLowerCase() : "";
  return YES_WORDS.has(word) ? true : NO_WORDS.has(word) ? false : null;
}

/** `readBoolean` for a flag that may be absent (`dflt`); any other value is refused. */
export function parseBool(value: unknown, dflt = true, flag?: string): boolean {
  if (value === undefined) return dflt;
  const read = readBoolean(value);
  if (read === null) throw new Error(`${flag ? `--${flag}` : "A yes-or-no flag"} takes yes or no (${BOOLEAN_WORDS}). Nothing was done.`);
  return read;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const global: GlobalFlags = { json: false, quiet: false, yes: false, help: false };
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let stopFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--") {
      stopFlags = true;
      continue;
    }

    if (!stopFlags && arg.startsWith("--")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const value = arg.slice(eqIdx + 1);

        if (key === "json") { global.json = parseBool(value, true, key); continue; }
        if (key === "quiet") { global.quiet = parseBool(value, true, key); continue; }
        if (key === "yes") { global.yes = parseBool(value, true, key); continue; }
        if (key === "help") { global.help = parseBool(value, true, key); continue; }
        if (key === "repo") { global.repo = value; continue; }
        if (key === "token-fd") { global.tokenFd = value; continue; }
        if (key === "person-fd") { global.personFd = value; continue; }
        if (key === "git-bin") {
          global.gitBin = normalizeGitBin(value);
          continue;
        }

        setFlag(flags, key, value, positional[0]);
        continue;
      }

      const key = arg.slice(2);
      // A flag that takes no value of its own still takes a yes-or-no word typed after it, so `--yes no`
      // is no. Anything else after it stays where it is (`--read-only agent run …` must not swallow `agent`).
      const said = i + 1 < argv.length ? readBoolean(argv[i + 1]) : null;
      if (BOOLEAN_COMMAND_FLAGS.has(key)) { flags[key] = said === null ? true : argv[++i]; continue; }
      if (key === "json" || key === "quiet" || key === "yes" || key === "help") {
        if (said !== null) i++;
        global[key] = said ?? true;
        continue;
      }
      // Check if next arg is a value
      if (key === "repo" && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        global.repo = argv[++i];
        continue;
      }
      if (key === "token-fd" || key === "person-fd") {
        // A descriptor number, never a secret: the host writes the token, or the person's witness, into it.
        if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) throw new Error(`--${key} requires a descriptor number`);
        global[key === "token-fd" ? "tokenFd" : "personFd"] = argv[++i];
        continue;
      }
      if (key === "git-bin") {
        if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
          throw new Error("--git-bin requires a path argument");
        }
        global.gitBin = normalizeGitBin(argv[++i]);
        continue;
      }
      // Command-specific flag with value
      if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        setFlag(flags, key, argv[++i], positional[0]);
      } else {
        flags[key] = true;
      }
    } else if (!stopFlags && /^-[a-zA-Z]$/.test(arg)) {
      // Single-letter short flag (e.g. `-m`). Takes the next token as its
      // value when present, else boolean. Maps to flags[<letter>]; commands
      // alias as needed (e.g. commit reads `m` || `message`).
      // Limitation: a value starting with `-` is read as a separate flag, so
      // for messages/values beginning with a hyphen use the long form
      // (`--message "-1"`), which only excludes `--`-prefixed tokens.
      const key = arg.slice(1);
      if (i + 1 < argv.length && !argv[i + 1].startsWith("-")) {
        flags[key] = argv[++i];
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }

  const command = positional[0];
  const args = positional.slice(1);
  return { global, command, args, flags };
}
