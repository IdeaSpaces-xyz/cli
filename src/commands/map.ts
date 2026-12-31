/**
 * `ideaspaces map [<repo>]` — derive a local Content Map without a contract or network,
 * or display a curated Space Map (*.map.md) at the position.
 *
 * When a curated `*.map.md` (e.g. `home.map.md`) is present at the position,
 * `map` recognises it as the Space's curated Map, loads it through `local/map-note.ts`,
 * and reports drift between each root's pin and the checkout's HEAD.
 *
 * Without a `.map.md`, `map` derives a local Content Map from the working tree.
 *
 * At a Thread, on this computer or hosted, `map` answers its current Map, who is here and its
 * subthreads (protocol `schema/verbs.md`, `map`).
 */

import {
  assembleContentTree,
  buildMap,
  gitState,
  undeterminedNote,
  projectContentTreeMembers,
  readRepositoryImage,
  resolveRepoRoot,
  type ContentAwarenessTree,
  type ContentTreeDepth,
  type ProjectedContentTreeMember,
} from "@ideaspaces/protocol";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { MAP_DEPTHS, type MapDepth } from "@ideaspaces/protocol";
import { parseBool } from "../argv.js";
import { inspectPortableLocalRoot } from "../local-map-root.js";
import { loadMapOrientation } from "../local/map-orientation.js";
import { inspectSpaceMap } from "../local/space-map.js";
import { assembleThreadTree, parseWhere, PROBLEM_CODES, PROBLEM_DEFINITIONS, problemLabel, renderThreadTree, type WhereFilter } from "../local/thread-tree.js";
import { createOutput, type Output } from "../output.js";
import type { CommandDef } from "../types.js";
import { MAP_SELECT_USAGE, runMapSelection } from "./map-selection.js";
import { MAP_EDIT_USAGE, runMapEdit } from "./map-edit.js";
import { folderKeeping, folderState } from "../local/folder-state.js";
import { HOSTED_FORMS, hostedThreadId, isAddress, plainReason } from "../local/plain.js";
import { singleLine } from "../local/claims.js";
import { hereFiles, threadOwner } from "../local/thread-here.js";
import { threadSubtree } from "../local/thread-subtree.js";
import { localCard, parseItemLink, renderCard } from "../local/link-card.js";
import { loadThread } from "../local/threads.js";
import { mapThreadVerb } from "./hosted-threads.js";

function parseDepth(value: string | boolean | undefined): ContentTreeDepth | null {
  if (value === undefined) return 1;
  if (typeof value !== "string") return null;
  if (value.toLowerCase() === "full") return "full";
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 4 ? parsed : null;
}

function humanMember(projected: ProjectedContentTreeMember): string {
  const { member, presentation } = projected;
  const suffix = presentation.kind === "directory" ? "/" : "";
  const summary = member.disclosure?.summary;
  return `  ${(member.depth ?? "unspecified").padEnd(8)} ${member.position}${suffix}${summary ? ` — ${summary}` : ""}`;
}

function emptyTree(): ContentAwarenessTree {
  return { placement: "head", totalMarkdownFiles: 0, entries: [] };
}

/** The flags that belong to `--kind threads`; without it they are refused, never ignored. */
const TREE_FLAGS = ["levels", "where", "problems", "since", "as-of"] as const;

/**
 * `ideaspaces map <start> --kind threads`: the Thread tree of the Space under the start, as a Map.
 * Every `_threads/` in the start and in the repositories within two levels of it; each Thread by
 * the protocol's state rule; parents resolved across all of them; a rung per member; `--levels`
 * down the tree; `--problems` named and defined; `--since` and `--as-of` through the time rule.
 */
