import { writtenBy } from "./writer-identity.js";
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
 * owner's agent and never alone, else the author. Both are claims.
 */
export function claimedWriter(frontmatter: Record<string, unknown>): string {
  const by = writtenBy(frontmatter);
  if (!by) return claimedBy(frontmatter.written_by === undefined ? frontmatter.author : undefined);
  const agent = singleLine(by.name);
  const person = singleLine(frontmatter.author);
  return `claimed by ${agent}, ${person ? `${person}'s agent` : "an agent"}`;
}

/** A folded mark as text: `done (claimed by Scout)`. A mark is a decision signal, so its author is a claim too. */
export function markText(mark: { mark: string; author?: string }): string {
  return `${singleLine(mark.mark, 60)} (${claimedBy(mark.author)})`;
}
