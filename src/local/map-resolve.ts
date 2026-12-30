import { spawnSync } from "node:child_process";
import {
  formatMapPositionAddress,
  inspectFrontmatterSyntax,
  isMapRootName,
  parseFrontmatter,
  resolveMapPositionAddress,
  resolveThreadGitPath,
  type MapBlock,
  type MapRoot,
} from "@ideaspaces/protocol";
import { isHostedSpaceRecord, loadSpaces, type SpacesMap } from "../auth/spaces.js";
import { gitAvailability, gitBinary, GitError, LOCAL_READ, namedStepsOff, type OwnFilters, ownFilters, READ_ONLY, repoRoot, sanitizedGitEnvironment, SUBMODULE_AT } from "../git.js";
import type { LoadedMapNote } from "./map-note.js";
import { CHECKOUT_SEARCH_LIMIT, checkoutRootNodeId, inspectSpaceMapRoots, mapContextDir, type SpaceMapRootDrift } from "./space-map.js";

/** Which commit a member is read at: the root's pin, or its checkout's HEAD. */
export type MapReadAt = "pin" | "head";

/**
 * A Space's Map orients: its pins record when the curator last looked, so it reads HEAD and
 * flags drift. A Thread's Map was frozen when sent, so it reads the pin.
 */
export type MapKind = "space" | "thread";

/**
 * Where a read came from, or why there are no bytes.
 *
 * - `checkout_at_pin` / `checkout_at_head` — read from a local checkout at that commit;
 * - `pin_absent` — a checkout exists but does not hold the pinned commit (shallow, rewritten, not fetched);
 * - `missing_path` — the commit holds no such position;
 * - `too_large` — the file exceeds the read limit;
 * - `unreachable` — the root is in the Map but cannot be read here. `checkoutPath` tells the two
 *   causes apart: null when no checkout was found, set when one was found but Git failed on it;
 * - `invalid_address` — the address does not parse or names no single root of this Map.
 */
export type MapReadStatus =
  | "checkout_at_pin"
  | "checkout_at_head"
  | "pin_absent"
  | "missing_path"
  | "too_large"
  | "unreachable"
  | "invalid_address";

export interface MapTreeEntry {
  name: string;
  type: "file" | "directory";
}

export interface MapReadResult {
  status: MapReadStatus;
  /** The address as given; absent when a caller read a located root directly. */
  address?: string;
  /** The identity form of the address, when the root and its identity are known. */
  canonical?: string;
  rootIndex?: number;
  root?: MapRoot;
  position?: string;
  at: MapReadAt;
  pinnedSha?: string;
  headSha?: string | null;
  /** The root's checkout HEAD differs from its pin. Reported at either `at`. */
  drift: boolean;
  checkoutPath?: string | null;
  /** The commit the bytes came from. */
  commit?: string;
  /** The path inside the checkout the bytes came from: the position, or the same position on a threads branch rooted at `_threads/`. */
  gitPath?: string;
  kind?: "file" | "directory";
  /** File content, UTF-8. */
  content?: string;
  /** Directory entries, in Git tree order. */
  entries?: MapTreeEntry[];
  /** Why there are no bytes, in words for a person. */
  reason?: string;
}

export interface MapResolveOptions {
  /** Read at the pin or HEAD. Defaults from `kind`. */
  at?: MapReadAt;
  /** Defaults to `thread` for a Map under `_threads/`, else `space`. */
  kind?: MapKind;
  /**
   * Where checkouts are looked for (the folder itself, folders below it, then the registry).
   * Defaults to the repository holding the Map note (see `mapContextDir`), else the working directory.
   */
  contextDir?: string;
  /** The reader's own root identity for `//…`. Defaults to the identity of the working directory's checkout. */
  self?: string;
  /** File read limit in bytes. */
  maxBytes?: number;
}