async function runThreadTree(args: string[], flags: Record<string, string | boolean>, output: Output): Promise<number> {
  if (flags.kind !== "threads") {
    output.error(`--kind ${typeof flags.kind === "string" ? flags.kind : ""} is not a kind this map reads; the one kind is threads (the Thread tree). Repositories by type and search come with a later version.`);
    return 1;
  }
  if (flags.orientation !== undefined || flags.budget !== undefined) {
    output.error("--orientation and --budget read a curated Map note; omit them with --kind threads.");
    return 1;
  }
  const start = resolve((args[0] ?? ".").trim() || ".");
  if (!existsSync(start) || !statSync(start).isDirectory()) {
    output.error(`Not a directory: ${start}. Give the Space root (or any folder whose repos hold _threads/).`);
    return 1;
  }
  let depth: MapDepth = "name";
  if (flags.depth !== undefined) {
    if (typeof flags.depth !== "string" || !MAP_DEPTHS.includes(flags.depth as MapDepth)) {
      output.error("--depth with --kind threads is a rung: name, summary, children, surface or full.");
      return 1;
    }
    depth = flags.depth as MapDepth;
  }
  let levels: number | "all" = "all";
  if (flags.levels !== undefined) {
    const parsed = typeof flags.levels === "string" ? Number(flags.levels) : NaN;
    if (flags.levels === "all") levels = "all";
    else if (typeof flags.levels === "string" && /^[1-9][0-9]*$/.test(flags.levels) && Number.isSafeInteger(parsed)) levels = parsed;
    else { output.error("--levels must be a positive whole number of tree levels below the roots, or all."); return 1; }
  }
  let where: WhereFilter | undefined;
  if (flags.where !== undefined) {
    if (typeof flags.where !== "string") { output.error("--where requires a value: open, closed, holder:<name>, no-holder or stale:<date>."); return 1; }
    try { where = parseWhere(flags.where); } catch (error) { output.error(error instanceof Error ? error.message : String(error)); return 1; }
  }
  for (const flag of ["since", "as-of"] as const) {
    if (flags[flag] !== undefined && (typeof flags[flag] !== "string" || !flags[flag].trim())) {
      output.error(`--${flag} requires a value: an ISO date or instant, an entry id, or an entry's filename.`);
      return 1;
    }
  }
  const problems = flags.problems !== undefined && parseBool(flags.problems);
  try {
    const tree = assembleThreadTree(start, {
      levels, depth, where, problems,
      ...(typeof flags.since === "string" ? { since: flags.since.trim() } : {}),
      ...(typeof flags["as-of"] === "string" ? { asOf: flags["as-of"].trim() } : {}),
    });
    output.result(tree, renderThreadTree(tree));
    return 0;
  } catch (error) {
    output.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** How far down a Thread is mapped: one level unless asked. */
function parseLevels(value: string | boolean | undefined): number | "all" | null {
  if (value === undefined) return 1;
  if (value === "all") return "all";
  const parsed = typeof value === "string" && /^[1-9][0-9]*$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/** `map` at a Thread folder: its current Map, who is here (what the posts claim) and what is under it. */
function runThreadMap(dir: string, flags: Record<string, string | boolean>, output: Output): number {
  const other = Object.keys(flags).find((flag) => flag !== "levels" && flag !== "with-closed");
  const levels = parseLevels(flags.levels);
  if (other || levels === null) {
    output.error(`${other ? `--${other} doesn't apply to one Thread.` : "--levels takes a positive whole number, or all."} At a Thread, --levels says how far down its subthreads go and --with-closed lists the finished ones.`);
    return 1;
  }
  const thread = loadThread(dir);
  const state = folderState(dir);
  const owner = threadOwner(thread);
  const here = hereFiles(thread, { holder: owner.owner_source === "readme" ? owner.owner : null });
  const post = state?.current_map.post;
  const block = post ? thread.posts.find((candidate) => candidate.id === post)?.frontmatter.map : undefined;
  const members = (block as { members?: Array<{ root?: number; position?: string; address?: string; depth?: string }> } | undefined)?.members ?? [];
  const tree = threadSubtree(dir, { levels, withClosed: flags["with-closed"] !== undefined && parseBool(flags["with-closed"]) });
  const shown = (path: string) => {
    const near = relative(realpathSync(process.cwd()), path);
    return near && !near.startsWith("..") && !isAbsolute(near) ? near : path;
  };
  const lines = [
    `${here.thread.name} (a Thread on this computer)`,
    "",
    post ? `Current Map, from ${post}:` : "Current Map: none.",
    ...members.map((member, index) => `  ${index}. ${singleLine(member.address ?? member.position, 300)}${member.depth ? ` · ${singleLine(member.depth, 16)}` : ""}`),
    "",
    "Who is here (as the posts say):",
    ...(here.who.length ? here.who.map((who) => `  ${singleLine(who.name)}${who.holds ? ", holds it" : ""}${who.asked.length ? `, asked ${who.asked.length}` : ""}`) : ["  nobody lately"]),
    "",
    tree.subthreads.length
      ? `Subthreads, ${levels === "all" ? "all the way down" : `${levels} ${levels === 1 ? "level" : "levels"} down`}. Read one: ideaspaces look <path> · go down: ideaspaces map <path>`
      : "Subthreads: none to list.",
    ...tree.subthreads.flatMap((node) => {
      const indent = "  ".repeat(node.level);
      const facts = [node.closed === true ? "closed" : node.closed === false ? "open" : "state unknown",
        node.newest ? `last post ${node.newest.slice(0, 10)}` : "no posts", ...(node.subthreads ? [`${node.subthreads} under`] : [])];
      return [`${indent}${node.name} · ${facts.join(" · ")}`, ...(node.goal ? [`${indent}  ${node.goal}`] : []), `${indent}  ${shown(node.path)}`];
    }),
    ...(tree.closed_not_listed ? [`  ${tree.closed_not_listed} closed not listed (--with-closed lists ${tree.closed_not_listed === 1 ? "it" : "them"})`] : []),
  ];
  for (const warning of tree.warnings) output.log(plainReason(warning, "Some Threads could not be read."));
  output.result({
    schema: "ideaspaces.thread.map.v1", kind: "thread-map", source: "local-working-tree",
    thread: { path: dir, name: here.thread.name, closed: here.thread.closed },
    current_map: post ? { post, map: block } : null, who: here.who,
    levels, subthreads: tree.subthreads, closed_not_listed: tree.closed_not_listed,
  }, lines.join("\n"));
  return 0;
}

export const mapCommand: CommandDef = {
  name: "map",
  description: "See what is where: a folder, a Map, a Thread, or the tree of Threads",
  usage: `ideaspaces map [<folder|map-note>] [--depth <1..4|full>] [--json]\n       ideaspaces map <thread folder> [--levels <n|all>] [--with-closed] [--json]\n       ideaspaces map <x_id | thread:x_id | link> [--json]\n       ideaspaces map <@n_<id>//path | link> [--json]  # what it is, from the copy here\n       ideaspaces map [<start>] --kind threads [--levels <n|all>] [--depth name|summary|children|surface|full] [--where open|closed|holder:<name>|no-holder|stale:<date>] [--problems] [--since <date|id|file>] [--as-of <date|id|file>] [--json]\n       ideaspaces map <map-note> --orientation [--budget <chars>] [--json]\n       ${MAP_EDIT_USAGE}\n       ${MAP_SELECT_USAGE}`,
  help: "--kind threads maps the Thread tree: every _threads/ in the start and in the repos and folders with their own history within two levels of it (Home keeps them in agents/, knowledge/, clients/), each Thread by the protocol's state rule (its name from the newest reframe, else the opening post; its parent from the newest post that set one, else the Agreement, else the opening), parents resolved across all of those roots. --levels bounds how far down the tree (default all); --depth is the rung per member (default name; summary adds the summary, holder, about and current Map; children adds the child slugs; surface and full add the five newest posts as lines). --where lists only matching Threads, flat, with each one's parent; stale:<date> is an open Thread with no post since that date. --since lists the Threads with a post after the cursor, with the count; --as-of reads every Thread as it stood at the cursor. A cursor is an ISO date or instant, an entry id, or an entry's filename.\n\n" +
    `--problems names what is wrong, each defined in one line, over the whole tree before any filter:\n${PROBLEM_CODES.map((code) => `  ${problemLabel(code)}: ${PROBLEM_DEFINITIONS[code]}`).join("\n")}\n\nAt a Thread on this computer, map answers its current Map, who is here and its subthreads, one level down unless --levels says further: each with its name, goal, state and folder, to open with look or to go down with map. A finished subthread is counted rather than listed unless something under it is open; --with-closed lists them all. A hosted Thread says what it is (summary, owner, your level, last change) and lists who is in it by handle; its subthreads are not listed yet. At a link to a Space or something in one (its web link or @n_<id>//path), map says what it is from the copy on this computer, found by its identity; what only IdeaSpaces knows, and anything with no copy here, comes back as can't say, with why. The answer of the tree is a Map: each root pinned to its latest point in history, with the files not yet in history counted, members at the rung, and \`map\` portable only when every root is identified and pinned. Nothing is written.`,
  subcommands: {
    ...Object.fromEntries(["create", "add", "remove"].map((verb) => [verb,
      MAP_EDIT_USAGE.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(`ideaspaces map ${verb} `)).join("\n       ")])),
    select: MAP_SELECT_USAGE,
  },
  helpArgument: () => true, // A folder/Map name is also valid here.
  examples: [
    "ideaspaces map . --json",
    "ideaspaces map _threads/2026-11-17-a-topic  # its current Map, who is here and its subthreads",
    "ideaspaces map _threads/2026-11-17-a-topic --levels all  # everything under it",
    "ideaspaces map thread:x_0123456789abcdef01234567",
    "ideaspaces map https://ideaspaces.xyz/repos/n_0123456789abcdef01234567  # what a link is, and where its copy is",
    "ideaspaces map . --kind threads --levels all --depth name --problems  # the Thread tree of the Space, one call, with what is wrong named",
    "ideaspaces map . --kind threads --where stale:2026-11-01 --depth summary  # open Threads with no post since that date, flat, with their parents",
    "ideaspaces map . --kind threads --since 2026-11-14 --json  # the Threads that moved since, with how many posts",
    "ideaspaces map . --kind threads --as-of 2026-11-01  # the tree as it stood then: names, parents and closed state as of that day",
    "ideaspaces map home.map.md --orientation",
    "ideaspaces map home.map.md --orientation --budget 8000 --json",
    "ideaspaces map create team.map.md --name Team --summary 'Team space'",
    "ideaspaces map add team.map.md thread:x_0123456789abcdef01234567 --depth summary",
    "ideaspaces map remove team.map.md 0 --if-match <id>  # the file's id, from map team.map.md --json",
    "ideaspaces map select notes/finding.md --hostname example.com --note-depth surface --json",
    "ideaspaces map ../research --depth 2 --json",
    "ideaspaces map ../research --depth full --json  # complete local Content tree",
  ],
  async run(args, flags, global) {
    const output = createOutput(global);
    if (args[0] === "select") {
      return runMapSelection(args.slice(1), flags, global, output);
    }
    if (["create", "add", "remove"].includes(args[0])) {
      return runMapEdit(args, flags, global);
    }
    const named = args[0]?.trim();
    const link = named ? parseItemLink(named) : undefined;
    if (named && link) {
      const flag = Object.keys(flags)[0];
      if (flag) { output.error(`--${flag} doesn't apply to a link; map <link> takes no flags.`); return 1; }
      const card = localCard(named, link);
      output.result(card, renderCard(card));
      return card.local ? 0 : 1;
    }
    // A person or an organisation: said so, never an empty answer or a file that isn't there.
    if (named && (/^(?:person|hostname):/i.test(named) || (/^@[A-Za-z0-9_-]+$/.test(named) && !existsSync(named)))) {
      output.error(`Can't say what ${named} is: reading a person or an organisation with map isn't built yet.`);
      return 1;
    }
    const hosted = named ? hostedThreadId(named) : undefined;
    if (hosted || (named && isAddress(named))) {
      if (!hosted) { output.error(`Not mapped: map can't open ${named} yet. It takes a folder, Map or Thread on this computer, or ${HOSTED_FORMS}.`); return 1; }
      const flag = Object.keys(flags)[0];
      if (flag) { output.error(`--${flag} is for mapping on this computer; map at a hosted Thread takes no flags.`); return 1; }
      return mapThreadVerb(output, global.json, hosted);
    }
    if (flags.kind !== undefined) return runThreadTree(args, flags, output);
    if (named && existsSync(resolve(named)) && statSync(resolve(named)).isDirectory() && folderKeeping(resolve(named)) === "placement") {
      try { return runThreadMap(resolve(named), flags, output); }
      catch (error) { output.error(plainReason(error instanceof Error ? error.message : String(error), `Could not map ${named}.`)); return 1; }
    }
    for (const flag of TREE_FLAGS) {
      if (flags[flag] !== undefined) {
        output.error(`--${flag} belongs to --kind threads (the Thread tree); add --kind threads, or omit it for a content Map.`);
        return 1;
      }
    }
    const depth = parseDepth(flags.depth);
    if (depth === null) {
      output.error("Map depth must be 1, 2, 3, 4, or full: --depth <1..4|full>");
      return 1;
    }

    const orientation = flags.orientation !== undefined && parseBool(flags.orientation);
    if (flags.budget !== undefined && !orientation) {
      output.error("--budget requires --orientation");
      return 1;
    }
    if (flags.depth !== undefined && orientation) {
      output.error("--depth cannot be combined with --orientation; orientation reads members at their declared depths");
      return 1;
    }

    let budget: number | undefined;
    if (flags.budget !== undefined) {
      const raw = typeof flags.budget === "string" ? flags.budget.trim() : "";
      if (!raw || !/^\d+$/.test(raw)) {
        output.error("Invalid --budget: must be a positive integer");
        return 1;
      }
      const parsed = Number(raw);
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        output.error("Invalid --budget: must be a positive integer");
        return 1;
      }
      budget = parsed;
    }

    const requested = resolve((args[0] ?? ".").trim() || ".");
    let target: string;
    let selectedFile: string | undefined;
    try {
      if (statSync(requested).isFile() && (basename(requested).endsWith(".map.md") || basename(requested) === "README.md")) {
        selectedFile = basename(requested);
        target = realpathSync.native(dirname(requested));
      } else if (statSync(requested).isDirectory()) {
        target = realpathSync.native(requested);
      } else {
        output.error(`Not a Map note or directory: ${requested}`);
        return 1;
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      output.error(
        code === "ENOENT"
          ? `No such path: ${requested}`
          : `Cannot read ${requested}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }

    // 1. Check for a curated Space Map (*.map.md) at the target position
    let spaceMap: ReturnType<typeof inspectSpaceMap>;
    try {
      spaceMap = inspectSpaceMap(target, selectedFile);
    } catch (error) {
      output.error(`Could not open Space Map: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }

    if (orientation) {
      if (!spaceMap) {
        output.error(
          `A curated Map note (*.map.md) is required for --orientation: ${requested}\nPass an existing Map note: ideaspaces map <file.map.md> --orientation`,
        );
        return 1;
      }
      const mapRef = selectedFile ? resolve(target, selectedFile) : resolve(target, spaceMap.file);
      const resolvedRepoRoot = await resolveRepoRoot(target);
      const contextRoot = resolvedRepoRoot ? realpathSync.native(resolvedRepoRoot) : target;
      try {
        const orientationResult = await loadMapOrientation(mapRef, contextRoot, { budget });
        const data = {
          kind: "map-orientation",
          path: orientationResult.note.path,
          budget: orientationResult.budget,
          lowered: orientationResult.lowered,
          dropped: orientationResult.dropped,
          legend: orientationResult.legend,
          text: orientationResult.text,
        };
        output.result(data, orientationResult.text);
        return 0;
      } catch (error) {
        output.error(error instanceof Error ? error.message : String(error));
        return 1;
      }
    }

    if (spaceMap) {
      // Each root with a checkout: its README's `image:`, checked by the protocol. Never fatal.
      const images = await Promise.all(spaceMap.roots.map((r) => rootImage(r.checkoutPath)));
      const data = {
        kind: "space-map",
        source: "curated-map-note",
        file: spaceMap.file,
        ...(spaceMap.otherFiles.length ? { other_files: spaceMap.otherFiles } : {}),
        path: spaceMap.note.path,
        file_sha: spaceMap.note.fileSha,
        name: spaceMap.note.name ?? null,
        summary: spaceMap.note.summary ?? null,
        roots: spaceMap.roots.map((r, i) => ({
          root_index: r.rootIndex,
          root_node_id: r.rootNodeId,
          repo: r.repo,
          sha: r.pinnedSha,
          status: r.status,
          drift: r.drift,
          head_sha: r.headSha,
          checkout_path: r.checkoutPath,
          ...images[i],
        })),
        members: spaceMap.members,
        map: spaceMap.note.map,
      };

      const lines: string[] = [`Space Map (${spaceMap.file}) — ${target}`];
      if (spaceMap.otherFiles.length > 0) {
        lines.push(
          `Note: Multiple Space Maps found (${[spaceMap.file, ...spaceMap.otherFiles].join(", ")}). Using ${spaceMap.file}.`,
        );
      }
      if (spaceMap.note.name) lines.push(`Name: ${spaceMap.note.name}`);
      if (spaceMap.note.summary) lines.push(`Summary: ${spaceMap.note.summary}`);

      lines.push(`Roots (${spaceMap.roots.length}${spaceMap.roots.length > 0 ? ", ordered" : ""}):`);
      if (spaceMap.roots.length === 0) {
        lines.push("  (empty Map)");
      } else {
        for (const r of spaceMap.roots) {
          const label = r.repo ?? r.rootNodeId ?? `root_${r.rootIndex}`;
          const mark = r.pinnedSha ? `[${r.status}] ` : "";
          const pin = r.pinnedSha ? ` @ ${r.pinnedSha}` : "";
          const detail = r.status === "moved" && r.headSha ? ` (now: ${r.headSha})` : "";
          lines.push(`  [${r.rootIndex}] ${mark}${label}${pin}${detail}`);
          const image = images[r.rootIndex];
          if (image.image) lines.push(`      image: ${image.image.path} (${image.image.media_type})`);
          else if (image.image_problem) lines.push(`      image: not shown (${image.image_problem.code}): ${image.image_problem.message}`);
        }
      }

      lines.push(`Members (${spaceMap.members.length}${spaceMap.members.length > 0 ? ", ordered" : ""}):`);
      if (spaceMap.members.length === 0) {
        lines.push("  (no members)");
      } else {
        for (const [index, member] of spaceMap.members.entries()) {
          const summary = member.summary ? ` — ${member.summary}` : "";
          if ("address" in member && typeof member.address === "string") {
            lines.push(
              `  [${index}] address="${member.address}" depth=${member.depth ?? "unspecified"}${summary}`,
            );
          } else if ("position" in member) {
            lines.push(
              `  [${index}] position="${member.position}" root=${member.root}${member.depth ? ` depth=${member.depth}` : ""}${summary}`,
            );
          }
        }
      }

      if (spaceMap.note.legend) {
        lines.push("Legend (user-authored prose):");
        for (const line of spaceMap.note.legend.split("\n")) {
          lines.push(`  | ${line}`);
        }
      }

      output.result(data, lines.join("\n"));
      return 0;
    }

    // 2. No *.map.md — derive a local Content tree
    const resolvedRepoRoot = await resolveRepoRoot(target);
    if (!resolvedRepoRoot) {
      output.error(`Not mapped: ${target} is not a repo or a folder that keeps its own history. Give a repo's own folder.`);
      return 1;
    }
    const repoRoot = realpathSync.native(resolvedRepoRoot);
    if (repoRoot !== target) {
      output.error(`Not mapped: ${target} is inside a repo. Give the repo's own folder: ${repoRoot}`);
      return 1;
    }

    const assembled = await Promise.all([
      assembleContentTree({ position: target, depth }),
      gitState(repoRoot),
    ]).catch((error: unknown) => {
      output.error(`Could not derive Map: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    if (!assembled) return 1;
    const [treeResult, state] = assembled;
    const tree = treeResult ?? emptyTree();
    const projection = projectContentTreeMembers(tree);
    // A Map root is addressed by stable identity. A declared checkout has one
    // before it is ever published; a hosted origin additionally earns the
    // canonical repo URL. Either stable identity form can anchor a portable
    // pinned Map, while remote usability remains a later consumer check.
    const markdownPositions = projection.members
      .filter(({ presentation }) => presentation.kind === "markdown")
      .map(({ member }) => member.position);
    let inspectedRoot: ReturnType<typeof inspectPortableLocalRoot>;
    try {
      inspectedRoot = inspectPortableLocalRoot(repoRoot, state.headSha, markdownPositions);
    } catch (error) {
      output.error(`Could not inspect Map root state: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    const { root, portableRoot, dirty, localOnlyPaths, undetermined } = inspectedRoot;
    const built = portableRoot
      ? buildMap({
          roots: [portableRoot],
          members: projection.members.map(({ member }) => member),
        })
      : null;
    const portableMap = built?.status === "valid" ? built.map : null;
    const portable = portableMap !== null;
    const complete = depth === "full" && projection.omittedEntries === undefined &&
      projection.members.every(({ presentation }) => presentation.omittedChildren === undefined);

    const data = {
      kind: "derived-map",
      source: "local-working-tree",
      depth,
      complete,
      portable,
      dirty,
      ...(undetermined ? { undetermined } : {}),
      local_only_paths: localOnlyPaths,
      total_markdown_files: tree.totalMarkdownFiles,
      omitted_entries: projection.omittedEntries ?? 0,
      projection: {
        root,
        members: projection.members,
      },
      ...(portableMap ? { map: portableMap } : {}),
      ...(built?.status === "invalid" ? { map_issues: built.issues } : {}),
    };

    const rootLabel = root.repo ?? root.root_node_id ?? root.local_path;
    const lines = [
      `Derived Map (${depth}) — ${repoRoot}`,
      `Root: ${rootLabel}${root.sha ? ` @ ${root.sha}` : " (nothing in history yet)"}`,
      `State: ${portable
        ? "portable Map seed"
        : dirty
          ? "there are changes not yet in history"
          : undetermined
          ? undeterminedNote({ undetermined })
          : built?.status === "invalid"
            ? "portable Map validation failed (run with --json for map_issues)"
            : "local root has no portable identity"}`,
      `Members (${projection.members.length}; ${tree.totalMarkdownFiles} markdown files):`,
      ...projection.members.map(humanMember),
    ];
    output.result(data, lines.join("\n"));
    return 0;
  },
};

export interface RootImageFields {
  /** `null` when the checkout's README declares none, or the image can't be shown. */
  image: { path: string; absolute_path: string; media_type: string } | null;
  /** Present only when an image was declared and a check failed. The reader shows its default. */
  image_problem?: { code: string; declared?: string; message: string };
}

/**
 * The identity image of one Map root's checkout (protocol `readRepositoryImage`). A root with no
 * checkout has none; the protocol answers every I/O error as `unreadable`, never a failed Map read.
 */
export async function rootImage(checkoutPath: string | null | undefined): Promise<RootImageFields> {
  if (!checkoutPath) return { image: null };
  try {
    const read = await readRepositoryImage(checkoutPath);
    if (read.status === "ok") {
      return { image: { path: read.image.path, absolute_path: read.image.absolutePath, media_type: read.image.mediaType } };
    }
    if (read.status === "problem") {
      return {
        image: null,
        image_problem: { code: read.code, ...(read.declared !== undefined ? { declared: read.declared } : {}), message: read.message },
      };
    }
    return { image: null };
  } catch (error) {
    return {
      image: null,
      image_problem: { code: "unreadable", message: `README.md's image couldn't be read: ${error instanceof Error ? error.message : String(error)}` },
    };
  }
}
