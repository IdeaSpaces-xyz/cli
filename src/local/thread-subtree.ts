/**
 * What is under one Thread, as far down as asked: the Thread tree of its Space, cut at that Thread.
 * One node per subthread with its name, goal, state and folder, so a reader opens only what they need.
 *
 * A finished subthread is counted rather than listed, unless something under it is still open.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { plain } from "./thread-here.js";
import { assembleThreadTree, type ThreadTree, type ThreadTreeMember } from "./thread-tree.js";
import { spaceOf } from "./who-can-be-asked.js";

const NAME_CHARS = 80;
const GOAL_CHARS = 200;
/** How far above its own folder a Thread's Space may sit: Home keeps its repositories two levels down. */
const OUTER_LEVELS = 2;

export interface Subthread {
  path: string;
  name: string;
  /** The Agreement's summary, else the Thread's own. */
  goal: string;
  closed: boolean | "unknown";
  level: number;
  /** Posts, and the newest one's date. */
  count: number;
  newest: string | null;
  /** Direct subthreads, listed or not. */
  subthreads: number;
}

export interface Subtree {
  levels: number | "all";
  subthreads: Subthread[];
  closed_not_listed: number;
  warnings: string[];
}

/** The outermost Space around a Thread: a subthread may be kept anywhere in it. */
function outerSpace(dir: string): string {
  const own = spaceOf(dir);
  let outer = own;
  let at = own;
  for (let up = 0; up < OUTER_LEVELS; up++) {
    at = dirname(at);
    if (existsSync(join(at, "_threads")) && existsSync(join(at, "_agent", "agreement.md"))) outer = at;
  }
  return outer;
}

function goalOf(path: string, fallback: string | undefined): string {
  let summary: unknown;
  try { summary = parseFrontmatter(readFileSync(join(path, "_agent", "agreement.md"), "utf8"))?.summary; }
  catch { /* a Thread without an Agreement states its goal in its summary */ }
  return plain(typeof summary === "string" && summary.trim() ? summary : fallback, GOAL_CHARS);
}

export function threadSubtree(dir: string, options: { levels: number | "all"; withClosed: boolean }): Subtree {
  const target = realpathSync(dir);
  const tree: ThreadTree = assembleThreadTree(outerSpace(target), { levels: "all", depth: "summary", problems: false, historyFacts: false });
  const folder = (member: ThreadTreeMember) => join(tree.roots[member.root].path, member.position);
  const key = (root: number, slug: string) => `${root}:${slug}`;
  const children = new Map<string, ThreadTreeMember[]>();
  for (const member of tree.members) {
    if (!member.parent) continue;
    const under = key(member.parent.root, member.parent.slug);
    children.set(under, [...(children.get(under) ?? []), member]);
  }
  const self = tree.members.find((member) => realpathSync(folder(member)) === target);
  const result: Subtree = { levels: options.levels, subthreads: [], closed_not_listed: 0, warnings: tree.warnings };
  if (!self) return result;

  const below = (member: ThreadTreeMember) => children.get(key(member.root, member.slug)) ?? [];
  const openWithin = (member: ThreadTreeMember, trail: Set<ThreadTreeMember>): boolean => {
    if (member.closed !== true) return true;
    trail.add(member);
    return below(member).some((child) => !trail.has(child) && openWithin(child, trail));
  };
  const seen = new Set<ThreadTreeMember>([self]);
  const walk = (parent: ThreadTreeMember, level: number) => {
    if (options.levels !== "all" && level > options.levels) return;
    for (const child of below(parent)) {
      if (seen.has(child)) continue;
      seen.add(child);
      if (!options.withClosed && !openWithin(child, new Set())) { result.closed_not_listed++; continue; }
      const path = folder(child);
      result.subthreads.push({
        path, name: plain(child.name, NAME_CHARS), goal: goalOf(path, child.summary), closed: child.closed, level,
        count: child.posts, newest: child.newest_post_at, subthreads: below(child).length,
      });
      walk(child, level + 1);
    }
  };
  walk(self, 1);
  return result;
}
