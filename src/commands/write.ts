/**
 * `ideaspaces write <path>` — create or update a file on this computer, and add files to history
 * when asked (protocol `schema/verbs.md`, `write`).
 *
 * Two shapes, disambiguated by the target:
 *
 *   - **Author** one Note: `write <file> --content ...` (or pipe stdin). Applies Layer 1+2 flags as
 *     a preserve-mode frontmatter patch and replaces the body atomically.
 *   - **A set already written**: `write <dir>` or `write a.md b.md`, reporting each Note's
 *     frontmatter health, so a batch is a coherence checkpoint.
 *
 * `--history` adds exactly the named paths to history, and nothing else that is waiting; it takes
 * over `commit` for the four verbs. Underneath, a write without it stages the path (`--stage=false`
 * leaves the index alone), as it always has; the text never says so.
 *
 * It refuses to change an entry of a folder that keeps time, and a hosted address.
 */

import { promises as fs, readFileSync } from "node:fs";
import { existsSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  pathRevision,
  stripFrontmatter,
  inspectFrontmatterSyntax,
  extractSummary,
  parseFrontmatter,
  parseMap,
  parseThreadAttachment,
  type MapBlock,
  type LocalEffectValue,
} from "@ideaspaces/protocol";
import { parse as parseYaml } from "yaml";
import { writeMarkdown } from "@ideaspaces/protocol/local-effects";
import { stagePaths, GitError } from "../git.js";
import {
  canonicalRepoRoot,
  emitEffectFailure,
  localEffectCapabilities,
  localEffectError,
  toPortableRepoPath,
} from "../local-effects-adapter.js";
import { parseBool } from "../argv.js";
import { createOutput, type Output } from "../output.js";
import { folderKeeping } from "../local/folder-state.js";
import { isAddress, NO_NAME, plainReason } from "../local/plain.js";
import { saveExactPaths } from "./commit.js";
import type { GlobalFlags } from "../types.js";
import type { CommandDef } from "../types.js";

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

