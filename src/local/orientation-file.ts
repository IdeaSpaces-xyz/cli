import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAX_LAUNCH_BYTES } from "./launch-text.js";

/**
 * What a session launched from a post starts with, handed to its runtime. A runtime takes it as one command-line argument,
 * and an argument has a bound (Windows' whole command line is 32,767 characters; Linux takes 128 KiB in one). Past the bound the
 * text goes in a file the runtime reads itself (`--append-system-prompt-file` on Claude Code, a file path on Pi), so size
 * refuses nothing (the human, 2026-12-16: "no limit"). The file is private to this run and removed when it ends.
 */
export interface HeldOrientation {
  /** The text as one string; empty when there is none. */
  text: string;
  /** Where the text is, when it is too large for an argument. */
  file?: string;
  release(): void;
}

export function holdOrientation(parts: ReadonlyArray<string | undefined>, bound: number = MAX_LAUNCH_BYTES): HeldOrientation {
  const text = parts.filter(Boolean).join("\n\n");
  if (Buffer.byteLength(text) <= bound) return { text, release: () => undefined };
  // A folder of its own, mode 0700: the Map's text is the person's, and a shared temp folder is every user's.
  const folder = mkdtempSync(join(tmpdir(), "ideaspaces-orientation-"));
  try {
    const file = join(folder, "orientation.md");
    writeFileSync(file, text, { mode: 0o600 });
    return { text, file, release: () => rmSync(folder, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}