export const MAP_READ_MAX_BYTES = 1024 * 1024;

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function isLoadedMapNote(value: LoadedMapNote | MapBlock): value is LoadedMapNote {
  return typeof (value as LoadedMapNote).path === "string" && typeof (value as LoadedMapNote).map === "object";
}

/** The kind of a Map by where its note lives: anything under `_threads/` is a Thread's. */
export function mapKindOf(notePath: string | undefined): MapKind {
  return notePath && notePath.split(/[\\/]/).includes("_threads") ? "thread" : "space";
}

export function defaultReadAt(kind: MapKind): MapReadAt {
  return kind === "thread" ? "pin" : "head";
}

/**
 * Read one member of a Map by address — `@n_…//pos`, `@name//pos`, or `//pos`.
 *
 * Finds the root's checkout by identity (never by the folder it happens to be in), reads at the
 * pin or HEAD, and says where the bytes came from and whether the root has drifted. Every outcome
 * is a result; nothing here throws for a root that cannot be reached.
 */
export function resolveMapAddress(
  input: LoadedMapNote | MapBlock,
  address: string,
  options: MapResolveOptions = {},
): MapReadResult {
  const map = isLoadedMapNote(input) ? input.map : input;
  const notePath = isLoadedMapNote(input) ? input.absolutePath : undefined;
  const kind = options.kind ?? mapKindOf(notePath);
  const at = options.at ?? defaultReadAt(kind);
  const contextDir = options.contextDir ?? (notePath ? mapContextDir(notePath) : process.cwd());
  const roots = map.roots ?? [];

  let inspected: SpaceMapRootDrift[] | undefined;
  const inspectAll = () => (inspected ??= inspectSpaceMapRoots(roots, contextDir));
  const self = (): string | undefined => {
    if (options.self) return options.self;
    // The same identity rules discovery uses, so a checkout found as a root is also its own `//`.
    try {
      return checkoutRootNodeId(repoRoot(process.cwd())) ?? undefined;
    } catch {
      return undefined;
    }
  };

  let resolved = resolveMapPositionAddress(map, address, address.startsWith("//") ? { self: self() } : {});
  if (resolved.status === "unresolved" && resolved.code === "unknown_name") {
    // Only now pay for default names: they need every root's checkout.
    resolved = resolveMapPositionAddress(map, address, { defaultNames: defaultRootNames(inspectAll()) });
  }
  if (resolved.status !== "resolved") {
    return {
      status: "invalid_address",
      address,
      at,
      drift: false,
      reason: addressReason(resolved.code, address),
    };
  }

  const drift = inspected?.[resolved.rootIndex] ?? inspectSpaceMapRoots([resolved.root], contextDir)[0];
  const result = readMapRoot({ ...drift, rootIndex: resolved.rootIndex }, resolved.position, at, options.maxBytes);
  return { ...result, address };
}

/**
 * Read one position of an already-located Map root. The shared reader for every Map caller:
 * `resolveMapAddress`, agent discovery, and pinned Thread reads.
 */