export const writeCommand: CommandDef = {
  name: "write",
  description: "Create or update a Note on this computer, and add files to history when you say so",
  usage:
    "ideaspaces write <path> [--name NAME] [--summary TEXT] [--tags a,b] [--attached-to entity] [--map JSON|YAML|FILE] [--content TEXT] [--if-match ID] [--force] [--history [--message TEXT]]\n" +
    "       ideaspaces write <folder>|<files...> [--history [--message TEXT]]",
  help: "A write changes files on this computer only; for something on IdeaSpaces, use ideaspaces post. Nothing is added to history until you say --history, which adds exactly the paths you name and nothing else that is waiting. Nothing is shared by writing. An entry of a folder that keeps time (a Thread post) is never changed: post a correction to it. --if-match takes the id of the file as you read it: the `if-match:` line of ideaspaces look, or the `For --if-match:` line a write printed. It refuses when the file changed since. A write keeps the frontmatter as it is written when you set or remove no field (only the body changes), and keeps the fields you don't name when you do, written again as YAML, so their quotes and comments may change. It keeps the file's final newline, and a Note with no fields gets no frontmatter block.",
  examples: [
    'echo "# My Note\\nContent here" | ideaspaces write notes/my-note.md --name "My Note"',
    'ideaspaces write notes/test.md --name "Test" --content "# Test\\nHello"',
    'ideaspaces write notes/space.map.md --name "Space" --content "Legend" --map \'{"roots": [], "members": []}\'',
    'ideaspaces write notes/test.md --content "# update" --if-match <id>  # safe update',
    'ideaspaces write notes/test.md --content "# overwrite" --force',
    'ideaspaces write notes/test.md --content "..." --history --message "Why"  # saved and added to history',
    "ideaspaces write notes/                       # check every .md under notes/",
    "ideaspaces write notes/a.md notes/b.md --history  # add those two to history",
  ],
  async run(args, flags, global) {
    const output = createOutput(global);
    const targets = args.filter(Boolean);
    if (!targets.length) {
      const failure = localEffectError(
        "write_markdown",
        "invalid_request",
        "preflight",
        "Usage: ideaspaces write <path> [--name NAME] [--summary TEXT] | write <folder>|<files...> [--history]",
      );
      writeFailure(output, global, failure);
      return 1;
    }

    const address = targets.find(isAddress);
    if (address) {
      return refused(output, global, address,
        `Not saved: write changes only this computer, and ${address} is on IdeaSpaces, so post to it instead:\n  ideaspaces post ${address} --message <text> --reply-to <msg_id>`);
    }
    const history = flags.history !== undefined && parseBool(flags.history, true);
    if (flags.message !== undefined && (!history || typeof flags.message !== "string" || !flags.message.trim())) {
      return refused(output, global, targets[0], "--message TEXT names what a --history adds; give both, or neither.");
    }

    // Batch-stage mode: a directory target, or multiple targets. The files are
    // pre-authored; capture the set in one call. A lone existing file stays in
    // author mode (backward compatible) — pass a folder or 2+ paths to batch.
    if (isBatchTarget(targets)) {
      return history ? addToHistory(targets, flags, global, output) : runBatchStage(targets, flags, output);
    }

    const path = targets[0];

    // A file that is there, named with --history and nothing that would change it, is added as it
    // stands. No stdin is waited on: new text over a file takes --force or --if-match anyway.
    if (history && existsSync(resolve(path)) && ["content", "force", "if-match", "name", "summary", "tags", "attached-to", "map"].every((flag) => flags[flag] === undefined)) {
      return addToHistory(targets, flags, global, output);
    }

    let content = flags.content as string | undefined;
    if (!content) {
      content = await readStdin();
      if (!content) {
        const failure = localEffectError(
          "write_markdown",
          "invalid_request",
          "preflight",
          "No content provided. Pipe content via stdin or use --content.",
          targets[0],
        );
        writeFailure(output, global, failure);
        return 1;
      }
    }

    const force = Boolean(flags.force);
    // Stage by default; `--stage=false` writes without touching the index.
    const stage = parseBool(flags.stage, true);
    const ifMatch = typeof flags["if-match"] === "string" ? flags["if-match"] : undefined;

    let root: string;
    try {
      root = canonicalRepoRoot();
    } catch (error) {
      const failure = localEffectError(
        "write_markdown",
        "not_git_repository",
        "preflight",
        NOT_IN_A_SPACE,
        path,
      );
      writeFailure(output, global, failure);
      return 1;
    }

    const portablePath = toPortableRepoPath(path, root);
    if (!portablePath) {
      const failure = localEffectError(
        "write_markdown",
        "path_escape",
        "preflight",
        OUTSIDE,
        path,
      );
      writeFailure(output, global, failure);
      return 1;
    }
    const segments = portablePath.split("/");
    const threadsAt = segments.indexOf("_threads");
    const absPath = join(root, ...segments);
    // An entry is never changed: any file with an id in a folder that keeps time, and, by the
    // protocol's post-path grammar, anything a Thread would read as a post.
    const entry = entryAt(absPath);
    if (entry || (threadsAt !== -1 && parseThreadAttachment(segments.slice(threadsAt).join("/"))?.kind === "path")) {
      const folder = relative(root, dirname(absPath)).split("\\").join("/");
      return refused(output, global, portablePath,
        `Not saved: ${basename(absPath)} is a post, and posts aren't changed, so post a correction to it instead:\n  ideaspaces post ${folder} --kind correction --supersedes ${entry ?? "<its id>"} --message <text>`);
    }

    const reviewed = await pathRevision(
      root,
      portablePath,
      localEffectCapabilities.git,
      localEffectCapabilities.filesystem,
    );
    if (reviewed.status === "error") {
      const failure = localEffectError(
        "write_markdown",
        reviewed.code,
        reviewed.phase,
        reviewed.message,
        reviewed.path,
        reviewed.detail,
      );
      writeFailure(output, global, failure);
      return reviewed.code === "revision_mismatch" ? 6 : 1;
    }

    if (ifMatch !== undefined && reviewed.revision.worktree !== ifMatch && !force) {
      // look's `revision: sha256:…` names what was read at one depth; write takes the file's own id.
      const wrongId = /^sha256:/i.test(ifMatch)
        ? ` ${ifMatch.slice(0, 15)}… is look's revision, which write doesn't take: use the \`if-match:\` line of look (or the id a write printed).`
        : "";
      const failure = localEffectError(
        "write_markdown",
        "revision_mismatch",
        "revision_check",
        `Not saved: ${basename(absPath)} changed after you last read it (if_match is ${ifMatch}, it is now ${reviewed.revision.worktree ?? "absent"}), so look at it again, then write.${wrongId}`,
        portablePath,
      );
      writeFailure(output, global, failure);
      return 6;
    }
    if (ifMatch === undefined && reviewed.revision.worktree !== null && !force) {
      const failure = localEffectError(
        "write_markdown",
        "revision_mismatch",
        "revision_check",
        "Not saved: the file is there already. Pass --if-match <id> to update what you read, or --force to overwrite it.",
        portablePath,
      );
      writeFailure(output, global, failure);
      return 5;
    }

    const set: Record<string, LocalEffectValue> = {};
    if (typeof flags.name === "string" && flags.name) set.name = flags.name;
    if (typeof flags.summary === "string" && flags.summary) set.summary = flags.summary;
    const tags = parseList(flags.tags);
    if (tags) set.tags = tags;
    const attachedTo = parseOptionalString(flags["attached-to"]);
    if (attachedTo) set.attached_to = attachedTo;

    if (flags.map !== undefined) {
      const mapInput = parseMapInput(flags.map, root);
      if (mapInput.error) {
        const failure = localEffectError(
          "write_markdown",
          "invalid_frontmatter_patch",
          "preflight",
          `The supplied Map block is invalid: ${mapInput.error}`,
          portablePath,
        );
        writeFailure(output, global, failure);
        return 1;
      }
      set.map = mapInput.map as LocalEffectValue;
    }

    const result = await writeMarkdown(
      {
        operation: "write_markdown",
        root,
        path: portablePath,
        expected_revision: force ? "any" : reviewed.revision,
        frontmatter: { mode: "preserve", set, remove: [] },
        // Preserve the terminal contract: content is a Markdown body even when
        // the caller accidentally supplied another leading frontmatter block.
        body: withFinalNewline(stripFrontmatter(content), reviewed.revision.worktree === null ? null : existingText(absPath)),
        stage,
      },
      localEffectCapabilities,
    );

    if (result.status !== "ok") {
      writeFailure(output, global, result);
      return result.code === "revision_mismatch" ? 6 : 1;
    }

    const revision = result.path_revisions[0]?.revision;
    const sha = revision?.worktree ?? null;
    const staged = stage && revision?.index === revision?.worktree;
    const title = typeof set.name === "string" ? set.name : noteName(absPath);
    const where = `File: ${absPath}${sha ? `\nFor --if-match: ${sha}` : ""}`;
    if (!history) {
      output.result({ ...result, path: absPath, staged, sha }, `Saved ${title} on this computer, not in history yet.\n${where}`);
      return 0;
    }
    const added = await saveExactPaths(root, [portablePath], historyMessage(flags, [portablePath]), flags);
    if (added.status !== "ok") {
      const said = added.code === "invalid_identity"
        ? `Saved ${title} on this computer, not in history yet: ${NO_NAME}.`
        : `Saved ${title}, but adding it to history failed; the file is safe as written, so add it to history again.`;
      output.result({ ...result, path: absPath, staged, sha, history: false, reason_code: added.code, reason: added.message }, global.json ? "" : `${said}\n${where}`);
      return 1;
    }
    output.result(
      { ...result, path: absPath, staged: false, sha, history: true, change: added.commit_oid },
      `Saved ${title} and added it to history, not shared yet.\n${where}`,
    );
    return 0;
  },
};

