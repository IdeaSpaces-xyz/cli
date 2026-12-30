import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import type { GlobalFlags } from "../types.js";
import { GIT_INTEGRATION_TIMEOUT } from "./git-integration-timeout.js";

const { loadConfigMock, resolveSpaceBindingMock, originUrlMock, fetchContentTreeMock, fetchEntityMock } = vi.hoisted(() => ({
  loadConfigMock: vi.fn(),
  resolveSpaceBindingMock: vi.fn(),
  originUrlMock: vi.fn(),
  fetchContentTreeMock: vi.fn(),
  fetchEntityMock: vi.fn(),
}));

// Outside host mode, peekConfig is loadConfig.
vi.mock("../auth/credentials.js", () => ({ loadConfig: loadConfigMock, peekConfig: loadConfigMock, isHostAuth: () => false }));
vi.mock("../auth/resolve-space.js", () => ({ resolveSpaceBinding: resolveSpaceBindingMock }));
vi.mock("../auth/api.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../auth/api.js")>(),
  fetchContentTree: fetchContentTreeMock,
  fetchEntity: fetchEntityMock,
}));
vi.mock("../git.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../git.js")>(),
  originUrl: originUrlMock,
}));

const { mapCommand } = await import("../commands/map.js");

const ROOT_NODE_ID = "n_0123456789abcdef01234567";
const TARGET_NODE_ID = "n_abcdefabcdefabcdefabcdef";
const GLOBAL: GlobalFlags = { json: true, quiet: false, yes: false, help: false };

let root: string;
let remote: string;
let originalCwd: string;
let stdoutChunks: string[];
let stderrChunks: string[];
let originalOut: typeof process.stdout.write;
let originalErr: typeof process.stderr.write;

function git(args: string[], cwd = root): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

async function run(note = "notes/finding.md") {
  stdoutChunks = [];
  stderrChunks = [];
  const code = await mapCommand.run(
    ["select", note],
    {
      hostname: "example.com",
      "note-depth": "surface",
      "note-name": "Why this Note",
      "entity-summary": "The company in question",
    },
    GLOBAL,
  );
  const stdout = stdoutChunks.join("");
  return { code, stdout, stderr: stderrChunks.join(""), data: stdout ? JSON.parse(stdout) : null };
}

beforeEach(() => {
  originalCwd = process.cwd();
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "is-cli-map-select-")));
  remote = realpathSync.native(mkdtempSync(join(tmpdir(), "is-cli-map-select-remote-")));
  git(["init", "-q", "--bare", remote], "/");
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "map@example.com"]);
  git(["config", "user.name", "Map Selection Test"]);
  mkdirSync(join(root, "notes"));
  writeFileSync(
    join(root, "notes", "finding.md"),
    "---\nname: Finding\nsummary: Observed at the selected pin.\n---\n# Finding\n\nExact body.\n",
  );
  git(["add", "."]);
  git(["commit", "-q", "-m", "seed"]);
  git(["remote", "add", "origin", remote]);
  git(["push", "-q", "-u", "origin", "main"]);
  process.chdir(root);

  loadConfigMock.mockReset().mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
  resolveSpaceBindingMock.mockReset().mockResolvedValue({ rootNodeId: ROOT_NODE_ID, via: "origin" });
  originUrlMock.mockReset().mockReturnValue(`https://git.example.test/repos/${ROOT_NODE_ID}.git`);
  fetchContentTreeMock.mockReset().mockResolvedValue({
    kind: "content_tree",
    target_node_id: ROOT_NODE_ID,
    target_type: "repo",
    root_node_id: ROOT_NODE_ID,
    hosted_history_available: true,
    path: "notes",
    node_id: null,
    name: "Notes",
    summary: null,
    children: [{
      name: "finding.md",
      type: "file",
      path: "notes/finding.md",
      node_id: TARGET_NODE_ID,
      node_type: "note",
      name_display: "Finding",
      summary: "Observed at the selected pin.",
    }],
  });
  fetchEntityMock.mockReset().mockResolvedValue({
    node_id: "n_111111111111111111111111",
    entity_type: "hostname",
    entity_key: "example.com",
    name: "Example",
    summary: "Current entity summary.",
    content: "",
  });

  originalOut = process.stdout.write.bind(process.stdout);
  originalErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  }) as typeof process.stderr.write;
});

