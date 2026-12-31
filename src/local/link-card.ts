/**
 * What an IdeaSpaces link is, from the copy on this computer: name, summary, kind, last change and
 * where the copy is. Every fact is either given or listed in `cantSay` with why, so an answer is
 * never empty and a missing fact is never read as "none". Nothing here reaches the network.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { parseFrontmatter, undeterminedNote } from "@ideaspaces/protocol";
import { gitBinary, LOCAL_READ, ownFilters, sanitizedGitEnvironment, SUBMODULE_AT } from "../git.js";
import { isContained } from "./contained-path.js";
import { folderKeeping, folderState } from "./folder-state.js";
import { inspectSpaceMapRoots } from "./space-map.js";
import { plain } from "./thread-here.js";

const ID = "n_[0-9a-f]{24}";
const ADDRESS = new RegExp(`^@(${ID})//(.*)$`);
const REPO = new RegExp(`^repo:(${ID})$`);
const WEB = new RegExp(`^https://(?:www\\.)?ideaspaces\\.xyz/(?:repos|spaces)/(${ID})/?$`);
const NAME_CHARS = 120;
const SUMMARY_CHARS = 400;

export const FACTS = ["name", "summary", "kind", "owner", "level", "last_change", "local"] as const;
export type Fact = (typeof FACTS)[number];

export interface ItemCard {
  schema: "ideaspaces.map.item.v1";
  address: string;
  name: string | null;
  summary: string | null;
  kind: "repo" | "folder" | "note" | "map" | "thread" | "file" | null;
  repo_type?: string;
  owner: string | null;
  level: string | null;
  last_change: string | null;
  changed_since?: boolean;
  /** What only looks changed, when there is any: the repository's own settings name a filter for it. */
  undetermined?: string[];
  local: string | null;
  cantSay: Partial<Record<Fact, string>>;
}

/** The repo and position a link names, when it names one: `@n_…//path`, `repo:n_…` or its web link. */
export function parseItemLink(target: string): { id: string; position: string } | undefined {
  const address = ADDRESS.exec(target);
  if (address) return { id: address[1], position: address[2].replace(/\/+$/, "") };
  const repo = REPO.exec(target) ?? WEB.exec(target);
  return repo ? { id: repo[1], position: "" } : undefined;
}

const NOT_HERE = "no copy of it on this computer, and reading it from IdeaSpaces isn't built yet";
const IDEASPACES_KNOWS = "this computer doesn't know it; IdeaSpaces does, and asking it from here isn't built yet";

function nothing(address: string, why: string): ItemCard {
  return {
    schema: "ideaspaces.map.item.v1", address, name: null, summary: null, kind: null, owner: null, level: null, last_change: null, local: null,
    cantSay: Object.fromEntries(FACTS.map((fact) => [fact, why])),
  };
}

/** The outermost Space around where the caller stands: a repo is looked for anywhere in it. */
function lookFrom(cwd: string): string {
  let outer = cwd;
  for (let at = cwd; ; at = dirname(at)) {
    if (existsSync(join(at, "_agent", "agreement.md"))) outer = at;
    if (dirname(at) === at) return outer;
  }
}

function frontmatter(path: string): Record<string, unknown> {
  try { return parseFrontmatter(readFileSync(path, "utf8")) ?? {}; }
  catch { return {}; }
}

const text = (value: unknown, cap: number) => (typeof value === "string" && value.trim() ? plain(value, cap) : null);

function history(checkout: string, item: string): { last: string | null; changed: boolean; undetermined?: string[]; why?: string } {
  const filters = ownFilters(sanitizedGitEnvironment({ GIT_OPTIONAL_LOCKS: "0", ...LOCAL_READ }), checkout);
  const run = (args: string[]) => spawnSync(gitBinary(), args, { cwd: checkout, encoding: "utf8", env: filters.env, timeout: 8_000 });
  const inside = run(["rev-parse", "--is-inside-work-tree"]);
  if (inside.status !== 0) return { last: null, changed: false, why: "this copy keeps no history" };
  const path = relative(checkout, item) || ".";
  const log = run(["log", "-1", "--format=%cI", "--", path]);
  const status = run(["status", "--porcelain", "-z", "--no-renames", SUBMODULE_AT, "--", path]);
  const entries = status.status === 0 ? status.stdout.split("\0").filter(Boolean) : [];
  const undetermined = filters.undetermined(entries.filter((entry) => entry.startsWith(" M")).map((entry) => entry.slice(3)));
  const last = log.status === 0 ? log.stdout.trim() : "";
  return { last: last || null, changed: entries.length > undetermined.length, ...(undetermined.length ? { undetermined } : {}), ...(last ? {} : { why: "it is not in history yet" }) };
}

