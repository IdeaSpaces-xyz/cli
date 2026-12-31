/**
 * `board check`: can this board be read, and sent?
 *
 * A board is a folder of pages for people (`index.html` is the first) and their text for agents (`README.md` is
 * the first page's). It is the top of a repo, or each folder in `boards/` or `artifacts/`. This reads files and this computer's Git
 * history. It runs nothing, asks IdeaSpaces nothing and changes nothing. It refuses only what can't be read or sent;
 * everything else it says and leaves to the person. Names and addresses in a page are its author's words.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { inspectFrontmatterSyntax, parseFrontmatter, parseMap } from "@ideaspaces/protocol";
import { gitReader, listFolderFiles, readFileWithin, TooManyFiles, unsavedFiles, type FolderFiles } from "../local/folder-files.js";
import { betweenQuotes, cssLoads, pageNames, pointsTo, type PageNames } from "../local/page-links.js";
import { hostedRepoTarget } from "../local/plain.js";
import { createOutput } from "../output.js";
import { SIZE_CAP_BYTES } from "../sync-push.js";
import { worktreeIdentity } from "../sync-status.js";
import type { CommandDef } from "../types.js";
import { quoted, remoteLine } from "./hosted-threads.js";

const USAGE = "ideaspaces board check [<folder>] [--json]";

/** What the site that shows boards serves and reads. The service's rules, kept in one place. */
const SITE = {
  types: new Set(["html", "css", "js", "mjs", "json", "map", "txt", "md", "csv", "svg", "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "woff", "woff2", "ttf", "otf"]),
  never: new Set(["_agent", "_threads", "_local"]),
  longestHeader: 4_000,
};
/** At the top of a repo these belong to the repo, so nobody expects them on the site. */
const REPOS_OWN = /^(?:_agent\/|\.git(?:attributes|ignore)$)/;
/** Lines of one kind printed for one board; the rest are counted, and all of them are in `--json`. */
const MOST_LINES = 12;
/** Boards printed; the rest are counted the same way. */
const MOST_BOARDS = 50;
/** Files whose last save is looked up in one run: Git is asked once for each. */
const MOST_ASKED = 1_000;
/** The time for all that is looked up in history, in milliseconds: a long one makes each of these slow. */
const MOST_TIME = 10_000;
/** A page whose text isn't known is compared with every text of the board, up to this many. */
const MOST_TEXTS = 100;

export interface Finding {
  code: string;
  message: string;
  page?: string;
  target?: string;
  text?: string;
  path?: string;
}

export interface BoardReport {
  /** From the repo's top; "." is the top itself. */
  folder: string;
  name: string | null;
  ok: boolean;
  refused: Finding[];
  to_know: Finding[];
  read: { pages: number; texts: number; files: number };
}

export interface CheckReport {
  schema: "ideaspaces.board-check.v1";
  ok: boolean;
  repo: string;
  /** What stops everything in this repo from being sent. */
  refused: Finding[];
  boards: BoardReport[];
  not_checked: string[];
}

export const NOT_CHECKED = [
  "whether what it says is true",
  "passwords, keys and other secrets in the files",
  "what a script on a page loads or links to while it runs",
  "who can already open this repo",
];

const said = (name: string): string => quoted(remoteLine(name, 200));
const several = (n: number, one: string, more = `${one}s`): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : more}`;
const folderOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
const isPage = (path: string): boolean => /\.html?$/i.test(path);
const isText = (path: string): boolean => /\.md$/i.test(path);
const filled = (value: unknown): boolean => (typeof value === "string" ? value.trim() !== "" : value instanceof Date || typeof value === "number");
const oneOf = (names: string[]): string => names.slice(0, 3).map(said).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");

function headerLength(source: string): number {
  const open = /^\uFEFF?---\r?\n/.exec(source);
  if (!open) return 0;
  const close = /\r?\n---[ \t]*(?:\r?\n|$)/g;
  close.lastIndex = Math.max(0, open[0].length - 2);
  const end = close.exec(source);
  return end ? Math.max(0, end.index - open[0].length) : 0;
}

/** Which text each page shows: the one its README line links beside it, else the one with its name. */
function textsOf(readme: string, pages: string[], texts: Set<string>): Map<string, string> {
  const shown = new Map<string, string>();
  for (const line of readme.split("\n")) {
    const at = [...line.slice(0, 4_000).matchAll(/\]\(<?([^()\s<>]{1,500})/g)].map((m) => pointsTo(m[1]!, "README.md")).flatMap((p) => (p.to === "file" ? [p.path] : []));
    const named = new Set(at.filter(isPage));
    const text = at.find((path) => isText(path) && texts.has(path));
    const [page] = named;
    if (named.size === 1 && text && !shown.has(page!)) shown.set(page!, text);
  }
  for (const page of pages) {
    if (shown.has(page)) continue;
    const own = /(?:^|\/)index\.html?$/i.test(page) ? `${folderOf(page)}README.md` : page.replace(/\.html?$/i, ".md");
    if (texts.has(own)) shown.set(page, own);
  }
  return shown;
}

type Order = "in_line" | "text_after" | "unsaved_after" | keyof typeof CANT_TELL;
const CANT_TELL = {
  both_unsaved: "both have changes that aren't saved yet",
  no_history: "this copy's history doesn't say",
  own_filter: "this repo has a Git filter of its own for one of them, and a check doesn't run it",
  settings: "this repo's Git settings couldn't all be read, so nothing was compared",
  too_many: "comparing them all would take too long",
} as const;

/**
 * Whether a text was saved after its page, from this copy's history. Never from the files' dates: a fresh copy gives
 * them all the same one. One for the whole repo, so Git is asked once for what is unsaved, once for the commits, and
 * once for each file.
 */
function historyOf(top: string, time: number) {
  const git = gitReader(top);
  const unsaved = unsavedFiles(top);
  const whole = git(["rev-parse", "--is-shallow-repository"])?.trim() === "false";
  let left = time;
  /** One look in history, in the time that is left; undefined when that is up. */
  const look = (args: string[]): string | null | undefined => {
    if (left < 1) return undefined;
    const started = performance.now();
    const found = git(args, Math.ceil(left));
    left -= performance.now() - started;
    return found === null && left < 1 ? undefined : found;
  };
  /** The commit that saved a file last; "" when history has none, null when it wasn't looked up to the end. */
  const saved = new Map<string, string | null>();
  const lastSaved = (path: string): string | null => {
    if (saved.has(path)) return saved.get(path)!;
    const found = saved.size < MOST_ASKED ? look(["log", "-1", "--format=%H", "--", path]) : undefined;
    const commit = found === undefined ? null : found?.trim() ?? "";
    saved.set(path, commit);
    return commit;
  };
  /** Each commit with its parents, parents first; null when the time was up. */
  let commits: { lines: string[]; at: Map<string, number> } | null | undefined;
  const allCommits = () => {
    if (commits !== undefined) return commits;
    const found = look(["rev-list", "--topo-order", "--reverse", "--parents", "HEAD"]);
    if (found === undefined) return (commits = null);
    const lines = (found ?? "").split("\n").filter(Boolean);
    return (commits = { lines, at: new Map(lines.map((line, i) => [line.split(" ", 1)[0]!, i])) });
  };
  /** Of these commits, which are in the history of which. */
  const within = (asked: Set<string>): ((older: string, newer: string) => boolean) => {
    const { lines, at } = allCommits()!;
    const bits = new Map([...asked].filter((commit) => at.has(commit)).map((commit, i) => [commit, 1n << BigInt(i)]));
    const holds = new Map<string, bigint>();
    // Whatever joins two of them lies between the first and the last.
    let [first, last] = [Infinity, -1];
    for (const commit of bits.keys()) { first = Math.min(first, at.get(commit)!); last = Math.max(last, at.get(commit)!); }
    for (let i = first; i <= last; i++) {
      const [commit, ...parents] = lines[i]!.split(" ");
      const all = parents.reduce((sum, parent) => sum | (holds.get(parent) ?? 0n), bits.get(commit!) ?? 0n);
      if (all) holds.set(commit!, all);
    }
    return (older, newer) => ((holds.get(newer) ?? 0n) & (bits.get(older) ?? 0n)) !== 0n;
  };

  /** Pages and texts by their paths from the top. */
  return (pairs: ReadonlyArray<{ page: string; text: string }>): Order[] => {
    const first = pairs.map(({ page, text }): Order | { page: string; text: string } => {
      if (unsaved === "settings") return "settings";
      if (unsaved === null) return "no_history";
      if (unsaved.undetermined.has(page) || unsaved.undetermined.has(text)) return "own_filter";
      if (unsaved.changed.has(page)) return unsaved.changed.has(text) ? "both_unsaved" : "in_line";
      if (unsaved.changed.has(text)) return "unsaved_after";
      if (!whole) return "no_history";
      if (!allCommits()) return "too_many";
      const [p, t] = [lastSaved(page), lastSaved(text)];
      if (p === null || t === null) return "too_many";
      return !p || !t ? "no_history" : p === t ? "in_line" : { page: p, text: t };
    });
    const apart = first.filter((is) => typeof is !== "string");
    const isIn = apart.length ? within(new Set(apart.flatMap(({ page, text }) => [page, text]))) : undefined;
    return first.map((is) => (typeof is === "string" ? is : isIn!(is.text, is.page) ? "in_line" : isIn!(is.page, is.text) ? "text_after" : "no_history"));
  };
}

function checkOne(all: FolderFiles, folder: string, identity: string | null, order: () => ReturnType<typeof historyOf>): BoardReport {
  const prefix = folder === "." ? "" : `${folder}/`;
  const refused: Finding[] = [];
  const toKnow: Finding[] = [];
  const known = new Set<string>();
  const know = (code: string, message: string, more: Partial<Finding> = {}): void => {
    if (known.has(message)) return;
    known.add(message);
    toKnow.push({ code, message, ...more });
  };

  // What the site would show, by its name there; and what it would leave out.
  const here = new Map<string, number>();
  const left = new Map<string, string>();
  for (const file of all.files) {
    if (!file.path.startsWith(prefix)) continue;
    const path = file.path.slice(prefix.length);
    if (file.kind === "link") left.set(path.normalize("NFC"), path);
    else if (path.split("/").some((part) => part.startsWith(".") || SITE.never.has(part))) left.set(path.normalize("NFC"), path);
    else here.set(path.normalize("NFC"), file.bytes);
  }
  const spelled = new Map([...here.keys()].map((path) => [path.toLowerCase(), path]));
  // A name in NFC still opens on a Mac; elsewhere the file is found by the name it has on disk.
  const onDisk = new Map(all.files.filter((file) => file.path.startsWith(prefix)).map((file) => [file.path.slice(prefix.length).normalize("NFC"), file.path]));
  const read = (path: string): string | null => readFileWithin(join(all.top, onDisk.get(path) ?? prefix + path), SIZE_CAP_BYTES);

  for (const [file, use] of [["index.html", "the first page, for people"], ["README.md", "the text, for agents"]] as const) {
    if (here.has(file)) continue;
    const why = left.has(file) ? "is a link to another file, and links are never followed"
      : existsSync(join(all.top, prefix, file)) && !spelled.has(file.toLowerCase()) ? "is here, but Git is told to leave it out, so it wouldn't be sent"
      : spelled.has(file.toLowerCase()) ? `is missing: ${said(spelled.get(file.toLowerCase())!)} has other capitals`
      : `is missing: ${use}`;
    refused.push({ code: "file_missing", message: `${file} ${why}.`, path: file });
  }

  const pages = [...here.keys()].filter(isPage);
  const texts = new Set([...here.keys()].filter(isText));
  const readme = here.has("README.md") ? read("README.md") : null;
  let name: string | null = null;
  if (readme !== null) {
    const syntax = inspectFrontmatterSyntax(readme);
    const header = parseFrontmatter(readme);
    if (syntax.status === "malformed") refused.push({ code: "header_unreadable", message: "README.md starts with a header that can't be read.", path: "README.md" });
    else {
      const missing = ["name", "summary"].filter((field) => typeof header?.[field] !== "string" || !(header[field] as string).trim());
      if (missing.length) refused.push({ code: "header_incomplete", message: `README.md has no ${missing.join(" and no ")} in its header.`, path: "README.md" });
      if (typeof header?.name === "string") name = header.name;
      if (!filled(header?.kept_by)) know("no_keeper", "Nobody is named as its keeper (`kept_by` in README.md).");
      if (!filled(header?.as_of)) know("no_date", "It doesn't say when it was true (`as_of` in README.md).");
      const map = header && "map" in header ? parseMap(header.map) : null;
      if (!map || map.status === "absent") know("no_map", "README.md has no Map, so an agent isn't told where to go next.");
      else if (map.status === "invalid") know("map_unreadable", "The Map in README.md can't be read.");
      else if (!map.map.members.length) know("map_empty", "The Map in README.md is empty.");
      else {
        const outside = map.map.members.filter((member) => {
          if ("address" in member) {
            const target = hostedRepoTarget(String(member.address));
            return !identity || !target || target === "unreadable" || target.id !== identity;
          }
          return map.map.roots[Number((member as { root?: number }).root)]?.root_node_id !== identity;
        }).length;
        if (!identity) know("map_own_id", `The Map names ${several(map.map.members.length, "place")}. This repo has no id of its own, so it isn't known how many are outside it.`);
        else if (outside) know("map_outside", `${outside} of ${several(map.map.members.length, "place")} in the Map ${outside === 1 ? "is" : "are"} outside this repo. Whoever gets only this can't open ${outside === 1 ? "it" : "them"}.`);
      }
      const length = headerLength(readme);
      if (length > SITE.longestHeader) know("header_long", `README.md's header is ${several(length, "character")}. The site doesn't read one over ${SITE.longestHeader.toLocaleString("en-US")}, so it shows no summary.`, { path: "README.md" });
    }
  }

  // What the pages name: what they load, and where their links lead.
  const names = new Map<string, PageNames>();
  for (const page of pages) {
    const html = read(page);
    if (html === null) continue;
    names.set(page, pageNames(html));
  }
  /**
   * Which files have a script that names this text: it could make a part of that name, so that isn't called missing.
   * Only the texts that a link asks for, in the link's own string: one cut from a script would keep all of it in memory.
   */
  const quotedIn = new Map<string, Set<string> | null>();
  for (const [page, found] of names) for (const address of found.links) { const at = pointsTo(address, page); if (at.to === "file" && at.part) quotedIn.set(at.part, null); }
  const indexed = new Set<string>();
  const index = (from: string, scripts: string[]): void => {
    if (indexed.has(from)) return;
    indexed.add(from);
    for (const script of scripts) for (const text of betweenQuotes(script)) {
      const files = quotedIn.get(text);
      if (files === undefined) continue;
      if (files) files.add(from); else quotedIn.set(text, new Set([from]));
    }
  };
  /** The files a page's scripts are in, itself among them. */
  const fromScripts = new Map<string, Set<string>>();
  const scriptsOf = (page: string): Set<string> => {
    let scripts = fromScripts.get(page);
    if (scripts) return scripts;
    const found = names.get(page)!;
    scripts = new Set();
    if (found.scripts.some((script) => script.trim())) { scripts.add(page); index(page, found.scripts); }
    const files = found.loads.flatMap((address) => { const at = pointsTo(address, page); return at.to === "file" && /\.m?js$/i.test(at.path) && here.has(at.path) ? [at.path] : []; });
    for (const file of files) if (!scripts.has(file)) { scripts.add(file); index(file, [read(file) ?? ""]); }
    fromScripts.set(page, scripts);
    return scripts;
  };
  const namesPart = (scripts: Set<string>, part: string): boolean => {
    const files = quotedIn.get(part);
    if (!files) return false;
    const [fewer, more] = files.size < scripts.size ? [files, scripts] : [scripts, files];
    for (const file of fewer) if (more.has(file)) return true;
    return false;
  };
  const gone = (path: string): string =>
    left.has(path) ? "which the site leaves out"
      : spelled.has(path.toLowerCase()) ? `which isn't there: ${said(spelled.get(path.toLowerCase())!)} has other capitals`
      : "which isn't there";
  const loaded = (from: string, address: string): void => {
    const at = pointsTo(address, from);
    const what = said(address);
    const more = { page: from, target: address };
    if (at.to === "web") know("loads_from_elsewhere", `${said(from)} loads ${what} from another address, so it doesn't work by itself.`, more);
    else if (at.to === "computer" || at.to === "top" || at.to === "outside") know("loads_outside", `${said(from)} loads ${what}, which is outside this folder.`, more);
    else if (at.to === "file" && at.path !== from && !here.has(at.path)) know("load_missing", `${said(from)} loads ${what}, ${gone(at.path)}.`, more);
  };
  for (const [page, found] of names) {
    if (found.base) {
      know("own_base", `${said(page)} sets its own base address (<base href>), so its links and files weren't checked.`, { page });
      continue;
    }
    for (const address of found.loads) loaded(page, address);
    for (const address of found.links) {
      const at = pointsTo(address, page);
      const what = said(address);
      const more = { page, target: address };
      if (at.to === "computer") know("link_missing", `${said(page)} links to ${what}, which opens only on this computer.`, more);
      else if (at.to === "top" || at.to === "outside") know("link_outside", `${said(page)} links to ${what}, which is outside this folder.`, more);
      else if (at.to === "folder") know("link_missing", `${said(page)} links to ${what}, a folder. Name the page in it.`, more);
      else if (at.to === "file" && !here.has(at.path)) know("link_missing", `${said(page)} links to ${what}, ${gone(at.path)}.`, more);
      else if (at.to === "file" && at.part && at.part !== "top" && names.has(at.path)) {
        if (names.get(at.path)!.parts.has(at.part)) continue;
        const scripts = scriptsOf(at.path);
        if (namesPart(scripts, at.part)) continue;
        know("part_missing", `${said(page)} links to ${what}, and ${at.path === page ? "it" : said(at.path)} has no part with that name${scripts.size ? ", unless a script makes it" : ""}.`, more);
      }
    }
  }
  for (const sheet of here.keys()) {
    if (!/\.css$/i.test(sheet)) continue;
    for (const address of cssLoads(read(sheet) ?? "")) loaded(sheet, address);
  }

  // The text is the truth, so a page older than its text is named.
  if (texts.size && pages.length) {
    const shown = textsOf(readme ?? "", pages, texts);
    const every = texts.size > MOST_TEXTS ? [] : [...texts];
    const pairs = pages.flatMap((page) => (shown.has(page) ? [shown.get(page)!] : every).map((text) => ({ page, text })));
    const is = all.repo ? order()(pairs.map(({ page, text }) => ({ page: prefix + page, text: prefix + text }))) : pairs.map(() => "no_history" as const);
    const compared = new Map<string, Array<{ text: string; is: Order }>>(pages.map((page) => [page, []]));
    pairs.forEach(({ page, text }, i) => compared.get(page)!.push({ text, is: is[i]! }));
    const unknown = new Map<keyof typeof CANT_TELL, string[]>();
    for (const [page, answers] of compared) {
      const own = shown.get(page);
      const after = answers.filter(({ is }) => is === "text_after" || is === "unsaved_after");
      if (after.length) {
        const which = own ? said(own) : oneOf(after.map(({ text }) => text));
        const unsaved = after.some(({ is }) => is === "unsaved_after");
        know("text_after_page", `The text changed after the page: ${which} ${unsaved ? "has changes that aren't saved yet, and" : "was saved after"} ${said(page)}${unsaved ? " has none" : ""}.${own ? "" : " README.md doesn't say which text this page shows."}`, { page, text: after[0]!.text });
      } else {
        const why = answers.length ? answers.map(({ is }) => is).find((is): is is keyof typeof CANT_TELL => is in CANT_TELL) : "too_many";
        if (why) unknown.has(why) ? unknown.get(why)!.push(page) : unknown.set(why, [page]);
      }
    }
    for (const [why, which] of unknown) {
      know("order_unknown", `Can't tell whether the text changed after ${oneOf(which)}: ${CANT_TELL[why]}.`, { page: which[0] });
    }
  }

  // What the site does with the rest.
  const odd = [...here.keys()].filter((path) => !SITE.types.has(/\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ""));
  if (odd.length) know("type_not_served", `The site doesn't serve files of this type: ${oneOf(odd)}.`, { path: odd[0] });
  const hidden = [...left.values()].filter((path) => folder !== "." || !REPOS_OWN.test(path));
  if (hidden.length) know("left_out", `The site leaves out ${several(hidden.length, "file")}: ${oneOf(hidden)}.`, { path: hidden[0] });

  return { folder, name, ok: !refused.length, refused, to_know: toKnow, read: { pages: names.size, texts: texts.size, files: here.size } };
}

