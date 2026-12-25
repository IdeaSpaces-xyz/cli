import { writtenBy, type WrittenBy } from "./writer-identity.js";
/**
 * Words a local writer chose, put on one line.
 *
 * An author, a mark and a name in a post file are whatever the writer typed, and a reader prints them
 * into text an agent reads. A newline in one would let it forge the line that follows, so each is
 * reduced to a single line first: line breaks and control characters become one space. The label
 * "claimed by" says what the name is; this keeps it from lying about where the line ends.
 */

const LINE_BREAKS_AND_CONTROLS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;

/** The text on one line, trimmed, and cut at `max` characters with an ellipsis. */
export function singleLine(value: unknown, max = 120): string {
  const text = typeof value === "string" ? value.replace(LINE_BREAKS_AND_CONTROLS, " ").replace(/ {2,}/g, " ").trim() : "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** `claimed by X` for a local author, or `no author claimed`. */
export function claimedBy(author: unknown): string {
  const name = singleLine(author);
  return name ? `claimed by ${name}` : "no author claimed";
}

/**
 * Who wrote an entry, for a line a person or an agent reads: the agent `written_by` names, shown as its
 * owner's agent and never alone, or the Space when it says no agent was picked, else the author. All are claims.
 */
export function claimedWriter(frontmatter: Record<string, unknown>): string {
  const by = writtenBy(frontmatter);
  return by ? claimedFor(by, frontmatter.author) : claimedBy(frontmatter.written_by === undefined ? frontmatter.author : undefined);
}
const claimedFor = (by: WrittenBy, author: unknown): string => `claimed by ${besidePerson(by, author)}`;
function besidePerson(by: WrittenBy, author: unknown): string {
  const person = singleLine(author);
  const what = by.space ? "Space" : "agent";
  return `${singleLine(by.name)}, ${person ? `${person}'s ${what}` : by.space ? "a Space" : "an agent"}`;
}

/** The writer in full, without "claimed by": `Home, Ann Lee's Space`; the author where no one else wrote. Undefined for nobody. */
export function writerInFull(frontmatter: { author?: unknown; written_by?: unknown }): string | undefined {
  const by = writtenBy(frontmatter as Record<string, unknown>);
  return by ? besidePerson(by, frontmatter.author) : authorAlone(frontmatter);
}
/** The one name an entry is listed under: the agent's or the Space's, never the person's beside it; else the author. */
export function writerListed(frontmatter: { author?: unknown; written_by?: unknown }): string | undefined {
  const by = writtenBy(frontmatter as Record<string, unknown>);
  return by ? singleLine(by.name) : authorAlone(frontmatter);
}
const authorAlone = (frontmatter: { author?: unknown; written_by?: unknown }): string | undefined =>
  frontmatter.written_by === undefined && typeof frontmatter.author === "string" && frontmatter.author.trim() ? frontmatter.author : undefined;
/** `written_by` for a JSON row that also gives `author`, so its reader can tell who did the writing. */
export function writtenByRow(frontmatter: object): { written_by?: WrittenBy } {
  const by = writtenBy(frontmatter as Record<string, unknown>);
  return by ? { written_by: by } : {};
}

/**
 * A folded mark as text: `done (claimed by Scout)`. A mark is a decision signal, so its writer is a claim too, and an agent's
 * or a Space's is never shown as the person's beside it in `author` (Security, 2026-12-24, W3).
 */
export function markText(mark: { mark: string; author?: string; writtenBy?: WrittenBy }): string {
  return `${singleLine(mark.mark, 60)} (${mark.writtenBy ? claimedFor(mark.writtenBy, mark.author) : claimedBy(mark.author)})`;
}