/** The card of `@n_…//position` from the copy here, found by the repo's identity. */
export function localCard(address: string, link: { id: string; position: string }, cwd = process.cwd()): ItemCard {
  const checkout = inspectSpaceMapRoots([{ root_node_id: link.id }], lookFrom(realpathSync(cwd)))[0]?.checkoutPath;
  if (!checkout) return nothing(address, NOT_HERE);
  const item = resolve(checkout, link.position || ".");
  const missing = () => nothing(address, `the copy at ${checkout} has nothing at ${link.position}`);
  if (!existsSync(item) || !isContained(realpathSync(checkout), realpathSync(item)) || link.position.split(/[\\/]/).includes("..")) return missing();

  const directory = statSync(item).isDirectory();
  const agreement = frontmatter(join(item, "_agent", "agreement.md"));
  const readme = directory ? frontmatter(join(item, "README.md")) : {};
  const root = !link.position;
  const thread = directory && folderKeeping(item) === "placement";
  const card: ItemCard = {
    ...nothing(address, ""), cantSay: { owner: IDEASPACES_KNOWS, level: IDEASPACES_KNOWS },
    kind: root ? "repo" : thread ? "thread" : directory ? "folder" : item.endsWith(".map.md") ? "map" : item.endsWith(".md") ? "note" : "file",
    local: item,
  };
  const declared = typeof agreement.agreement === "string" ? /^([a-z][a-z0-9_-]*):/.exec(agreement.agreement)?.[1] : undefined;
  if (root && declared) card.repo_type = declared;

  if (directory) {
    const state = thread ? folderState(item) : null;
    const titled = text(agreement.name, NAME_CHARS)?.replace(/^Agreement\s*[—–-]\s*/i, "") ?? null;
    card.name = (thread ? text(state?.name, NAME_CHARS) : text(readme.name, NAME_CHARS) ?? titled) ?? plain(basename(item), NAME_CHARS);
    const goal = text(agreement.summary, SUMMARY_CHARS);
    card.summary = root || thread ? goal ?? text(state?.summary ?? readme.summary, SUMMARY_CHARS) : text(readme.summary, SUMMARY_CHARS) ?? goal;
  } else {
    const fields = item.endsWith(".md") ? frontmatter(item) : {};
    card.name = text(fields.name, NAME_CHARS) ?? plain(basename(item), NAME_CHARS);
    card.summary = text(fields.summary, SUMMARY_CHARS);
  }
  if (card.summary === null) card.cantSay.summary = "it declares none";

  const past = history(checkout, item);
  card.last_change = past.last;
  card.changed_since = past.changed;
  if (past.undetermined) card.undetermined = past.undetermined;
  if (past.why) card.cantSay.last_change = past.why;
  return card;
}

/** The card as lines: each fact, or why it can't be said. */
export function renderCard(card: ItemCard): string {
  const fact = (label: string, key: Fact, value: string | null) => `${label}: ${value ?? `can't say — ${card.cantSay[key]}`}`;
  return [
    card.name ?? card.address,
    // A repo is a repo: Space is only the shared place (the human, 2026-12-15). `--json` keeps `repo` too.
    fact("kind", "kind", card.kind === "repo" ? `repo${card.repo_type ? ` (${card.repo_type})` : ""}` : card.kind),
    fact("summary", "summary", card.summary),
    fact("last change", "last_change", card.last_change ? `${card.last_change.slice(0, 10)}${card.changed_since ? " (changed since, not in history yet)" : card.undetermined ? ` (${undeterminedNote(card)})` : ""}` : null),
    fact("on this computer", "local", card.local),
    fact("owner", "owner", card.owner),
    fact("your level", "level", card.level),
    ...(card.local ? ["", `Read it: ideaspaces look ${card.local}`] : []),
  ].join("\n");
}
