/**
 * What `look` prints around the target: the frame the protocol's renderer is asked for, and the
 * two facts the protocol's text leaves to the host (where the file stands in history, and the id
 * `write --if-match` takes).
 *
 * The frame is the protocol's (0.37.0, `renderContentLook(result, { frame })`): `short` prints the
 * target, one line naming the nearest Agreement to read before writing there, and one line counting
 * what the full frame holds; `full` is the whole frame. The CLI chooses between them:
 *
 *   short (default)   every read; the app, the MCP server and Pi pass the same option.
 *   full              `--frame full`, and also `--agreement full` and `--contract`, which ask
 *                     about the frame itself.
 */

import {
  pathRevision,
  renderContentLook,
  shortContentLook,
  type ContentLookFrame,
  type ContentLookManifest,
  type ContentLookOmitted,
} from "@ideaspaces/protocol";
import { localEffectCapabilities, localEffectGitRunner } from "../local-effects-adapter.js";

export type FrameMode = ContentLookFrame;

/** `--frame short|full`; `undefined` when not given, `null` when not one of the two. */
export function parseFrame(value: string | boolean | undefined): FrameMode | null | undefined {
  if (value === undefined) return undefined;
  return value === "short" || value === "full" ? value : null;
}

/**
 * The frame an invocation prints: the one asked for. Asking for the Agreement in full, or naming
 * which contract to read the frame from, is asking about the frame, so those read as full.
 */
export function frameFor(flag: FrameMode | undefined, asked: { agreement?: string; contract?: string }): FrameMode {
  return flag ?? (asked.agreement === "full" || asked.contract !== undefined ? "full" : "short");
}

/** The text of a look, the protocol's, at the frame asked for. */
export function renderFramed(looked: ContentLookManifest, mode: FrameMode): string {
  return renderContentLook(looked, { frame: mode });
}

/** The `--json` result's reference at the frame asked for, with what a short frame left out said in `frame`. */
export function framedData(
  looked: ContentLookManifest,
  mode: FrameMode,
): { looked: ContentLookManifest; frame: { mode: FrameMode; omitted?: ContentLookOmitted } } {
  if (mode === "full") return { looked, frame: { mode } };
  const short = shortContentLook(looked);
  return { looked: short.result, frame: { mode, omitted: short.omitted } };
}

// ---------------------------------------------------------------------------------------------
// Where the target stands in history, and the id write takes
// ---------------------------------------------------------------------------------------------

export interface LookHistory {
  state: "in_history" | "not_yet" | "none";
  /** Changes to this path that are not in history: 1 or 0 for a file, the count for a folder. */
  waiting: number;
  commit: string | null;
  date: string | null;
}

/** The id `write --if-match` compares: the Git blob of the file now. `null` for a folder. */
export interface LookIdentity {
  history: LookHistory;
  if_match: string | null;
}

/**
 * The protocol prints `placement: history` for every target: the place its text takes in a
 * conversation, not a fact about Git. An agent asking "is it saved" read a wrong yes. This reads
 * the answer from Git instead, with the same revision the `write` verb checks.
 */
export async function lookIdentity(repoRoot: string | null, position: string, kind: "markdown" | "directory"): Promise<LookIdentity> {
  const none: LookIdentity = { history: { state: "none", waiting: 0, commit: null, date: null }, if_match: null };
  if (!repoRoot) return none;
  const spec = position === "." ? "." : `:(literal)${position}`;
  try {
    const ran = await localEffectGitRunner(repoRoot, ["rev-parse", "--is-inside-work-tree"]);
    if (!ran.ok) return none;
    const log = await localEffectGitRunner(repoRoot, ["log", "-1", "--format=%h%x09%cs", "--", spec]);
    const [commit, date] = log.ok && log.stdout.trim() ? log.stdout.trim().split("\t") : [null, null];
    if (kind === "markdown") {
      const reviewed = await pathRevision(repoRoot, position, localEffectCapabilities.git, localEffectCapabilities.filesystem);
      if (reviewed.status === "error") return { history: { state: commit ? "in_history" : "not_yet", waiting: 0, commit, date }, if_match: null };
      const { worktree, head } = reviewed.revision;
      const inHistory = head !== null;
      return {
        history: { state: inHistory ? "in_history" : "not_yet", waiting: inHistory && worktree !== head ? 1 : 0, commit: inHistory ? commit : null, date: inHistory ? date : null },
        if_match: worktree,
      };
    }
    const status = await localEffectGitRunner(repoRoot, ["status", "--porcelain", "--", spec]);
    const waiting = status.ok ? status.stdout.split("\n").filter((line) => line.trim()).length : 0;
    return { history: { state: commit ? "in_history" : waiting ? "not_yet" : "none", waiting, commit, date }, if_match: null };
  } catch {
    return none;
  }
}

/** The text that takes the place of the protocol's `placement` line. */
export function identityLines(identity: LookIdentity): string[] {
  const { history } = identity;
  const where = history.state === "in_history"
    ? `in history, last changed ${history.commit}${history.date ? ` (${history.date})` : ""}${history.waiting ? `; ${history.waiting === 1 ? "a change is" : `${history.waiting} changes are`} waiting` : ""}`
    : history.state === "not_yet" ? "not in history yet"
    : "none here; this folder keeps no history";
  return [`  history: ${where}`, ...(identity.if_match ? [`  if-match: ${identity.if_match}`] : [])];
}

/**
 * Put the identity lines where the protocol's `  placement: history` line is (a full frame), or after
 * the `  revision:` line where a short frame leaves it out. A text with neither is left alone.
 */
export function withIdentity(text: string, identity: LookIdentity): string {
  return replacePlacement(text, identityLines(identity));
}

/** A read at a commit is in history by definition: the line says which commit. */
export function withPinned(text: string, commit: string): string {
  return replacePlacement(text, [`  history: read as it was at ${commit.slice(0, 12)}`]);
}

function replacePlacement(text: string, replacement: string[]): string {
  const lines = text.split("\n");
  const from = Math.max(0, lines.indexOf("Look:"));
  const placement = lines.indexOf("  placement: history", from);
  if (placement >= 0) {
    lines.splice(placement, 1, ...replacement);
    return lines.join("\n");
  }
  const revision = lines.findIndex((line, index) => index > from && line.startsWith("  revision: "));
  if (revision < 0) return text;
  lines.splice(revision + 1, 0, ...replacement);
  return lines.join("\n");
}