/** Where a repo keeps its boards; `artifacts` is the name that folder had before, and still counts. */
const SHELVES = ["boards", "artifacts"];

/** The boards of a folder: each folder in its `boards/` and `artifacts/`, or itself. */
function boardsIn(all: FolderFiles, start: string): string[] {
  const within = relative(all.top, start).split("\\").join("/");
  const shelves = SHELVES.includes(basename(start)) ? [within] : SHELVES.map((name) => (within ? `${within}/${name}` : name));
  const found = shelves.flatMap((shelf) => [...new Set(all.files.flatMap(({ path, kind }) => {
    if (shelf && !path.startsWith(`${shelf}/`)) return [];
    const [folder, ...inside] = (shelf ? path.slice(shelf.length + 1) : path).split("/");
    return folder && (inside.length || kind === "link") && !/^[._]/.test(folder) ? [shelf ? `${shelf}/${folder}` : folder] : [];
  }))].sort());
  return found.length ? found : [within || "."];
}

export function checkBoards(folder: string, named = true, time = MOST_TIME): CheckReport {
  const start = realpathSync.native(resolve(folder));
  const all = listFolderFiles(start);
  const from = named ? start : all.top;
  let identity: string | null = null;
  try { identity = worktreeIdentity(all.top).rootNodeId; } catch { /* An id that can't be read is not known. */ }
  const refused = all.files.filter((file) => file.bytes > SIZE_CAP_BYTES).map((file) => ({
    code: "file_too_large", path: file.path,
    message: `${said(file.path)} is ${several(file.bytes, "byte")}, over the ${SIZE_CAP_BYTES.toLocaleString("en-US")} IdeaSpaces takes.`,
  }));
  let history: ReturnType<typeof historyOf> | undefined;
  const boards = boardsIn(all, from).map((at) => checkOne(all, at, identity, () => (history ??= historyOf(all.top, time))));
  return { schema: "ideaspaces.board-check.v1", ok: !refused.length && boards.every((one) => one.ok), repo: all.top, refused, boards, not_checked: NOT_CHECKED };
}

