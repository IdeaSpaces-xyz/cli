/**
 * The files of a folder as they would be sent: what Git tracks or would add, or, with no repo, what is on disk.
 *
 * Reads only, and never through a link: a link is listed as one, a file under a linked folder isn't listed, and
 * `readFileWithin` refuses to open one.
 */
import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { changedOnDisk, gitBinary, LOCAL_READ, namedStepsOff, ownFilters, READ_ONLY, sanitizedGitEnvironment, SUBMODULE_AT } from "../git.js";

export interface FolderFile {
  /** From the top, with forward slashes. */
  path: string;
  bytes: number;
  kind: "file" | "link";
}

export interface FolderFiles {
  /** The repo's top, or the folder itself when there is no repo. */
  top: string;
  repo: boolean;
  files: FolderFile[];
}

const MOST_FILES = 50_000;
export class TooManyFiles extends Error {}

/** One read by Git; null when it fails, or takes longer than `most` milliseconds. */
export type GitRead = (args: string[], most?: number) => string | null;

/** Git in one folder, the same way as the CLI's other reads; a path is never read as a pattern. */
function reader(cwd: string, env: NodeJS.ProcessEnv): GitRead {
  const whole = namedStepsOff(env, cwd);
  return (args, most) => {
    const run = spawnSync(gitBinary(), ["--literal-pathspecs", ...READ_ONLY, ...args], { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: whole, timeout: most });
    return run.status === 0 ? run.stdout : null;
  };
}
export const gitReader = (cwd: string): GitRead => reader(cwd, sanitizedGitEnvironment(LOCAL_READ));

export interface Unsaved {
  /** The files with changes that aren't in history, from the repo's top. */
  changed: Set<string>;
  /** The files that only look changed because a filter of this repo's own wasn't run: whether they are isn't known. */
  undetermined: Set<string>;
}

/** What isn't saved in this repo. "settings" when its Git settings can't all be read, and null when Git can't say. */
export function unsavedFiles(top: string): Unsaved | "settings" | null {
  let filters;
  try { filters = ownFilters(sanitizedGitEnvironment(LOCAL_READ), top); } catch { return "settings"; }
  const status = reader(top, filters.env)(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", SUBMODULE_AT]);
  if (status === null) return null;
  const undetermined = new Set(filters.undetermined(changedOnDisk(status)));
  const changed = new Set<string>();
  for (const entry of status.split("\0")) {
    const path = entry.slice(3);
    if (!path) continue;
    // What is staged is a change whatever a filter does.
    if (entry[0] !== " ") undetermined.delete(path);
    if (!undetermined.has(path)) changed.add(path);
  }
  return { changed, undetermined };
}

function insideRepo(folder: string): boolean {
  return existsSync(join(folder, ".git")) || (dirname(folder) !== folder && insideRepo(dirname(folder)));
}

export function listFolderFiles(folder: string): FolderFiles {
  const start = realpathSync.native(resolve(folder));
  const found = gitReader(start)(["rev-parse", "--show-toplevel"])?.replace(/\r?\n$/, "");
  // Taken for a plain folder, a repo that Git can't read would be judged by files that are never sent.
  if (!found && insideRepo(start)) throw new Error("Git can't read this repo, so which files would be sent isn't known. Run git status there to see why.");
  const top = found ? realpathSync.native(found) : start;
  const listed = found ? gitReader(top)(["ls-files", "-z", "--cached", "--others", "--exclude-standard"]) : undefined;
  if (listed === null) throw new Error("Git couldn't list this repo's files.");
  const paths = listed?.split("\0");
  const files: FolderFile[] = [];
  const add = (path: string): void => {
    let stat;
    try { stat = lstatSync(join(top, path)); } catch { return; } // Removed from disk, and not yet from Git.
    if (stat.isSymbolicLink()) files.push({ path, bytes: 0, kind: "link" });
    else if (stat.isFile()) files.push({ path, bytes: stat.size, kind: "file" });
    if (files.length > MOST_FILES) throw new TooManyFiles();
  };
  if (paths) {
    const linked = new Map<string, boolean>();
    /** Is any folder on the way to this path a link? */
    const underLink = (path: string): boolean => {
      const at = path.lastIndexOf("/");
      if (at < 0) return false;
      const dir = path.slice(0, at);
      let known = linked.get(dir);
      if (known === undefined) {
        try { known = underLink(dir) || lstatSync(join(top, dir)).isSymbolicLink(); } catch { known = true; }
        linked.set(dir, known);
      }
      return known;
    };
    // A path that ends in a slash is a repo of its own inside this one.
    for (const path of new Set(paths)) if (path && !path.endsWith("/") && !underLink(path)) add(path);
  } else {
    const walk = (dir: string): void => {
      for (const entry of readdirSync(join(top, dir), { withFileTypes: true })) {
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.name === ".git") continue;
        if (entry.isDirectory()) walk(path);
        else add(path);
      }
    };
    walk("");
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { top, repo: found !== undefined, files };
}

// Windows has neither flag; there the kind in the listing is the guard.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** One regular file's text, never through a link and never past `most` bytes. Null when it can't be read so. */
export function readFileWithin(path: string, most: number): string | null {
  let file: number;
  try { file = openSync(path, OPEN_FLAGS); } catch { return null; }
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > most) return null;
    const buffer = Buffer.alloc(most + 1);
    let length = 0;
    for (;;) {
      const read = readSync(file, buffer, length, buffer.length - length, length);
      if (read === 0) return buffer.toString("utf8", 0, length);
      length += read;
      if (length > most) return null;
    }
  } catch {
    return null;
  } finally {
    closeSync(file);
  }
}