/** A failure in the person's words. What the layer underneath said stays in `--json`. */
function writeFailure(output: Output, global: GlobalFlags, failure: Parameters<typeof emitEffectFailure>[2]): void {
  if (global.json) return emitEffectFailure(output, global, failure);
  const message = plainReason(failure.message, "Not saved: this computer's history refused the change; the file is as it was unless the code says partial.");
  const detail = failure.detail ? plainReason(failure.detail, "") : "";
  const recovery = failure.status === "partial" ? plainReason(failure.recovery_hint, "The file is safe as written; add it to history again with --history.") : "";
  emitEffectFailure(output, global, { ...failure, message, detail: detail || undefined, ...(recovery ? { recovery_hint: recovery } : {}) } as typeof failure);
}

const NOT_IN_A_SPACE = "Not saved: this folder keeps no history, so write can't be used here. Run it inside a Space.";
const OUTSIDE = "Not saved: that path is outside this Space.";

function refused(output: Output, global: GlobalFlags, path: string, message: string): number {
  emitEffectFailure(output, global, localEffectError("write_markdown", "invalid_request", "preflight", message, path));
  return 1;
}

/** The id of the entry a file is, when it sits in a folder that keeps time. */
function entryAt(path: string): string | undefined {
  try {
    if (!existsSync(path) || !statSync(path).isFile() || !folderKeeping(dirname(path))) return undefined;
    const id = parseFrontmatter(readFileSync(path, "utf-8"))?.id;
    return typeof id === "string" && id ? id : undefined;
  } catch {
    return undefined;
  }
}

/** The file as it is now, or null when it can't be read: only its last character is asked of it. */
function existingText(path: string): string | null {
  try { return readFileSync(path, "utf-8"); } catch { return null; }
}