export function reportText(report: CheckReport): string {
  const lines: string[] = [];
  const list = (title: string, found: Finding[]): void => {
    if (!found.length) return;
    lines.push(`  ${title}:`, ...found.slice(0, MOST_LINES).map(({ message }) => `  - ${message}`));
    if (found.length > MOST_LINES) lines.push(`  … ${found.length - MOST_LINES} more, all of them in --json`);
  };
  if (report.refused.length) {
    lines.push("Nothing in this repo can be sent yet: one file that is too large stops all of it.");
    list("To fix", report.refused);
    lines.push("");
  }
  // Where not all are printed, the ones to fix come first.
  const boards = report.boards.length > MOST_BOARDS ? [...report.boards].sort((a, b) => Number(a.ok) - Number(b.ok)) : report.boards;
  for (const one of boards.slice(0, MOST_BOARDS)) {
    // A folder's name is its author's words too.
    const at = one.folder === "." ? "the top of this folder" : quoted(remoteLine(one.folder, 300));
    const verdict = !one.ok ? "can't be read or sent yet" : report.refused.length ? "can be read. It can't be sent yet, for the reason above" : "can be read and sent";
    lines.push(`${one.name ? `${said(one.name)} (${at})` : at} ${verdict}.`);
    list("To fix", one.refused);
    list("To know", one.to_know);
    lines.push(`  Read: ${several(one.read.pages, "page")}, ${several(one.read.texts, "text")}, ${several(one.read.files, "file")} in all.`, "");
  }
  const rest = boards.slice(MOST_BOARDS);
  if (rest.length) {
    const stopped = rest.filter((one) => !one.ok).length;
    lines.push(`… ${several(rest.length, "more board")}, ${stopped ? `${stopped.toLocaleString("en-US")} of them with something to fix` : "none with anything to fix"}. All of them are in --json.`, "");
  }
  lines.push(`Not checked: ${report.not_checked.join("; ")}.`);
  return lines.join("\n");
}