export function readMapRoot(
  located: SpaceMapRootDrift,
  position: string,
  at: MapReadAt,
  maxBytes = MAP_READ_MAX_BYTES,
): MapReadResult {
  const { root, rootIndex, rootNodeId, checkoutPath, headSha, drift } = located;
  const base: MapReadResult = {
    status: "unreachable",
    ...(rootNodeId ? { canonical: formatMapPositionAddress({ root: { kind: "identity", rootNodeId }, position }) } : {}),
    rootIndex,
    root,
    position,
    at,
    pinnedSha: located.pinnedSha,
    headSha,
    drift,
    checkoutPath,
  };

  const commit = at === "pin" ? located.pinnedSha : headSha;
  if (at === "pin" && !commit) {
    return { ...base, status: "pin_absent", reason: "This Map root has no pin; read at HEAD with --at head or author a pinned moment Map." };
  }
  if (!checkoutPath) {
    return {
      ...base,
      reason: rootNodeId
        ? located.searchCapped
          ? `No local checkout of ${rootNodeId} in the local registry, and the search below the Map's repository stopped after ${CHECKOUT_SEARCH_LIMIT} folders; read the Map from a narrower folder or register the checkout.`
          : `No local checkout of ${rootNodeId} below the Map's repository or in the local registry.`
        : root.repo
          ? `The root's repo URL (${root.repo}) is not on this CLI's configured host; it is not trusted as a local binding.`
          : "The root carries no identity this reader can match to a checkout.",
    };
  }

  if (!commit) return { ...base, reason: `The checkout at ${checkoutPath} has no readable HEAD.` };
  const read = readCheckoutAt(checkoutPath, commit, position, maxBytes);
  if (read.status === "read") {
    return {
      ...base,
      status: at === "pin" ? "checkout_at_pin" : "checkout_at_head",
      commit,
      gitPath: read.path,
      kind: read.kind,
      ...(read.kind === "file" ? { content: read.content } : { entries: read.entries }),
    };
  }
  return { ...base, status: read.status === "git_error" ? "unreachable" : read.status, commit, ...("path" in read ? { gitPath: read.path } : {}), reason: read.reason };
}

export type CheckoutRead =
  | { status: "read"; kind: "file"; content: string; path: string }
  | { status: "read"; kind: "directory"; entries: MapTreeEntry[]; path: string }
  /** `too_large` found the object, so it says where: a one-byte probe is how a launch finds a file without reading it. */
  | { status: "too_large"; reason: string; path: string }
  | { status: "pin_absent" | "missing_path" | "git_error"; reason: string };

/**
 * Read one position from a commit of one checkout, never from the working tree.
 *
 * A `_threads/` position is looked up as authored first, then relative to a dedicated
 * `threads` branch whose tree is rooted at `_threads/` (schema/maps.md).
 */
