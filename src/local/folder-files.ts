/**
 * The files of a folder as they would be sent: what Git tracks or would add, or, with no repo, what is on disk.
 *
 * Reads only, and never through a link: a link is listed as one, a file under a linked folder isn't listed, and
 * `readFileWithin` refuses to open one.
 */
import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { gitBinary, sanitizedGitEnvironment } from "../git.js";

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

/** Git, read only: no lock taken, no hook or watcher started, a path never read as a pattern. Null when it fails. */
export function readGit(cwd: string, args: string[]): string | null {
  const run = spawnSync(gitBinary(), ["--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, env: sanitizedGitEnvironment({ GIT_OPTIONAL_LOCKS: "0" }),
  });
  return run.status === 0 ? run.stdout : null;
}

export function listFolderFiles(folder: string): FolderFiles {
  const start = realpathSync.native(resolve(folder));
  const found = readGit(start, ["rev-parse", "--show-toplevel"])?.replace(/\r?\n$/, "");
  const top = found ? realpathSync.native(found) : start;
  const listed = found ? readGit(top, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]) : undefined;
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