/**
 * A line passed as an argument or substituted by a shell has lost its final newline, and a body
 * written without it makes the file's last line differ from the file's last line before. So a
 * file that ended in a newline keeps one, and a new file gets one. A body that already ends in a
 * newline, or a file that never had one, is left as given.
 */
export function withFinalNewline(body: string, existing: string | null): string {
  if (body === "" || body.endsWith("\n")) return body;
  return existing === null || existing === "" || existing.endsWith("\n") ? `${body}\n` : body;
}

function noteName(path: string): string {
  try {
    const name = parseFrontmatter(readFileSync(path, "utf-8"))?.name;
    if (typeof name === "string" && name.trim()) return name.trim();
  } catch { /* the file's own name will do */ }
  return basename(path);
}

function historyMessage(flags: Record<string, string | boolean>, paths: string[]): string {
  if (typeof flags.message === "string") return flags.message.trim();
  return paths.length === 1 ? `Write ${paths[0]}` : `Write ${paths.length} files`;
}

/** `--history` on files already written: exactly those paths, a folder standing for its Notes. */
async function addToHistory(targets: string[], flags: Record<string, string | boolean>, global: GlobalFlags, output: Output): Promise<number> {
  let root: string;
  try {
    root = canonicalRepoRoot();
  } catch {
    return refused(output, global, targets[0], NOT_IN_A_SPACE);
  }
  const named: string[] = [];
  for (const target of targets) {
    if (existsSync(resolve(target)) && statSync(resolve(target)).isDirectory()) {
      const found = new Set<string>();
      await walkMarkdown(resolve(target), found);
      named.push(...[...found].sort());
    } else named.push(target);
  }
  const paths: string[] = [];
  for (const path of named) {
    const portable = toPortableRepoPath(path, root);
    if (!portable) return refused(output, global, path, OUTSIDE);
    if (!paths.includes(portable)) paths.push(portable);
  }
  if (!paths.length) return refused(output, global, targets[0], "Nothing to add: no Notes there.");
  const added = await saveExactPaths(root, paths, historyMessage(flags, paths), flags);
  if (added.status !== "ok") {
    const said = added.code === "invalid_identity" ? `Not added to history: ${NO_NAME}.`
      : added.code === "nothing_to_commit" ? "Nothing to add: history already has these files as they are."
      : "Not added to history; the files are as they were on this computer.";
    if (global.json) output.result({ ...added, history: false }, "");
    else output.error(`${said}\nCode: ${added.code}.`);
    return 1;
  }
  output.result({ history: true, paths, change: added.commit_oid }, `Added ${paths.length} ${paths.length === 1 ? "file" : "files"} to history, not shared yet.`);
  return 0;
}

function parseList(value: unknown): string[] | undefined {
  if (typeof value !== "string" || !value) return undefined;
  return value
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function parseOptionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim() || undefined;
}

function parseMapInput(raw: unknown, root: string): { map?: MapBlock; error?: string } {
  if (raw === null || raw === undefined || raw === false) {
    return { error: "A map value is required: --map <json|yaml|file>" };
  }
  if (raw === true || (typeof raw === "string" && !raw.trim())) {
    return { error: "A map value is required: --map <json|yaml|file>" };
  }
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    const candidatePath = resolve(root, trimmed);
    if (existsSync(candidatePath) && statSync(candidatePath).isFile()) {
      try {
        const fileContent = readFileSync(candidatePath, "utf-8");
        const fm = parseFrontmatter(fileContent);
        if (fm && fm.map !== undefined) {
          parsed = fm.map;
        } else {
          try {
            parsed = JSON.parse(fileContent);
          } catch {
            parsed = parseYaml(fileContent);
          }
        }
      } catch (err) {
        return { error: `Could not read map file ${trimmed}: ${err instanceof Error ? err.message : String(err)}` };
      }
    } else {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        try {
          parsed = parseYaml(trimmed);
        } catch {
          return { error: "Map input must be valid JSON, YAML, or an existing file path." };
        }
      }
    }
  }

  if (typeof parsed === "object" && parsed !== null && "map" in parsed && typeof (parsed as Record<string, unknown>).map === "object") {
    parsed = (parsed as Record<string, unknown>).map;
  }

  const result = parseMap(parsed);
  if (result.status === "invalid") {
    const issues = result.issues.map(({ path, code }) => `${path} (${code})`).join(", ");
    return { error: issues };
  }
  if (result.status === "absent") {
    return { error: "The supplied value has no map block." };
  }
  return { map: result.map };
}