export function readCheckoutAt(
  checkoutPath: string,
  commit: string,
  position: string,
  maxBytes = MAP_READ_MAX_BYTES,
): CheckoutRead {
  if (!gitUsable) {
    const availability = gitAvailability();
    if (availability.state !== "usable") return { status: "git_error", reason: availability.hint };
    gitUsable = true;
  }
  if (!SHA.test(commit)) return { status: "pin_absent", reason: `${commit} is not a full commit id.` };
  // Probe output is matched to inputs by line; a newline in a position would misalign it.
  if (position.includes("\n")) return { status: "missing_path", reason: "A position cannot contain a newline." };

  const git = (args: string[], buffer = 64 * 1024, input?: string) =>
    spawnSync(gitBinary(), ["-C", checkoutPath, ...args], {
      encoding: "utf8",
      env: sanitizedGitEnvironment({ GIT_TERMINAL_PROMPT: "0", ...LOCAL_READ }),
      maxBuffer: buffer,
      ...(input === undefined ? {} : { input }),
    });

  const objectAt = (path: string) => (path === "." || path === "" ? `${commit}^{tree}` : `${commit}:${path}`);
  const isThreads = position === "_threads" || position.startsWith("_threads/");
  // Every path this read could need, probed in one process: Windows pays per spawn. These are
  // exactly the paths resolveThreadGitPath asks about: the authored position, then the same
  // position relative to a threads branch rooted at `_threads/` ("" for the root itself).
  const candidates = [position, ...(isThreads ? [position === "_threads" ? "." : position.slice("_threads/".length)] : [])];
  const probe = git(["cat-file", "--batch-check"], 64 * 1024, [`${commit}^{commit}`, ...candidates.map(objectAt)].join("\n") + "\n");
  if (probe.error) return { status: "git_error", reason: probe.error.message };
  if (probe.status !== 0) {
    return { status: "git_error", reason: (probe.stderr ?? "").trim() || `git cat-file failed in ${checkoutPath}` };
  }
  const [commitLine, ...lines] = probe.stdout.split("\n");
  if (!/ commit \d+$/.test(commitLine ?? "")) {
    return { status: "pin_absent", reason: `Commit ${commit} is not in the checkout at ${checkoutPath}.` };
  }
  const found = new Map<string, { type: string; size: number }>();
  candidates.forEach((candidate, index) => {
    const match = / (blob|tree|commit) (\d+)$/.exec(lines[index] ?? "");
    if (match) found.set(candidate || ".", { type: match[1], size: Number(match[2]) });
  });
  const has = (candidate: string) => found.has(candidate || ".");
  const path = isThreads ? resolveThreadGitPath(position, has) : has(position) ? position : null;
  const object = path === null ? undefined : found.get(path || ".");
  if (path === null || !object || (object.type !== "blob" && object.type !== "tree")) {
    // A checkout made without some files' content still lists them: say that, not that the commit has no such file.
    const listed = git(["ls-tree", "-z", "--name-only", commit, "--", ...candidates.filter((c) => c && c !== ".").map((c) => `:(literal)${c}`)]);
    if (listed.status !== 0 || listed.stdout) {
      return { status: "git_error", reason: `${position} is in commit ${commit}, but the checkout at ${checkoutPath} was made without its content. Fetch it there with Git, then try again.` };
    }
    return { status: "missing_path", reason: `${position} is not in commit ${commit}.` };
  }

  if (object.type === "tree") {
    const listing = git(["ls-tree", "-z", objectAt(path)], 16 * 1024 * 1024);
    if (listing.status !== 0) return { status: "git_error", reason: (listing.stderr ?? "").trim() || "git ls-tree failed" };
    const entries: MapTreeEntry[] = [];
    for (const line of listing.stdout.split("\0")) {
      const match = /^\d+ (blob|tree|commit) [0-9a-f]+\t([\s\S]+)$/.exec(line);
      if (match) entries.push({ name: match[2], type: match[1] === "tree" ? "directory" : "file" });
    }
    return { status: "read", kind: "directory", entries, path: path || "." };
  }

  if (object.size > maxBytes) {
    return { status: "too_large", reason: `${position} is ${object.size} bytes; the read limit is ${maxBytes}.`, path };
  }
  const shown = git(["cat-file", "blob", objectAt(path)], maxBytes + 1);
  if (shown.status !== 0 || shown.error) {
    return { status: "git_error", reason: (shown.stderr ?? "").trim() || shown.error?.message || "git cat-file failed" };
  }
  return { status: "read", kind: "file", content: shown.stdout, path };
}

/** Git presence is a fact of the machine; probe it once per process, not per read. */
let gitUsable = false;

/**
 * This CLI's convenience, not protocol shape: other readers may supply other defaults, so an
 * address stored for later uses the identity form (`canonical`), never a default name.
 *
 * The names roots answer to when the Map gives them none: the hosted slug the local registry
 * holds for the identity, else the root's Agreement name as a token ("Agreement — Product" →
 * `product`). Read at the checkout's HEAD: a name is a local handle, not pinned content.
 */
export function defaultRootNames(located: readonly SpaceMapRootDrift[]): (string | undefined)[] {
  let spaces: SpacesMap = {};
  try {
    spaces = loadSpaces();
  } catch {
    // Without a registry, Agreement names still answer.
  }
  return located.map((root) => {
    if (root.rootNodeId) {
      for (const record of Object.values(spaces)) {
        if (!record || typeof record !== "object" || !isHostedSpaceRecord(record)) continue;
        if (record.root_node_id !== root.rootNodeId) continue;
        const slug = record.route_slug ?? record.slug;
        if (isMapRootName(slug)) return slug;
      }
    }
    if (!root.checkoutPath || !root.headSha) return undefined;
    const read = readCheckoutAt(root.checkoutPath, root.headSha, "_agent/agreement.md", 256 * 1024);
    if (read.status !== "read" || read.kind !== "file") return undefined;
    if (inspectFrontmatterSyntax(read.content).status !== "valid") return undefined;
    const name = parseFrontmatter(read.content)?.name;
    return typeof name === "string" ? nameToken(name) : undefined;
  });
}

