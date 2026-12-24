/**
 * Reading a connector repo's folder from disk, within the kind's bounds.
 *
 * The shape check itself is the protocol's (`checkConnector`); this is the part
 * with a disk in it. Every file outside `.git/` is read, in code-unit order of
 * path, and never through a symbolic link. At a link, or past a bound, it stops with
 * `TooMuch`: what a link leads to isn't in the folder's hash, so leaving it out in silence
 * would call a folder ready that isn't what was read. The check reports that it could not read the folder as a connector.
 */

import { constants, promises as fs, type Dirent } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import {
  AGREEMENT,
  README,
  MAX_FILES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  type ConnectorFiles,
  type FileText,
} from "@ideaspaces/protocol/connector";

export { AGREEMENT, README };

/** Which bound a folder went past, or what in it is never read. */
export type Bound = "too_many_files" | "file_too_large" | "too_large" | "symbolic_link" | "not_a_file";

export class TooMuch extends Error {
  constructor(readonly bound: Bound, readonly path?: string) {
    super(bound);
  }
}

export interface ReadFolder extends ConnectorFiles {
  agreement_text: string | null;
  readme_text: string | null;
  files: FileText[];
  /** `sha256:` over every file read, each as `<path>\0<sha256 of its bytes>\n`, in code-unit order of path. */
  hash: string;
  /** Every file's bytes, by path. */
  bytes: Map<string, Buffer>;
}

export interface Bounds {
  files: number;
  file_bytes: number;
  total_bytes: number;
}

export const BOUNDS: Bounds = {
  files: MAX_FILES,
  file_bytes: MAX_FILE_BYTES,
  total_bytes: MAX_TOTAL_BYTES,
};

// Windows has no O_NOFOLLOW or O_NONBLOCK; there the entry type from readdir is the guard.
const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** One regular file, opened without following a link, checked regular once open, never read past `cap`. */
async function readRegular(path: string, rel: string, cap: number): Promise<Buffer> {
  const handle = await fs.open(path, OPEN_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw Object.assign(new Error(`${rel} is not a regular file`), { code: "ENOTREG" });
    if (stat.size > cap) throw new TooMuch("file_too_large", rel);
    const buffer = Buffer.alloc(cap + 1);
    let length = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
      if (length > cap) throw new TooMuch("file_too_large", rel);
    }
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

async function walk(root: string, dir: string, out: Map<string, Buffer>, used: { files: number; bytes: number }, bounds: Bounds): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(join(root, dir), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && dir) return;
    throw error;
  }
  entries.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  for (const entry of entries) {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (!dir && entry.name === ".git") continue;
    if (entry.isDirectory()) await walk(root, rel, out, used, bounds);
    else if (entry.isFile()) {
      used.files += 1;
      if (used.files > bounds.files) throw new TooMuch("too_many_files", rel);
      const data = await readRegular(join(root, rel), rel, bounds.file_bytes);
      used.bytes += data.length;
      if (used.bytes > bounds.total_bytes) throw new TooMuch("too_large", rel);
      out.set(rel, data);
    } else throw new TooMuch(entry.isSymbolicLink() ? "symbolic_link" : "not_a_file", rel);
  }
}

export const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** The one hash of a set of files: every file's path and bytes. */
export function bundleHash(bytes: ReadonlyMap<string, Buffer>): string {
  const lines = [...bytes.keys()].sort().map((p) => `${p}\0${sha256(bytes.get(p)!)}\n`);
  return `sha256:${sha256(lines.join(""))}`;
}

/** Every file of a folder outside `.git/`, within the bounds, with its hash. Reads only. */
export async function readConnectorFolder(root: string, bounds: Bounds = BOUNDS): Promise<ReadFolder> {
  const bytes = new Map<string, Buffer>();
  await walk(resolve(root), "", bytes, { files: 0, bytes: 0 }, bounds);
  const text = (p: string): string | null => (bytes.has(p) ? bytes.get(p)!.toString("utf8") : null);
  return {
    agreement_text: text(AGREEMENT),
    readme_text: text(README),
    files: [...bytes.keys()]
      .filter((p) => p !== AGREEMENT && p !== README)
      .map((path) => ({ path, text: bytes.get(path)!.toString("utf8") })),
    hash: bundleHash(bytes),
    bytes,
  };
}