/** Batch mode triggers on a directory target or 2+ targets; a lone file authors. */
function isBatchTarget(targets: string[]): boolean {
  if (targets.length > 1) return true;
  const abs = resolve(targets[0]);
  return existsSync(abs) && statSync(abs).isDirectory();
}

/**
 * Batch-stage a pre-authored set: stage every `.md` under the targets in one
 * call and report per-file frontmatter health. Staging is best-effort (same as
 * author mode); `--stage=false` turns this into a pure health check.
 */
async function runBatchStage(
  targets: string[],
  flags: Record<string, string | boolean>,
  output: Output,
): Promise<number> {
  const stage = parseBool(flags.stage, true);
  const { files, missing, skipped } = await collectMarkdown(targets);
  if (missing.length) {
    output.log(`Not found: ${missing.join(", ")}`);
  }
  if (skipped.length) {
    output.log(`Skipped (not .md): ${skipped.join(", ")}`);
  }
  if (!files.length) {
    output.error(`No .md files found in: ${targets.join(", ")}`);
    return 1;
  }

  const report = await Promise.all(
    files.map(async (path) => {
      const content = await fs.readFile(path, "utf-8");
      return { path, issues: healthIssues(content) };
    }),
  );

  let staged = false;
  if (stage) {
    try {
      // `files` are absolute (resolved in collectMarkdown); git stages them
      // relative to the work tree, so every path must be inside the repo cwd.
      stagePaths(files);
      staged = true;
    } catch (err) {
      // Files exist; staging is best-effort (e.g. not in a repo).
      const msg = err instanceof GitError ? err.message : String(err);
      output.log(plainReason(`Not ready for history: ${msg}`, "Not ready for history yet; add them with --history when this folder keeps one."));
    }
  }

  const flagged = report.filter((r) => r.issues.length);
  const header =
    `Checked ${files.length} note${files.length === 1 ? "" : "s"}` +
    (flagged.length ? `; ${flagged.length} with issues:` : "; all healthy.");
  const lines = [
    header,
    ...flagged.map((r) => `  ${relative(process.cwd(), r.path)} — ${r.issues.join(", ")}`),
  ];
  output.result({ staged, count: files.length, files: report, missing, skipped }, lines.join("\n"));
  return 0;
}

/**
 * Resolve targets into a deduped, sorted list of `.md` files. Targets that
 * don't exist come back in `missing`; an explicitly-named file that exists but
 * isn't `.md` comes back in `skipped` — never silently dropped (callers pass
 * explicit lists from scripts, so a silent skip would be invisible data loss).
 * Non-`.md` files merely *encountered* while walking a directory are expected
 * and not reported.
 */
async function collectMarkdown(
  targets: string[],
): Promise<{ files: string[]; missing: string[]; skipped: string[] }> {
  const files = new Set<string>();
  const missing: string[] = [];
  const skipped: string[] = [];
  for (const t of targets) {
    const abs = resolve(t);
    if (!existsSync(abs)) {
      missing.push(t);
    } else if (statSync(abs).isDirectory()) {
      await walkMarkdown(abs, files);
    } else if (abs.endsWith(".md")) {
      files.add(abs);
    } else {
      skipped.push(t);
    }
  }
  return { files: [...files].sort(), missing, skipped };
}

/**
 * Recurse a directory collecting `.md` files. Skips dot-directories (`.git`,
 * `.claude`, `.github`, …) and `node_modules` — tool/agent state, not notes.
 * `_agent/` is not hidden, so contract markdown is still captured.
 */
async function walkMarkdown(dir: string, out: Set<string>): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkMarkdown(p, out);
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      out.add(p);
    }
  }
}

/**
 * Frontmatter-health signals for batch capture. Non-blocking — a batch always
 * stages; these surface the coherence gaps the dogfood flagged (missing Layer-1
 * fields, no lateral links) so a set gets reviewed, not dumped.
 */
function healthIssues(content: string): string[] {
  const issues: string[] = [];
  const syntax = inspectFrontmatterSyntax(content);
  if (syntax.status === "none") {
    issues.push("no frontmatter");
  } else if (syntax.status === "malformed") {
    issues.push(`malformed frontmatter (${syntax.message})`);
  }
  if (!extractSummary(content)) issues.push("no summary");
  // Markdown link in the body: `[text](target)` whose `[` isn't preceded by `!`
  // (that would be an image, not a lateral link). A thin proxy — links in code
  // blocks still count — but enough of a signal for a health hint.
  if (!/(?<!!)\[[^\]]*\]\([^)\s]+\)/.test(stripFrontmatter(content))) issues.push("no outbound links");
  return issues;
}
