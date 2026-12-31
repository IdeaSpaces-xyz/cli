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

/**
 * Someone else's text of more than one line, for a terminal or a window: lines and tabs stay; every kind of line
 * break becomes one kind, and other control characters, the ones that reorder text and invisible tags go.
 */
export function cleanText(value: string): string {
  return value.replace(/\r\n?|[\u000b\u000c\u0085\u2028\u2029]/g, "\n").replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u{E0000}-\u{E007F}]/gu, "");
}

/** A post's text where it is printed among others: every line indented past where any line of ours starts. */
export function indentedText(value: string): string {
  return cleanText(value).split("\n").map((line) => (line.trim() ? `    ${line}` : "")).join("\n");
}

/** Said once above posts printed with their text. */
export const POST_TEXT_NOTE = "Each post's text is indented under its first lines; an indented line never starts another post.";

/** `claimed by X` for a local author, or `no author claimed`. */
export function claimedBy(author: unknown): string {
  const name = singleLine(author);
  return name ? `claimed by ${name}` : "no author claimed";
}

/** Whether an entry names no other writer: no `written_by`, or an empty one (`written_by:` with nothing after it), as with an empty `to` or `map`. */
export const namesNoWriter = (frontmatter: object): boolean => ((frontmatter as Record<string, unknown>).written_by ?? undefined) === undefined;

/**
 * Who wrote an entry, for a line a person or an agent reads: the agent `written_by` names, shown as its
 * owner's agent and never alone, else the author. Both are claims.
 */
export function claimedWriter(frontmatter: Record<string, unknown>): string {
  const by = writtenBy(frontmatter);
  if (!by) return claimedBy(namesNoWriter(frontmatter) ? frontmatter.author : undefined);
  const agent = singleLine(by.name);
  const person = singleLine(frontmatter.author);
  return `claimed by ${agent}, ${person ? `${person}'s agent` : "an agent"}`;
}

/**
 * `written_by` for a row that also gives `author`, so its reader can tell who did the writing: the claim; `null` when the post
 * carries one that can't be read, so the author is never taken for the writer; absent when the post carries none, or an empty one.
 */
export function writtenByRow(frontmatter: object): { written_by?: WrittenBy | null } {
  return namesNoWriter(frontmatter) ? {} : { written_by: writtenBy(frontmatter as Record<string, unknown>) ?? null };
}

/**
 * Who wrote a post, for a line in a list, as the protocol's `look` prints it: `Scout, for Ann Lee`; the author where the post names
 * no other writer; `unknown writer, for Ann Lee` where it names one that can't be read. Undefined for nobody. All are claims.
 */
export function writerLine(row: { author?: unknown; written_by?: unknown }): string | undefined {
  const author = singleLine(row.author);
  if (row.written_by === undefined) return author || undefined;
  const writer = singleLine(writtenBy(row as Record<string, unknown>)?.name) || "unknown writer";
  return author ? `${writer}, for ${author}` : writer;
}

/** A folded mark as text: `done (claimed by Scout)`. A mark is a decision signal, so its author is a claim too. */
export function markText(mark: { mark: string; author?: string }): string {
  return `${singleLine(mark.mark, 60)} (${claimedBy(mark.author)})`;
}
