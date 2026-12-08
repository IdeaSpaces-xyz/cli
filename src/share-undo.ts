/**
 * The command that takes back what one share did, named in the share's own result.
 *
 * A grade is set, not added: sharing again at another grade raises or lowers what stood there. So the undo is
 * `share remove` only where nothing direct stood before; where something did, it is sharing at that grade again;
 * and a call that changed nothing has nothing to undo, since removing then would take away access someone else
 * gave. Where no command gives back exactly what stood before, or it couldn't be read, none is claimed: `undo` is
 * null and says why. Each command names its repo, so it means the same from any folder.
 */
import { listPersonShares, type PersonShareStanding, type ShareGrade, type ApiConfig } from "./auth/api.js";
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
const CAPABILITY_WORDS: Readonly<Record<string, string>> = { read: "view", write: "edit", history: "version history", space_copy: "copy", git_fetch: "clone", git_push: "push" };

/**
 * The grade whose direct access is exactly this, or null when sharing at no grade writes it back. Version history
 * and Git access held on their own come with no grade, so access that had them can't be restored. Edit includes view.
 */
export function restorableGrade(capabilities: readonly string[]): ShareGrade | null {
  const held = new Set(capabilities);
  const edit = held.delete("write");
  const view = held.delete("read") || edit;
  const copy = held.delete("space_copy");
  if (!view || held.size) return null;
  if (edit) return copy ? "collaborate" : null;
  return copy ? "fork" : "explore";
}

export function removeCommand(config: ApiConfig, nodeId: string, who: string): ShareUndo {
  // An @handle, a team, or a pending invitation's address; anything that isn't one shell word is not put in a command.
  const safe = /^(@|team:)/.test(who) ? PLAIN.test(who.replace(/^(@|team:)/, "")) : /^[A-Za-z0-9_][A-Za-z0-9_.+-]*@[A-Za-z0-9.-]+$/.test(who);
  return safe
    ? { undo: [`ideaspaces share remove ${who} ${repoArg(config, nodeId)}`] }
    : { undo: null, undo_note: `Find them with \`ideaspaces share list ${repoArg(config, nodeId)}\` and remove them there.` };
}

/** `earlier` is the direct access held before the change: none, some, or undefined when it couldn't be read. */
function restore(config: ApiConfig, nodeId: string, kind: "person" | "team", name: string, earlier: readonly string[] | undefined): ShareUndo {
  const who = kind === "person" ? `@${name}` : name;
  if (earlier === undefined) {
    return { undo: null, undo_note: `What ${who} had here before couldn't be read, so no command is named. See \`ideaspaces share list ${repoArg(config, nodeId)}\`.` };
  }
  if (!earlier.length) return removeCommand(config, nodeId, kind === "person" ? who : `team:${name}`);
  const grade = restorableGrade(earlier);
  if (grade && PLAIN.test(name)) return { undo: [`ideaspaces share ${kind} ${who} --grade ${gradeWord(grade)} ${repoArg(config, nodeId)}`] };
  const had = earlier.map((capability) => CAPABILITY_WORDS[capability] ?? capability).join(", ");
  return { undo: null, undo_note: `${who} had ${had} here before, and no command gives back exactly that.` };
}

export async function standingsOrUndefined(config: ApiConfig, nodeId: string): Promise<PersonShareStanding[] | undefined> {
  try {
    return (await listPersonShares(config, nodeId)).standings;
  } catch {
    return undefined;
  }
}

/** After sharing with a person: `before` is the target's direct standings as read before the change. */
export function personUndo(
  config: ApiConfig,
  nodeId: string,
  person: { userId?: number; handle: string },
  before: PersonShareStanding[] | undefined,
): ShareUndo {
  const earlier = before?.find((row) => (person.userId ? row.user_id === person.userId : row.username?.toLowerCase() === person.handle.toLowerCase()));
  return restore(config, nodeId, "person", person.handle, before && (earlier?.direct_capabilities ?? []));
}

/** After a team's grade was set: `before` is its standing read before, null for none, undefined when unread. */
export function teamUndo(config: ApiConfig, nodeId: string, hostname: string, before: { direct_capabilities: readonly string[] } | null | undefined): ShareUndo {
  return restore(config, nodeId, "team", hostname, before === undefined ? undefined : before?.direct_capabilities ?? []);
}

/** After an approval: `before` and `after` are the target's direct standings around it. */
export function approvalUndo(
  config: ApiConfig,
  nodeId: string,
  userId: number,
  before: PersonShareStanding[] | undefined,
  after: PersonShareStanding[] | undefined,
): ShareUndo {
  const handle = (after?.find((row) => row.user_id === userId) ?? before?.find((row) => row.user_id === userId))?.username;
  if (!before || !handle) {
    return { undo: null, undo_note: `The approval stands, but who it was for or what they had before couldn't be read. See \`ideaspaces share list ${repoArg(config, nodeId)}\`.` };
  }
  return personUndo(config, nodeId, { userId, handle }, before);
}

export function undoText({ undo, undo_note }: ShareUndo): string {
  if (undo === null) return `\nNo undo: ${undo_note}`;
  return undo.length ? `\nUndo: ${undo.join("\n  then: ")}` : "";
}