afterEach(() => {
  process.stdout.write = originalOut;
  process.stderr.write = originalErr;
  process.chdir(originalCwd);
  rmSync(root, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("ideaspaces map select", { timeout: GIT_INTEGRATION_TIMEOUT }, () => {
  it("builds the fixed Note plus hostname selection without local bindings", async () => {
    const result = await run();

    expect(result.code, result.stderr).toBe(0);
    expect(result.data).toEqual({

        roots: [{
          repo: `https://example.test/repos/${ROOT_NODE_ID}`,
          root_node_id: ROOT_NODE_ID,
          sha: git(["rev-parse", "HEAD"]),
        }],
        members: [
          {
            root: 0,
            position: "notes/finding.md",
            depth: "surface",
            name: "Why this Note",
            disclosure: { name: "Finding", summary: "Observed at the selected pin." },
          },
          {
            address: "hostname:example.com",
            depth: "summary",
            summary: "The company in question",
            disclosure: { name: "Example", summary: "Current entity summary." },
          },
        ],
    });
    expect(result.stdout).not.toContain(root);
    expect(JSON.stringify(result.data)).not.toContain("local_path");
  });

  it("refuses dirty, local-only, and unpublished selected content", async () => {
    writeFileSync(join(root, "notes", "finding.md"), "changed outside HEAD\n");
    let result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("differs from HEAD");
    expect(fetchContentTreeMock).not.toHaveBeenCalled();

    git(["restore", "notes/finding.md"]);
    writeFileSync(join(root, "notes", "local.md"), "# Local\n");
    result = await run("notes/local.md");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("local-only");

    resolveSpaceBindingMock.mockResolvedValue({ failure: "unpublished" });
    result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Publish it before");

    resolveSpaceBindingMock.mockResolvedValue({ failure: "identity-entrypoint-conflict" });
    result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Agreement and Foundation declare different root identities");
  });

  it("refuses a clean commit that is absent from the remote branch", async () => {
    writeFileSync(join(root, "notes", "finding.md"), "---\nname: Later\nsummary: Not pushed.\n---\n# Later\n");
    git(["add", "notes/finding.md"]);
    git(["commit", "-q", "-m", "local only commit"]);

    const result = await run();

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("not published at origin/main");
    expect(fetchContentTreeMock).not.toHaveBeenCalled();
  });

  it("requires exact hosted history and indexed path resolution", async () => {
    fetchContentTreeMock.mockResolvedValue({
      root_node_id: ROOT_NODE_ID,
      hosted_history_available: false,
      children: [],
    });
    let result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Hosted history is not available");

    fetchContentTreeMock.mockResolvedValue({
      root_node_id: ROOT_NODE_ID,
      hosted_history_available: true,
      children: [],
    });
    result = await run();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("absent or ambiguous in the hosted index");
  });

  it("builds a single Note selection without requiring --hostname", async () => {
    stdoutChunks = [];
    stderrChunks = [];
    const code = await mapCommand.run(
      ["select", "notes/finding.md"],
      {
        "note-depth": "summary",
      },
      GLOBAL,
    );
    expect(code).toBe(0);
    expect(fetchContentTreeMock).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), ROOT_NODE_ID, "notes", { timeoutMs: 15_000 });
    const data = JSON.parse(stdoutChunks.join(""));
    expect(data).toEqual({

        roots: [{
          repo: `https://example.test/repos/${ROOT_NODE_ID}`,
          root_node_id: ROOT_NODE_ID,
          sha: git(["rev-parse", "HEAD"]),
        }],
        members: [
          {
            root: 0,
            position: "notes/finding.md",
            depth: "summary",
            disclosure: { name: "Finding", summary: "Observed at the selected pin." },
          },
        ],
    });
  });

  // Real commits, a push to a bare remote and live-root pinning took 8.9s on Windows CI.
  // This measured case motivates the real-Git group's budget, not a runtime deadline.
  it("pins an unpinned Space Map root from its live checkout when selecting a moment", async () => {
    mkdirSync(join(root, "_agent"));
    writeFileSync(join(root, "_agent", "agreement.md"), `---\nname: Space\nroot_node_id: ${ROOT_NODE_ID}\n---\n# Space\n`);
    git(["add", "_agent/agreement.md"]);
    git(["commit", "-q", "-m", "declare root identity"]);
    writeFileSync(
      join(root, "notes", "space.map.md"),
      `---
name: Space Map
summary: Curated space map note
map:
  roots:
    - root_node_id: ${ROOT_NODE_ID}
  members:
    - root: 0
      position: notes/finding.md
      depth: summary
      disclosure:
        name: Finding
        summary: Observed at the selected pin.
---
# Space Map
`,
    );
    git(["add", "notes/space.map.md"]);
    git(["commit", "-q", "-m", "add space map"]);
    git(["push", "-q", "origin", "main"]);
    const pinnedSha = git(["rev-parse", "HEAD"]);

    fetchContentTreeMock.mockResolvedValue({
      kind: "content_tree",
      target_node_id: ROOT_NODE_ID,
      target_type: "repo",
      root_node_id: ROOT_NODE_ID,
      hosted_history_available: true,
      path: "notes",
      node_id: null,
      name: "Notes",
      summary: null,
      children: [
        {
          name: "finding.md",
          type: "file",
          path: "notes/finding.md",
          node_id: TARGET_NODE_ID,
          node_type: "note",
          name_display: "Finding",
          summary: "Observed at the selected pin.",
        },
        {
          name: "space.map.md",
          type: "file",
          path: "notes/space.map.md",
          node_id: "n_112233445566778899aabbcc",
          node_type: "note",
          name_display: "Space Map",
          summary: "Curated space map note",
        },
      ],
    });

    stdoutChunks = [];
    stderrChunks = [];
    const code = await mapCommand.run(["select", "notes/space.map.md"], {}, GLOBAL);
    expect(code).toBe(0);
    expect(fetchContentTreeMock).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), ROOT_NODE_ID, "notes", { timeoutMs: 15_000 });
    const data = JSON.parse(stdoutChunks.join(""));
    expect(data).not.toHaveProperty("target_node_id");
    expect(data.roots).toEqual([
      {
        repo: `https://example.test/repos/${ROOT_NODE_ID}`,
        root_node_id: ROOT_NODE_ID,
        sha: pinnedSha,
      },
    ]);
    expect(data.members).toEqual([
      {
        root: 0,
        position: "notes/finding.md",
        depth: "summary",
        disclosure: { name: "Finding", summary: "Observed at the selected pin." },
      },
    ]);
  });

  it("refuses to pin a foreign root with no identified local checkout", async () => {
    writeFileSync(join(root, "notes", "links.map.md"), `---\nname: Links\nmap:\n  roots:\n    - root_node_id: n_aaaaaaaaaaaaaaaaaaaaaaaa\n  members:\n    - root: 0\n      position: README.md\n---\n# Links\n`);
    git(["add", "notes/links.map.md"]); git(["commit", "-q", "-m", "map foreign root"]);
    git(["push", "-q", "origin", "main"]);
    stdoutChunks = []; stderrChunks = [];
    expect(await mapCommand.run(["select", "notes/links.map.md"], {}, GLOBAL)).toBe(1);
    expect(stderrChunks.join("")).toContain("no reachable local HEAD to pin for sending");
    expect(fetchContentTreeMock).not.toHaveBeenCalled();
  });

  it("builds a selection from a repository root directory", async () => {
    fetchContentTreeMock.mockResolvedValue({
      kind: "content_tree",
      target_node_id: ROOT_NODE_ID,
      target_type: "repo",
      root_node_id: ROOT_NODE_ID,
      hosted_history_available: true,
      path: "",
      node_id: null,
      name: "Root",
      summary: null,
      children: [
        {
          name: "finding.md",
          type: "file",
          path: "notes/finding.md",
          node_id: TARGET_NODE_ID,
          node_type: "note",
          name_display: "Finding",
          summary: "Observed at the selected pin.",
        },
      ],
    });

    stdoutChunks = [];
    stderrChunks = [];
    const code = await mapCommand.run(["select", "."], { "note-depth": "summary" }, GLOBAL);
    expect(code).toBe(0);
    expect(fetchContentTreeMock).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), ROOT_NODE_ID, "", { timeoutMs: 15_000 });
    const data = JSON.parse(stdoutChunks.join(""));
    expect(data).not.toHaveProperty("target_node_id");
    expect(data.roots).toEqual([
      {
        repo: `https://example.test/repos/${ROOT_NODE_ID}`,
        root_node_id: ROOT_NODE_ID,
        sha: git(["rev-parse", "HEAD"]),
      },
    ]);
    expect(data.members).toEqual([
      {
        root: 0,
        position: "notes/finding.md",
        depth: "summary",
        disclosure: { name: "Finding", summary: "Observed at the selected pin." },
      },
    ]);
  });

  it("accepts --about <node_id> to explicitly override the target Node", async () => {
    stdoutChunks = [];
    stderrChunks = [];
    const explicitTarget = "n_9876543210fedcba98765432";
    const code = await mapCommand.run(
      ["select", "notes/finding.md"],
      {
        about: explicitTarget,
      },
      GLOBAL,
    );
    expect(code).toBe(0);
    const data = JSON.parse(stdoutChunks.join(""));
    expect(data).not.toHaveProperty("target_node_id");
  });
  it("does not synthesize address disclosure from curated labels", async () => {
    writeFileSync(join(root, "notes/address.map.md"), `---\nname: Address Map\nmap:\n  roots: []\n  members:\n    - address: https://example.org\n      name: Curated label\n      depth: summary\n---\n# Map\n`);
    git(["add", "notes/address.map.md"]); git(["commit", "-qm", "map without observed disclosure"]); git(["push", "-q", "origin", "main"]);
    const result = await run("notes/address.map.md");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("needs authored disclosure");
  });
  it("does not hide a missing pinned post behind a fabricated disclosure", async () => {
    writeFileSync(join(root, "notes/missing.map.md"), `---\nname: Missing Map\nmap:\n  roots:\n    - root_node_id: ${ROOT_NODE_ID}\n  members:\n    - root: 0\n      position: absent.md\n      name: Curated label\n      depth: summary\n---\n# Map\n`);
    git(["add", "notes/missing.map.md"]); git(["commit", "-qm", "map missing pin content"]); git(["push", "-q", "origin", "main"]);
    const result = await run("notes/missing.map.md");
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("Cannot read disclosure");
  });
  // The filter needs a shell with `sed`.
  it.skipIf(process.platform === "win32").each([
    { place: "a folder", what: "The selected repository" },
    { place: "a Note", what: "The selected Note" },
    { place: "a Map's other root", what: "Map root 0 (n_aaaaaaaaaaaaaaaaaaaaaaaa)" },
  ])("where a filter keeps it from telling, says the ways out and that both can run the filter: $place", async ({ place, what }) => {
    const other = place === "a Map's other root";
    const where = other ? join(root, "other") : root;
    const target = place === "a folder" ? root : other ? "notes/other.map.md" : "notes/finding.md";
    const file = join(where, other ? "README.md" : "notes/finding.md");
    if (other) {
      originUrlMock.mockImplementation((dir: string) => `https://git.example.test/repos/${dir === where ? "n_aaaaaaaaaaaaaaaaaaaaaaaa" : ROOT_NODE_ID}.git`);
      mkdirSync(join(where, "_agent"), { recursive: true });
      writeFileSync(join(where, "_agent", "agreement.md"), "---\nname: Other\nroot_node_id: n_aaaaaaaaaaaaaaaaaaaaaaaa\n---\n# Other\n");
      git(["init", "-q", "-b", "main"], where); git(["config", "user.email", "map@example.com"], where); git(["config", "user.name", "Map Selection Test"], where);
      writeFileSync(join(root, "notes", "other.map.md"), "---\nname: Links\nmap:\n  roots:\n    - root_node_id: n_aaaaaaaaaaaaaaaaaaaaaaaa\n  members:\n    - root: 0\n      position: README.md\n---\n# Links\n");
      git(["add", "notes/other.map.md"]); git(["commit", "-q", "-m", "map another root"]);
    }
    // The filter keeps the file in another form than it has on disk.
    git(["config", "filter.own.clean", "sed s/Exact/Kept/"], where);
    writeFileSync(join(where, ".git", "info", "attributes"), "*.md filter=own\n");
    let days = 9;
    const dated = () => { const at = new Date(Date.now() - 86_400_000 * days--); utimesSync(file, at, at); };
    const commit = () => { git(["add", "--", file], where); if (other) git(["add", "_agent"], where); git(["commit", "-q", "-m", "changed"], where); if (!other) git(["push", "-q", "origin", "main"], where); };
    if (!other) appendFileSync(file, "Another line.\n"); else writeFileSync(file, "Exact body.\n");
    dated(); commit(); git(["push", "-q", "origin", "main"]);
    const line = `${what} may differ from HEAD: a filter of this repository's own settings applies and isn't run here. If the person trusts this folder, commit what changed or run \`git status\` there, then retry. Both can run that filter.`;
    expect((await run(target)).stderr).not.toContain("isn't run here");

    appendFileSync(file, "Exact words.\n"); dated();
    expect((await run(target)).stderr).toContain(line);
    commit();
    expect((await run(target)).stderr).not.toContain("isn't run here");

    dated();
    expect((await run(target)).stderr).toContain(line);
    git(["status"], where);
    expect((await run(target)).stderr).not.toContain("isn't run here");
  });
  // Neither a commit nor `git status` changes what a setting is named.
  it.skipIf(process.platform === "win32").each(["C", "en_US.UTF-8"].flatMap((language) => ["a folder", "a Note", "a Map's other root"].map((place) => ({ language, place }))))(
    "where a filter's own name can't be read, says that and no way out: $place, $language", async ({ language, place }) => {
      const other = place === "a Map's other root";
      const where = other ? join(root, "other") : root;
      const target = place === "a folder" ? root : other ? "notes/other.map.md" : "notes/finding.md";
      if (other) {
        originUrlMock.mockImplementation((dir: string) => `https://git.example.test/repos/${dir === where ? "n_aaaaaaaaaaaaaaaaaaaaaaaa" : ROOT_NODE_ID}.git`);
        mkdirSync(join(where, "_agent"), { recursive: true });
        writeFileSync(join(where, "_agent", "agreement.md"), "---\nname: Other\nroot_node_id: n_aaaaaaaaaaaaaaaaaaaaaaaa\n---\n# Other\n");
        git(["init", "-q", "-b", "main"], where); git(["config", "user.email", "map@example.com"], where); git(["config", "user.name", "Map Selection Test"], where);
        git(["add", "."], where); git(["commit", "-q", "-m", "other"], where);
        writeFileSync(join(root, "notes", "other.map.md"), "---\nname: Links\nmap:\n  roots:\n    - root_node_id: n_aaaaaaaaaaaaaaaaaaaaaaaa\n  members:\n    - root: 0\n      position: _agent/agreement.md\n---\n# Links\n");
        git(["add", "notes/other.map.md"]); git(["commit", "-q", "-m", "map another root"]); git(["push", "-q", "origin", "main"]);
      }
      appendFileSync(join(where, ".git", "config"), Buffer.concat([Buffer.from('[filter "o'), Buffer.from([0xff]), Buffer.from('n"]\n\tclean = cat\n')]));
      vi.stubEnv("LC_ALL", language);
      try {
        const { code, stderr } = await run(target);
        expect(code).toBe(1);
        expect(stderr).toContain("name a filter whose name isn't UTF-8, so whether files changed can't be read here");
        if (place !== "a Note") expect(stderr).toContain(`${other ? "Map root 0 (n_aaaaaaaaaaaaaaaaaaaaaaaa)" : "The selected repository"} may differ from HEAD: `);
        expect(stderr).not.toContain("retry");
      } finally { vi.unstubAllEnvs(); }
    });
});
