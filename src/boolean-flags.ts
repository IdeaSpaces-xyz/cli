/**
 * Yes-or-no flags, by one rule for every command (argv.ts `readBoolean`): off, false, no and 0 mean no; on, true, yes
 * and 1 mean yes; the flag alone means yes; any other value is refused before the command does anything.
 *
 * The parser keeps a word typed after a flag as its value, so a command that asked only whether the flag was there
 * read `--delete false` as delete. This runs once, before a command starts, and hands each one a real boolean. Which
 * flags are yes-or-no is the catalog's own word for the command being run: `--agent` is one on `create` and a name on
 * `agent runs`.
 */
import { BOOLEAN_WORDS, readBoolean } from "./argv.js";
import { entries } from "./agent-tools/data.js";
import { resolveEntry } from "./agent-tools/flags.js";
import type { Entry } from "./agent-tools/types.js";

/** Flags whose "no" says something that leaving them out doesn't: it stays, as `false`. For the rest, no is absent. */
const NO_IS_SAID: ReadonlySet<string> = new Set(["stage", "rebase", "closed", "include-dormant", "history"]);

/** The yes-or-no flag spellings a command's contract declares, aliases included. */
export function booleanFlags(entry: Entry): ReadonlySet<string> {
  return new Set(Object.entries(entry.cli?.flags ?? {})
    .filter(([name]) => entry.parameters.properties?.[name]?.type === "boolean")
    .flatMap(([, mapping]) => [mapping.flag, ...(mapping.aliases ?? [])].map((spelling) => spelling.replace(/^-+/, ""))));
}

/** Make each yes-or-no flag of this command a boolean, in place; throws for any other value. */
export function readBooleanFlags(command: string, args: string[], flags: Record<string, string | boolean>): void {
  const entry = resolveEntry(command, args) ?? (entries as readonly Entry[]).find((candidate) => candidate.cli?.argv[0] === command);
  if (!entry) return;
  const declared = booleanFlags(entry);
  for (const name of Object.keys(flags)) {
    if (!declared.has(name)) continue;
    const value = readBoolean(flags[name]);
    if (value === null) {
      const given = String(flags[name]).replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 60);
      throw new Error(`--${name} takes yes or no (${BOOLEAN_WORDS}), not "${given}". Nothing was done.`);
    }
    if (value || NO_IS_SAID.has(name)) flags[name] = value;
    else delete flags[name];
  }
}