function nameToken(name: string): string | undefined {
  const token = name
    .replace(/^\s*Agreement\s*[—–-]\s*/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "");
  return isMapRootName(token) ? token : undefined;
}

/** When a pinned commit was made, as Git records it (ISO 8601 with its zone); undefined when the checkout can't say. */
export function commitDate(checkoutPath: string, commit: string): string | undefined {
  if (!SHA.test(commit) || gitAvailability().state !== "usable") return undefined;
  const run = spawnSync(gitBinary(), ["-C", checkoutPath, "show", "-s", "--format=%cI", `${commit}^{commit}`], {
    encoding: "utf8",
    env: sanitizedGitEnvironment({ GIT_TERMINAL_PROMPT: "0", ...LOCAL_READ }),
  });
  const date = run.status === 0 ? run.stdout.trim() : "";
  return /^\d{4}-\d{2}-\d{2}T/.test(date) ? date : undefined;
}

/** What happened to a member read at its pin, against its checkout as it is now. */
export type MovedSince =
  | { state: "unchanged" }
  /** `history`: a commit between the pin and HEAD changed it. `disk`: the working tree differs from HEAD (an edit not saved to history, or a new file in a folder). */
  | { state: "moved"; history: boolean; disk: boolean; /** Lines added and removed in history, pin to HEAD; absent when only a binary file moved. */ lines?: { added: number; removed: number } }
  | { state: "unknown"; reason: string };

/** One member to compare: a caller's key, and the path inside the checkout its bytes were read from. */
export interface MovedSinceAsk {
  key: number;
  gitPath: string;
}

/**
 * Which members of one checkout changed since one pin: in history (the pin against HEAD) and on disk (HEAD against the
 * working tree, with files Git doesn't track yet under a folder member). Three Git calls per checkout, however many members;
 * nothing is written, and Git is asked not to take the index lock. A submodule counts by the commit it is at. A Map's Note
 * carries no content id or size for this: the pin and the checkout are enough (AX's hypothesis, Integrator's check, 2026-12-22).
 */
