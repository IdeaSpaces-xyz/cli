import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  getSpace,
  getSpaceCopySnapshot,
  optionalAuthRead,
  type PublicApiConfig,
  type PublicSpaceResult,
} from "../auth/api.js";
import { loadOptionalAuthConfig } from "../auth/credentials.js";
import {
  findSpaceFor,
  saveSpace,
  type UnpublishedForkRecord,
} from "../auth/spaces.js";
import {
  assetRevisions,
  loadForkBaseline,
  removeForkBaseline,
  saveForkBaseline,
  type ForkSourceBaseline,
} from "../fork-update.js";
import { prepareForkSnapshot } from "../fork-snapshot.js";
import { gitAvailability, gitBinary, NEVER_GUESS, sanitizedGitEnvironment } from "../git.js";
import { preferredContractSource } from "../contract-source.js";
import { createOutput } from "../output.js";
import { declareRootIdentity, mintDeclaredRootIdentity } from "../root-identity.js";
import { canonicalRepoUrl, parseRepoLocator } from "../repo-locator.js";
import { gitignoreWithDefaults } from "../templates/default.js";
import type { CommandDef } from "../types.js";
import { slugify } from "./publish.js";

const FOUNDATION_PATH = "_agent/foundation.md";
const AGREEMENT_PATH = "_agent/agreement.md";
const IMPORT_NAME = "IdeaSpaces Import";
const IMPORT_EMAIL = "import@ideaspaces";
const IMPORT_COMMIT = "Import repo fork";

function stringFlag(
  flags: Record<string, string | boolean>,
  name: string,
): string | undefined {
  const value = flags[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const SOURCE_KINDS: ReadonlySet<string> = new Set<PublicSpaceResult["kind"]>(["space", "repo"]);

function validateSource(value: unknown, rootNodeId: string): PublicSpaceResult {
  if (
    !value ||
    typeof value !== "object" ||
    !SOURCE_KINDS.has((value as PublicSpaceResult).kind) ||
    (value as PublicSpaceResult).node_id !== rootNodeId ||
    (value as PublicSpaceResult).container_node_id !== rootNodeId ||
    typeof (value as PublicSpaceResult).name !== "string" ||
    !(value as PublicSpaceResult).name.trim() ||
    typeof (value as PublicSpaceResult).copy_enabled !== "boolean"
  ) {
    throw new Error("The source returned an invalid repo description");
  }
  return value as PublicSpaceResult;
}

function sourceReadError(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  if (/→ (?:401|403|404):/.test(detail)) {
    return "This repo is unavailable for local Fork. It may be private or not copyable.";
  }
  return `The repo could not be read: ${detail}`;
}

function runGit(
  cwd: string,
  args: string[],
  { importIdentity = false, input, raw = false }: { importIdentity?: boolean; input?: string; raw?: boolean } = {},
): string {
  const env = sanitizedGitEnvironment({
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    ...(importIdentity
      ? {
          GIT_AUTHOR_NAME: IMPORT_NAME,
          GIT_AUTHOR_EMAIL: IMPORT_EMAIL,
          GIT_COMMITTER_NAME: IMPORT_NAME,
          GIT_COMMITTER_EMAIL: IMPORT_EMAIL,
        }
      : {}),
  });
  const result = spawnSync(gitBinary(), ["-C", cwd, ...args], {
    ...(input === undefined ? {} : { input }),
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      (result.stderr || result.stdout || `git ${args.join(" ")} failed`).trim(),
    );
  }
  return raw ? result.stdout ?? "" : (result.stdout ?? "").trim();
}

function destinationRootIdentity(
  markdown: Record<string, string>,
  sourceRootNodeId: string,
): { markdown: Record<string, string>; rootNodeId: string } {
  const available = [
    ...(markdown[AGREEMENT_PATH] ? (["agreement"] as const) : []),
    ...(markdown[FOUNDATION_PATH] ? (["foundation"] as const) : []),
  ];
  const source = preferredContractSource(available);
  const carrierPath = source === "agreement"
    ? AGREEMENT_PATH
    : source === "foundation"
      ? FOUNDATION_PATH
      : null;
  if (!carrierPath) {
    throw new Error("The projected repo has no root Agreement or Foundation to carry identity");
  }
  const entrypointPaths = [AGREEMENT_PATH, FOUNDATION_PATH].filter(
    (path) => markdown[path] !== undefined,
  );
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      const declared = mintDeclaredRootIdentity(markdown[carrierPath]!);
      if (declared.rootNodeId === sourceRootNodeId) continue;
      const next = { ...markdown, [carrierPath]: declared.content };
      for (const path of entrypointPaths) {
        if (path === carrierPath) continue;
        next[path] = declareRootIdentity(markdown[path]!, declared.rootNodeId);
      }
      return { markdown: next, rootNodeId: declared.rootNodeId };
    } catch (err) {
      if (err instanceof Error && err.message.includes("replace an existing root_node_id")) {
        throw new Error(
          "The source snapshot unexpectedly carries root_node_id; clean-copy projections must omit source identity",
        );
      }
      throw err;
    }
  }
  throw new Error("Could not mint a destination identity distinct from the source");
}