/**
 * Runs work that never pauses so that an ordinary stop signal ends it at once. A listener for one, such as the lock
 * library's, is only called when the work pauses. Only for work that writes nothing: there is nothing to put back.
 */
function endedByAStop<T>(work: () => T): T {
  const kept = (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => ({ signal, listeners: process.rawListeners(signal) as NodeJS.SignalsListener[] }));
  for (const { signal } of kept) process.removeAllListeners(signal);
  try { return work(); } finally { for (const { signal, listeners } of kept) for (const listener of listeners) process.on(signal, listener); }
}

export const boardCommand: CommandDef = {
  name: "board",
  description: "Check that a board, a folder of pages and their text, can be read and sent",
  usage: USAGE,
  subcommands: { check: USAGE },
  help: `A board is a folder with index.html, the first page, and README.md, its text. It can have more
pages, each with a text of its own. It is the top of a repo, or each folder in boards/
or in artifacts/, the older name.

check answers one question: can this be read and sent? With no folder, it checks this repo. It reads the
files, without running any, and this computer's Git history. It sends and changes nothing, and works offline.

It refuses (exit 1) when index.html or README.md is missing, when README.md has no name or summary in its
header, and when any file in the repo is over ${SIZE_CAP_BYTES.toLocaleString("en-US")} bytes, which IdeaSpaces doesn't take.
Everything else is "To know" and stops nothing (exit 0): no keeper or date, a Map that is empty or leads
outside the repo, what a page loads from elsewhere, links that lead nowhere, a text changed after its page,
and what the site doesn't show. It ends with what it didn't check.`,
  examples: ["ideaspaces board check", "ideaspaces board check boards/kitchen", "ideaspaces board check --json"],
  async run(args, _flags, global) {
    const output = createOutput(global);
    const [verb, folder, ...rest] = args;
    if (verb !== "check" || rest.length) {
      output.error(`Usage: ${USAGE}`);
      return 1;
    }
    try {
      if (folder !== undefined && !statSync(folder).isDirectory()) {
        output.error(`${said(folder)} is a file. Name the folder it is in.`);
        return 1;
      }
      const report = endedByAStop(() => checkBoards(folder ?? process.cwd(), folder !== undefined));
      output.result(report, reportText(report));
      return report.ok ? 0 : 1;
    } catch (error) {
      if (error instanceof TooManyFiles) output.error("Not checked: there are too many files here. Name the board's own repo.");
      else if ((error as NodeJS.ErrnoException).code === "ENOENT") output.error(`Not checked: ${folder === undefined ? "this folder" : said(folder)} isn't there.`);
      else output.error(`Not checked: ${remoteLine(error instanceof Error ? error.message : String(error), 500)}`);
      return 1;
    }
  },
};