export function movedSincePin(checkoutPath: string, pin: string, asks: readonly MovedSinceAsk[]): Map<number, MovedSince> {
  const answer = new Map<number, MovedSince>();
  if (asks.length === 0) return answer;
  const unknown = (reason: string) => {
    for (const ask of asks) answer.set(ask.key, { state: "unknown", reason });
    return answer;
  };
  if (!SHA.test(pin)) return unknown(`${pin} is not a full commit id.`);
  const availability = gitAvailability();
  if (availability.state !== "usable") return unknown(availability.hint);
  const root = (path: string) => path === "" || path === ".";
  // Literal pathspecs: a position is a path, never a glob.
  const specs = [...new Set(asks.map((ask) => root(ask.gitPath) ? "." : `:(literal)${ask.gitPath}`))];
  let filters: OwnFilters;
  try {
    filters = ownFilters(sanitizedGitEnvironment({ GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", ...LOCAL_READ }), checkoutPath);
  } catch (error) {
    if (error instanceof GitError) return unknown(error.message);
    throw error;
  }
  const env = namedStepsOff(filters.env, checkoutPath);
  const names = (args: string[]): string[] | string => {
    const run = spawnSync(gitBinary(), ["-C", checkoutPath, ...READ_ONLY, ...args, "--", ...specs], {
      encoding: "utf8",
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (run.error) return run.error.message;
    if (run.status !== 0) return (run.stderr ?? "").trim() || `git ${args[0]} failed in ${checkoutPath}`;
    return run.stdout.split("\0").filter(Boolean);
  };
  // With --numstat the same diff names each file and counts its lines: `added<TAB>removed<TAB>path`, `-` for a binary file.
  const counted = names(["diff", "--numstat", "-z", "--no-renames", pin, "HEAD"]);
  if (typeof counted === "string") return unknown(`Git could not compare the pin with HEAD here: ${counted}`);
  const numstat = counted.flatMap((row) => {
    const match = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(row);
    return match ? [{ path: match[3]!, added: match[1] === "-" ? undefined : Number(match[1]), removed: match[2] === "-" ? undefined : Number(match[2]) }] : [];
  });
  const history = numstat.map((row) => row.path);
  // `diff` notes file times again in the index. With a filter off that would be from half a comparison, and a later commit
  // would leave the change out: there `status` answers, which writes nothing.
  const compared = names(filters.own
    ? ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=no", SUBMODULE_AT]
    : ["diff", "--name-only", "-z", "--no-renames", SUBMODULE_AT, "HEAD"]);
  if (typeof compared === "string") return unknown(`Git could not compare HEAD with the files on disk here: ${compared}`);
  const edited = filters.own ? compared.map((entry) => entry.slice(3)) : compared;
  const added = names(["ls-files", "--others", "--exclude-standard", "-z"]);
  if (typeof added === "string") return unknown(`Git could not list the new files here: ${added}`);
  // What is staged differs from HEAD in any case.
  const apart = new Set(filters.undetermined(compared.filter((entry) => entry.startsWith(" M")).map((entry) => entry.slice(3))));
  const disk = [...edited.filter((path) => !apart.has(path)), ...added];
  const under = (path: string, list: readonly string[]) => root(path) ? list.length > 0 : list.some((name) => name === path || name.startsWith(`${path}/`));
  for (const ask of asks) {
    const inHistory = under(ask.gitPath, history);
    const onDisk = under(ask.gitPath, disk);
    const rows = numstat.filter((row) => root(ask.gitPath) || row.path === ask.gitPath || row.path.startsWith(`${ask.gitPath}/`));
    if (!inHistory && !onDisk && under(ask.gitPath, [...apart])) {
      answer.set(ask.key, { state: "unknown", reason: "a filter of this repository's own settings applies to it, and a read doesn't run that" });
      continue;
    }
    const lines = rows.some((row) => row.added !== undefined) ? { added: rows.reduce((sum, row) => sum + (row.added ?? 0), 0), removed: rows.reduce((sum, row) => sum + (row.removed ?? 0), 0) } : undefined;
    answer.set(ask.key, inHistory || onDisk ? { state: "moved", history: inHistory, disk: onDisk, ...(inHistory && lines ? { lines } : {}) } : { state: "unchanged" });
  }
  return answer;
}

function addressReason(code: string, address: string): string {
  switch (code) {
    case "invalid_address_form":
      return `${JSON.stringify(address)} is not a Map address; use @<root_node_id>//<position>, @<name>//<position>, or //<position>.`;
    case "invalid_root_reference":
      return `${JSON.stringify(address)} names its root with neither a root identity nor a valid name.`;
    case "invalid_position":
      return `${JSON.stringify(address)} has a position that is not a canonical repository-relative path.`;
    case "root_not_in_map":
      return `${JSON.stringify(address)} names a root this Map does not pin.`;
    case "unknown_name":
      return `${JSON.stringify(address)} names no root of this Map, by declared name or default name.`;
    case "ambiguous_root":
      return `${JSON.stringify(address)} matches more than one pinned root; address it by the root's name in this Map.`;
    case "ambiguous_name":
      return `${JSON.stringify(address)} matches more than one root by name; name the roots in the Map or use @<root_node_id>//.`;
    case "self_unknown":
      return `${JSON.stringify(address)} names this reader's own root, but the working directory's checkout has no known identity.`;
    default:
      return `${JSON.stringify(address)} could not be resolved (${code}).`;
  }
}