/** Git's own path checks, on for every disk whatever the platform's default. */
const GIT_PATH_CHECKS = ["-c", "core.protectHFS=true", "-c", "core.protectNTFS=true", "-c", "core.autocrlf=false"];

/**
 * Land the first copy through Git, as updates do: blobs into the object store, every path into the index
 * through `update-index` (which checks it), one commit, then Git's own checkout writes the files.
 */
export function landImport(
  root: string,
  markdown: Record<string, string>,
  assets: Array<{ path: string; content: Buffer }>,
): void {
  const ignore = gitignoreWithDefaults(null, { privateAgent: false });
  if (ignore === null) throw new Error("Could not prepare local-only ignore rules");
  const files = [
    ...Object.entries(markdown).map(([path, content]) => ({ path, content: Buffer.from(content, "utf-8") })),
    ...assets,
    { path: ".gitignore", content: Buffer.from(ignore, "utf-8") },
  ];

  runGit(root, ["init", "-q", "-b", "main"]);
  // Blob contents wait under numbered names inside .git: no name from the snapshot touches the disk here.
  const staging = mkdtempSync(join(root, ".git", "import-"));
  let ids: string[];
  try {
    const names = files.map((file, index) => {
      const name = join(staging, String(index));
      writeFileSync(name, file.content, { flag: "wx" });
      return name;
    });
    ids = files.length
      ? runGit(root, ["hash-object", "-w", "--no-filters", "--stdin-paths"], { input: `${names.join("\n")}\n` }).split("\n")
      : [];
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  if (ids.length !== files.length || ids.some((id) => !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(id))) {
    throw new Error("Git did not store every file of the import");
  }
  // `--cacheinfo` refuses a path Git's own check refuses (`--index-info` would skip it and succeed).
  let batch: string[] = [];
  let batchBytes = 0;
  const addBatch = () => {
    if (batch.length) runGit(root, [...GIT_PATH_CHECKS, "update-index", "--add", ...batch]);
    batch = [];
    batchBytes = 0;
  };
  files.forEach((file, index) => {
    const entry = `100644,${ids[index]},${file.path}`;
    if (batchBytes + entry.length > 64 * 1024) addBatch();
    batch.push("--cacheinfo", entry);
    batchBytes += entry.length + 16;
  });
  addBatch();
  // Every path in the index, compared composed: Git on a Mac composes the names it is given.
  const indexed = new Set(runGit(root, ["ls-files", "-z"], { raw: true }).split("\0").filter(Boolean).map((path) => path.normalize("NFC")));
  if (indexed.size !== files.length || files.some((file) => !indexed.has(file.path.normalize("NFC")))) {
    throw new Error("Git did not take every path of the import");
  }
  runGit(
    root,
    [...NEVER_GUESS, "-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", IMPORT_COMMIT],
    { importIdentity: true },
  );
  runGit(root, [...GIT_PATH_CHECKS, "checkout-index", "-a"]);
  if (runGit(root, [...GIT_PATH_CHECKS, "status", "--porcelain"])) {
    throw new Error("The imported repository is not clean after its initial commit");
  }
  if (runGit(root, ["rev-list", "--count", "HEAD"]) !== "1") {
    throw new Error("The imported repository does not have exactly one commit");
  }
  if (runGit(root, ["symbolic-ref", "--short", "HEAD"]) !== "main") {
    throw new Error("The imported repository did not initialize on main");
  }
  if (runGit(root, ["remote"])) {
    throw new Error("The imported repository unexpectedly has a remote");
  }
}

function preflightDestination(path: string): string | null {
  if (existsSync(path)) return `${path} already exists. Choose another destination folder.`;
  if (findSpaceFor(path)) {
    return `${path} still has a local repo registry record. Forget or repair that state before reusing the path.`;
  }
  try {
    if (loadForkBaseline(path)) {
      return `${path} still has a fork update baseline. Choose another destination or remove the stale local state.`;
    }
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  const parent = dirname(path);
  try {
    if (!statSync(parent).isDirectory()) return `${parent} is not a directory.`;
  } catch {
    return `Parent directory does not exist: ${parent}`;
  }
  return null;
}

function installLocalFork(opts: {
  destination: string;
  name: string;
  sourceRootNodeId: string;
  sourceHead: string;
  rootNodeId: string;
  markdown: Record<string, string>;
  assets: Array<{ path: string; content: Buffer }>;
}): void {
  const { destination, name, sourceRootNodeId, sourceHead, rootNodeId, markdown, assets } = opts;
  const parent = dirname(destination);
  let temporary: string | null = null;
  let installed = false;
  let baselineSaved = false;
  try {
    temporary = mkdtempSync(join(parent, `.${basename(destination)}.ideaspaces-fork-`));
    landImport(temporary, markdown, assets);
    if (existsSync(destination)) throw new Error(`${destination} appeared while the fork was being prepared`);
    renameSync(temporary, destination);
    temporary = null;
    installed = true;

    const baseline: ForkSourceBaseline = {
      source_root_node_id: sourceRootNodeId,
      source_head: sourceHead,
      files: markdown,
      assets: assetRevisions(assets),
      conflicts: [],
    };
    saveForkBaseline(destination, baseline);
    baselineSaved = true;
    const record: UnpublishedForkRecord = {
      kind: "unpublished_fork",
      root_node_id: rootNodeId,
      name,
      source_root_node_id: sourceRootNodeId,
      source_head: sourceHead,
      source_baseline_initialized: true,
    };
    saveSpace(destination, record);
  } catch (err) {
    if (baselineSaved) {
      try {
        removeForkBaseline(destination);
      } catch {
        // Preserve the original failure; the destination rollback still matters most.
      }
    }
    if (installed) rmSync(destination, { recursive: true, force: true });
    throw err;
  } finally {
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}

export const forkCommand: CommandDef = {
  name: "fork",
  description: "Materialize an independent local repo without source history — the explicit fork mode of `get`",
  usage: "ideaspaces fork <repo-url> [dir] [--name <local-name>]",
  examples: [
    "ideaspaces fork https://ideaspaces.xyz/repos/n_0123456789abcdef01234567",
    "ideaspaces fork https://ideaspaces.xyz/repos/n_0123456789abcdef01234567 ./manual",
    "ideaspaces fork https://ideaspaces.xyz/repos/n_0123456789abcdef01234567 ./manual --name \"My manual\"",
  ],
  async run(args, flags, global) {
    const output = createOutput(global);
    const target = args[0];
    if (!target || args.length > 2) {
      output.error("Usage: ideaspaces fork <repo-url> [dir] [--name <local-name>]");
      return 1;
    }
    if (flags.location !== undefined || flags.slug !== undefined) {
      output.error(
        "`fork` is local-only. --location and --slug are no longer accepted; choose hosting later with `ideaspaces publish --hostname/--slug`.",
      );
      return 1;
    }
    if (flags.name === true || (typeof flags.name === "string" && !flags.name.trim())) {
      output.error("--name requires a non-empty local display name.");
      return 1;
    }

    const availability = gitAvailability();
    if (availability.state !== "usable") {
      output.error(availability.hint);
      return 1;
    }

    const initialConfig = loadOptionalAuthConfig();
    let sourceRootNodeId: string;
    try {
      sourceRootNodeId = parseRepoLocator(target, initialConfig.apiUrl).rootNodeId;
    } catch (err) {
      output.error(err instanceof Error ? err.message : String(err));
      return 1;
    }

    const explicitDestination = args[1] ? resolve(args[1]) : null;
    if (explicitDestination) {
      const problem = preflightDestination(explicitDestination);
      if (problem) {
        output.error(problem);
        return 1;
      }
    }

    output.progress(`Reading ${canonicalRepoUrl(initialConfig.apiUrl, sourceRootNodeId)}…`);
    let source: PublicSpaceResult;
    let readConfig: PublicApiConfig;
    try {
      const read = await optionalAuthRead(initialConfig, (config) =>
        getSpace(config, sourceRootNodeId, { timeoutMs: 120_000 }),
      );
      source = validateSource(read.value, sourceRootNodeId);
      readConfig = read.config;
    } catch (err) {
      output.error(sourceReadError(err));
      return 1;
    }
    if (!source.copy_enabled) {
      output.error("This repo is unavailable for local Fork. It may be private or not copyable.");
      return 1;
    }

    const name = stringFlag(flags, "name") ?? source.name.trim();
    const destination = explicitDestination ?? resolve(slugify(name));
    if (!explicitDestination) {
      const problem = preflightDestination(destination);
      if (problem) {
        output.error(problem);
        return 1;
      }
    }

    output.progress("Reading the complete history-free snapshot…");
    let snapshot: Awaited<ReturnType<typeof getSpaceCopySnapshot>>;
    try {
      const read = await optionalAuthRead(readConfig, (config) =>
        getSpaceCopySnapshot(config, sourceRootNodeId, { timeoutMs: 120_000 }),
      );
      snapshot = read.value;
    } catch (err) {
      output.error(sourceReadError(err));
      return 1;
    }

    let prepared;
    let destinationIdentity;
    try {
      prepared = prepareForkSnapshot(snapshot);
      destinationIdentity = destinationRootIdentity(prepared.markdown, sourceRootNodeId);
    } catch (err) {
      output.error(
        `The source projection could not be validated; no local files were changed. ${err instanceof Error ? err.message : String(err)}`,
      );
      return 1;
    }

    try {
      installLocalFork({
        destination,
        name,
        sourceRootNodeId,
        sourceHead: prepared.sourceHead,
        rootNodeId: destinationIdentity.rootNodeId,
        markdown: destinationIdentity.markdown,
        assets: prepared.assets,
      });
    } catch (err) {
      output.error(
        `The local Fork could not be installed; no destination was kept. ${err instanceof Error ? err.message : String(err)}`,
      );
      return 1;
    }

    output.result(
      {
        kind: "unpublished_fork",
        path: destination,
        name,
        root_node_id: destinationIdentity.rootNodeId,
        source_root_node_id: sourceRootNodeId,
        source_head: prepared.sourceHead,
        markdown_file_count: prepared.markdownFileCount,
        asset_file_count: prepared.assetFileCount,
        source_history_copied: false,
        published: false,
      },
      [
        `Forked current content without source history → ${destination}`,
        `Local repo identity: ${destinationIdentity.rootNodeId}`,
        `Source: ${canonicalRepoUrl(initialConfig.apiUrl, sourceRootNodeId)} @ ${prepared.sourceHead.slice(0, 12)}`,
        "This repo is local and unpublished. Sign in and run `ideaspaces publish` when you want to host it.",
      ].join("\n"),
    );
    return 0;
  },
};
