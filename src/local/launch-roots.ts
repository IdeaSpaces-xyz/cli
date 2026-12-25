import { realpathSync, statSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import type { MapRoot } from "@ideaspaces/protocol";
import { checkoutRootNodeId, checkoutsBelow } from "./space-map.js";

/**
 * Where a launched session's Map roots are, as the host names them by folder. A repository can write any identity into its own
 * files, so with these a root is found by its place, never by the first folder that claims its id.
 */
export interface LaunchRoots {
  /** The Space the session belongs to: the only root whose instruction files are read as content. */
  space: string;
  /** The person's Home folder: a root of its own, and where every other root is looked for. */
  home?: string;
  /** The other repositories the host knows are the person's own. One not named here may be someone else's: it gives a pointer. */
  own?: string[];
}

/** What a session gets of a root: its content from this folder, a pointer to it, or nothing (the Map asks for what it can't have). */
export type RootPlace =
  | { status: "read"; path: string; space: boolean }
  | { status: "pointer"; reason: string; path?: string }
  | { status: "refused"; reason: string };

/** A path as it is on disk: its nearest existing folder's real path, with the rest as written (the engine's `onDisk`). */
export function onDisk(path: string): string {
  let at = path;
  const rest: string[] = [];
  for (;;) {
    try { return join(realpathSync.native(at), ...rest); } catch { /* not there yet: try its folder */ }
    if (dirname(at) === at) return path;
    rest.unshift(basename(at));
    at = dirname(at);
  }
}

const fold = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
const isFolder = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };

/** Whether a real path is a folder or something in it. Both sides are real paths. */
export function isInside(target: string, dir: string): boolean {
  const [t, d] = [fold(target), fold(dir)];
  return t === d || t.startsWith(d.endsWith(sep) ? d : d + sep);
}

/** Why a member's real path is outside both folders the session's roots are in, or undefined where it isn't. */
export function outsideRoots(realPath: string, roots: LaunchRoots): string | undefined {
  const folders = [roots.space, ...(roots.home ? [roots.home] : [])].map(onDisk);
  return folders.some((dir) => isInside(realPath, dir)) ? undefined
    : `it is outside this Space${roots.home ? " and Home" : ""} once its links are followed`;
}

/** Each root's place, in the Map's order. The Space and Home are their folders; any other is the one repository in them with its id. */
export function placeRoots(roots: readonly MapRoot[], places: LaunchRoots): RootPlace[] {
  const space = onDisk(places.space);
  const home = places.home === undefined ? undefined : onDisk(places.home);
  const own = new Set((places.own ?? []).map((path) => fold(onDisk(path))));
  let found: { byId: Map<string, string[]>; capped: boolean } | undefined;
  const others = () => {
    if (found) return found;
    const byId = new Map<string, string[]>();
    const seen = new Set([fold(space), ...(home ? [fold(home)] : [])]);
    let capped = false;
    for (const dir of new Set([space, ...(home ? [home] : [])])) {
      if (!isFolder(dir)) continue;
      const below = checkoutsBelow(dir);
      capped ||= below.capped;
      for (const path of below.paths.map(onDisk)) {
        if (seen.has(fold(path))) continue;
        seen.add(fold(path));
        const id = checkoutRootNodeId(path);
        if (id) byId.set(id, [...(byId.get(id) ?? []), path]);
      }
    }
    return (found = { byId, capped });
  };
  const spaceId = checkoutRootNodeId(space);
  const homeId = home === undefined ? null : checkoutRootNodeId(home);
  return roots.map((root): RootPlace => {
    const id = root.root_node_id;
    if (!id) return { status: "refused", reason: "its root names no id" };
    if (!root.sha) return { status: "refused", reason: "its root names no commit to read it at" };
    const isSpace = id === spaceId, isHome = home !== undefined && id === homeId;
    if (isSpace && isHome && fold(space) !== fold(home!)) return { status: "refused", reason: "this Space and Home claim the same id, so which one is meant can't be told" };
    if (isSpace) return { status: "read", path: space, space: true };
    if (isHome) return { status: "read", path: home!, space: false };
    const { byId, capped } = others();
    const paths = byId.get(id) ?? [];
    if (paths.length > 1) return { status: "refused", reason: `${paths.length} folders claim its root's id (${paths.join(", ")}), so which one is meant can't be told` };
    if (capped) return { status: "refused", reason: "there are too many folders to tell whether only one has its root's id" };
    if (!paths.length) return { status: "pointer", reason: `its repository isn't in this Space's folder${home ? " or Home's" : ""}` };
    return own.has(fold(paths[0])) ? { status: "read", path: paths[0], space: false }
      : { status: "pointer", reason: "its repository isn't known to be the person's own", path: paths[0] };
  });
}
