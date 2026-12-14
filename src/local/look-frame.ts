/**
 * What `look` prints around the target: the frame, and the two facts the protocol's text leaves
 * to the host (where the file stands in history, and the id `write --if-match` takes).
 *
 * The protocol returns a frame with every read: the Focus lines, every Agreement in scope as a
 * summary, and every skill. In Home that was 4.4 to 5.8 KB, 72 to 90 percent of a small answer
 * (AX's rung table, 2026-12-12). The protocol's result is unchanged and complete; this module
 * chooses how much of it the CLI prints and returns:
 *
 *   short (default)  the target, one line naming the nearest Agreement to read before writing
 *                    there, and one line saying what is behind `--frame full`.
 *   full             the protocol's frame as it renders it.
 *
 * `--agreement full` asks for the Agreement itself, and `--contract` names the frame to read, so
 * either reads as `--frame full`.
 */

import { relative, sep } from "node:path";
import {
  pathRevision,
  renderContentLook,
  type ContentLookManifest,
} from "@ideaspaces/protocol";
import { localEffectCapabilities, localEffectGitRunner } from "../local-effects-adapter.js";

export type FrameMode = "short" | "full";

type OkLook = Extract<ContentLookManifest, { status: "ok" }>;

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

export interface FrameOmitted {
  /** Agreements and other contract files left out, beside the nearest one shown. */
  contract: number;
  skills: number;
}

/**
 * The protocol's result with a short reference: the nearest Agreement kept, the rest counted
 * in `frame`. The tree is already `null` for a look. The skills array is empty and says so.
 */
export function shortLook<T extends OkLook>(looked: T): { looked: T; omitted: FrameOmitted } {
  const { contract, skills } = looked.reference;
  const nearest = nearestTerms(contract);
  const kept = nearest ? [nearest] : [];
  const omitted = { contract: contract.length - kept.length, skills: skills.length };
  return {
    looked: { ...looked, reference: { ...looked.reference, contract: kept, skills: [] } },
    omitted,
  };
}

function nearestTerms<T extends { name: string }>(contract: T[]): T | undefined {
  // The protocol lists the shallowest level first; the nearest Agreement (or, for a Foundation
  // read, the Foundation itself) is the last one named so.
  for (const name of ["agreement", "foundation"]) {
    for (let index = contract.length - 1; index >= 0; index--) if (contract[index].name === name) return contract[index];
  }
  return undefined;
}

/** The text of a look: the protocol's, or the short frame followed by the same target block. */
export function renderFramed(looked: OkLook, mode: FrameMode): string {
  if (mode === "full") return renderContentLook(looked);
  const { looked: trimmed, omitted } = shortLook(looked);
  const rendered = renderContentLook({
    ...trimmed,
    reference: { ...trimmed.reference, contract: [], skills: [] },
  });
  return `${shortFrameLines(trimmed, omitted)}${targetBlock(rendered)}`;
}

/** Everything from the line that is exactly `Look:` (the protocol's boundary between frame and target). */
function targetBlock(rendered: string): string {
  const lines = rendered.split("\n");
  const at = lines.indexOf("Look:");
  return (at < 0 ? lines : lines.slice(at)).join("\n");
}

function shortFrameLines(looked: OkLook, omitted: FrameOmitted): string {
  const { reference } = looked;
  const lines: string[] = [];
  const nearest = reference.contract[0];
  const agreement = nearest?.name === "agreement";
  if (nearest) {
    const where = relative(reference.spaceRoot, nearest.path).split(sep).join("/");
    lines.push(`Terms here (reference, not yours): ${where}${agreement ? " — read it in full before writing here." : "."}`);
  }
  const kind = agreement ? "Agreement" : "contract file";
  const behind = [
    omitted.contract > 0 ? `${omitted.contract} more ${kind}${omitted.contract === 1 ? "" : "s"}` : "",
    omitted.skills > 0 ? `${omitted.skills} skill${omitted.skills === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  if (behind.length) lines.push(`Behind --frame full: ${behind.join(", ")}, and the Focus lines.`);
  return lines.length ? `${lines.join("\n")}\n\n` : "";
}

/** The `--json` result's reference, short, with what was left out said in `frame`. */
export function framedData<T extends OkLook>(looked: T, mode: FrameMode): { looked: T; frame: { mode: FrameMode; omitted?: FrameOmitted } } {
  if (mode === "full") return { looked, frame: { mode } };
  const short = shortLook(looked);
  return { looked: short.looked, frame: { mode, omitted: short.omitted } };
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

/** Put the identity lines where the protocol's `  placement: history` line is; a text without one is left alone. */
export function withIdentity(text: string, identity: LookIdentity): string {
  const lines = text.split("\n");
  const at = lines.indexOf("  placement: history", Math.max(0, lines.indexOf("Look:")));
  if (at < 0) return text;
  lines.splice(at, 1, ...identityLines(identity));
  return lines.join("\n");
}

/** A read at a commit is in history by definition: the line says which commit. */
export function withPinned(text: string, commit: string): string {
  const lines = text.split("\n");
  const at = lines.indexOf("  placement: history", Math.max(0, lines.indexOf("Look:")));
  if (at < 0) return text;
  lines.splice(at, 1, `  history: read as it was at ${commit.slice(0, 12)}`);
  return lines.join("\n");
}
