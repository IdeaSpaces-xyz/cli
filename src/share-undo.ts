/**
 * The command that takes back what one share did, named in the share's own result.
 *
 * It restores what stood before, so it is `share remove` only where nothing direct stood before: a change of an
 * existing grade is undone by setting the earlier one again, and a call that changed nothing has nothing to undo,
 * since removing then would take away access someone else gave. Each command names its repo, so it means the same
 * from any folder. Where the earlier standing can't be read, no command is claimed: `undo` is null and says why.
 */
import { listPersonShares, type PersonShareStanding, type ShareCapability, type ShareGrade, type ApiConfig } from "./auth/api.js";
import { canonicalRepoUrl } from "./repo-locator.js";

export interface ShareUndo {
  /** In order. Empty when the call changed nothing; null when no command can be named. */
  undo: string[] | null;
  undo_note?: string;
}

/** A handle or a hostname that is one shell word as written. */
const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

const repoArg = (config: ApiConfig, nodeId: string) => `--repo ${canonicalRepoUrl(config.apiUrl, nodeId)}`;
const gradeWord = (grade: ShareGrade) => (grade === "fork" ? "copy" : grade);

/** Derive a product grade only from an exact direct bundle. */
export function personStandingGrade(standing: Pick<PersonShareStanding, "direct_capabilities">): ShareGrade | null {
  const direct = new Set<ShareCapability>(standing.direct_capabilities);
  const hasContent = direct.has("read") || direct.has("write");
  const hasCopy = direct.has("space_copy");
  const hasFetch = direct.has("git_fetch");
  const hasPush = direct.has("git_push");
  // Current Collaborate stores edit + snapshot copy, with either both Git
  // rights or neither. Keep reading older content + Git bundles below; a
  // partial Git bundle remains custom access, not an inferred grade.
  if (direct.has("write") && hasCopy && hasFetch === hasPush) return "collaborate";
  if (hasContent && hasCopy && !hasFetch && !hasPush) return "fork";
  if (hasContent && !hasCopy && hasFetch && hasPush) return "collaborate";
  if (hasContent && !hasCopy && !hasFetch && !hasPush) return "explore";
  return null;
}

export function removeCommand(config: ApiConfig, nodeId: string, who: string): ShareUndo {
  // An @handle, a team, or a pending invitation's address; anything that isn't one shell word is not put in a command.
  const safe = /^(@|team:)/.test(who) ? PLAIN.test(who.replace(/^(@|team:)/, "")) : /^[A-Za-z0-9_][A-Za-z0-9_.+-]*@[A-Za-z0-9.-]+$/.test(who);
  return safe
    ? { undo: [`ideaspaces share remove ${who} ${repoArg(config, nodeId)}`] }
    : { undo: null, undo_note: `Find them with \`ideaspaces share list ${repoArg(config, nodeId)}\` and remove them there.` };
}

export function teamUndo(
  config: ApiConfig,
  nodeId: string,
  hostname: string,
  before: { grade: ShareGrade | null; direct_capabilities: readonly string[] } | null | undefined,
): ShareUndo {
  if (before === undefined) {
    return { undo: null, undo_note: `What ${hostname} had before couldn't be read. \`ideaspaces share remove team:${hostname} ${repoArg(config, nodeId)}\` takes away all its direct access here.` };
  }
  if (!before || !before.direct_capabilities.length) return removeCommand(config, nodeId, `team:${hostname}`);
  if (before.grade && PLAIN.test(hostname)) return { undo: [`ideaspaces share team ${hostname} --grade ${gradeWord(before.grade)} ${repoArg(config, nodeId)}`] };
  return { undo: null, undo_note: `${hostname} had custom access before, which no one command restores.` };
}

export async function standingsOrUndefined(config: ApiConfig, nodeId: string): Promise<PersonShareStanding[] | undefined> {
  try {
    return (await listPersonShares(config, nodeId)).standings;
  } catch {
    return undefined;
  }
}

/** After an approval: `before` and `after` are the target's direct standings around it. */
export function approvalUndo(
  config: ApiConfig,
  nodeId: string,
  userId: number,
  before: PersonShareStanding[] | undefined,
  after: PersonShareStanding[] | undefined,
): ShareUndo {
  const earlier = before?.find((row) => row.user_id === userId);
  const handle = after?.find((row) => row.user_id === userId)?.username ?? earlier?.username;
  if (!before || !handle) {
    return { undo: null, undo_note: `The approval stands, but who it was for or what they had before couldn't be read. See \`ideaspaces share list ${repoArg(config, nodeId)}\`.` };
  }
  const remove = removeCommand(config, nodeId, `@${handle}`);
  if (!earlier?.direct_capabilities.length || !remove.undo) return remove;
  const grade = personStandingGrade(earlier);
  if (!grade) return { undo: null, undo_note: `@${handle} had custom access before, which no one command restores.` };
  const history = earlier.direct_capabilities.includes("history") ? " --history" : "";
  return { undo: [...remove.undo, `ideaspaces share person @${handle} --grade ${gradeWord(grade)}${history} ${repoArg(config, nodeId)}`] };
}

export function undoText({ undo, undo_note }: ShareUndo): string {
  if (undo === null) return `\nUndo: ${undo_note}`;
  return undo.length ? `\nUndo: ${undo.join("\n  then: ")}` : "";
}
