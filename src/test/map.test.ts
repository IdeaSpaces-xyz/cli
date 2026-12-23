import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAP_DEPTHS, parseMap } from "@ideaspaces/protocol";
import { loadConfig } from "../auth/credentials.js";
import { loadSpaces } from "../auth/spaces.js";
import { parseArgs } from "../argv.js";
import { mapCommand } from "../commands/map.js";
import { loadMapOrientation } from "../local/map-orientation.js";
import type { GlobalFlags } from "../types.js";

vi.mock("../auth/credentials.js", async (importOriginal) => {
  const loadConfig = vi.fn(() => null);
  // Outside host mode, peekConfig is loadConfig; a test that sets one sets both.
  return { ...(await importOriginal<typeof import("../auth/credentials.js")>()), loadConfig, peekConfig: () => loadConfig() };
});
vi.mock("../auth/spaces.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/spaces.js")>()),
  loadSpaces: vi.fn(() => ({})),
}));

const JSON_FLAGS: GlobalFlags = {
  json: true,
  quiet: true,
  yes: false,
  help: false,
};

let root: string;
let originalCwd: string;
const originalHome = process.env.HOME;
const ROOT_NODE_ID = "n_0123456789abcdef01234567";

function git(args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

async function runMap(
  args: string[],
  flags: Record<string, string | boolean> = {},
  global: GlobalFlags = JSON_FLAGS,
): Promise<{ exit: number; data: any; stdout: string; stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const originalOut = process.stdout.write.bind(process.stdout);
  const originalErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  let exit: number;
  try {
    exit = await mapCommand.run(args, flags, global);
  } finally {
    process.stdout.write = originalOut;
    process.stderr.write = originalErr;
  }
  const out = stdout.join("");
  return {
    exit,
    data: global.json && out ? JSON.parse(out) : null,
    stdout: out,
    stderr: stderr.join(""),
  };
}

beforeEach(async () => {
  root = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-derived-map-")));
  // Fake root ids must never bind to the person's local registry under real HOME.
  process.env.HOME = root;
  originalCwd = process.cwd();
  process.chdir(root);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "map@example.com"]);
  git(["config", "user.name", "Map Test"]);
  git(["remote", "add", "origin", `https://git.ideaspaces.xyz/repos/${ROOT_NODE_ID}.git`]);
  vi.mocked(loadConfig).mockReturnValue(null);
  vi.mocked(loadSpaces).mockReturnValue({});
});

afterEach(async () => {
  process.chdir(originalCwd);
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  await rm(root, { recursive: true, force: true });
});

async function writeDeepTree(): Promise<void> {
  const deep = join(root, "alpha", "bravo", "charlie", "delta", "echo");
  await fs.mkdir(deep, { recursive: true });
  await fs.writeFile(
    join(root, "README.md"),
    "---\nname: Research\nsummary: Repository surface.\n---\n# Research\n",
  );
  await fs.writeFile(
    join(root, "alpha", "README.md"),
    "---\nname: Alpha\nsummary: Alpha branch.\n---\n# Alpha\n",
  );
  await fs.writeFile(
    join(deep, "finding.md"),
    "---\nname: Finding\nsummary: Deep finding.\n---\n# Finding\n",
  );
  await fs.mkdir(join(root, "_assets"), { recursive: true });
  await fs.writeFile(join(root, "_assets", "hidden.md"), "# Hidden\n");
}

describe("ideaspaces map", () => {
  it("returns a complete contract-free Map in the protocol rung vocabulary", async () => {
    await writeDeepTree();
    git(["add", "."]);
    git(["commit", "-q", "-m", "seed"]);
    const head = git(["rev-parse", "HEAD"]);

    const result = await runMap(["."], { depth: "full" });

    expect(result.exit, result.stderr).toBe(0);
    expect(result.data).toMatchObject({
      kind: "derived-map",
      source: "local-working-tree",
      depth: "full",
      complete: true,
      portable: true,
      dirty: false,
      total_markdown_files: 3,
      omitted_entries: 0,
      projection: {
        root: {
          local_path: root,
          repo: `https://ideaspaces.xyz/repos/${ROOT_NODE_ID}`,
          sha: head,
        },
      },
      map: {
        roots: [
          {
            repo: `https://ideaspaces.xyz/repos/${ROOT_NODE_ID}`,
            root_node_id: ROOT_NODE_ID,
            sha: head,
          },
        ],
      },
    });
    expect(parseMap(result.data.map).status).toBe("valid");
    expect(result.data.map.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          root: 0,
          position: "alpha",
          depth: "summary",
          disclosure: { name: "alpha", summary: "Alpha branch." },
        }),
        expect.objectContaining({
          root: 0,
          position: "alpha/bravo/charlie/delta/echo/finding.md",
          depth: "summary",
          disclosure: { name: "finding.md", summary: "Deep finding." },
        }),
        expect.objectContaining({
          root: 0,
          position: "README.md",
          depth: "summary",
          disclosure: { name: "README.md", summary: "Repository surface." },
        }),
      ]),
    );
    expect(
      result.data.map.members.every((member: { depth: string }) =>
        (MAP_DEPTHS as readonly string[]).includes(member.depth),
      ),
    ).toBe(true);
    expect(result.data.map.members.some((member: { position: string }) =>
      member.position.includes("_assets"),
    )).toBe(false);
  });

  it("gives a foreign remote no repo address and calls it non-portable", async () => {
    git(["remote", "set-url", "origin", "https://GitHub.com/Acme/Research.git"]);
    await writeDeepTree();
    git(["add", "."]);
    git(["commit", "-q", "-m", "seed"]);

    const result = await runMap(["."], { depth: "full" });

    expect(result.exit, result.stderr).toBe(0);
    expect(result.data.portable).toBe(false);
    expect(result.data).not.toHaveProperty("map");
    expect(result.data.projection.root).toMatchObject({
      local_path: root,
      sha: expect.stringMatching(/^[0-9a-f]{40}$/),
    });
    expect(result.data.projection.root).not.toHaveProperty("repo");
    expect(result.data.projection.root).not.toHaveProperty("root_node_id");
    // No stable identity means no portable block — never a malformed Map that
    // another consumer could mistake for an exportable selection.
    expect(result.data.projection.members.length).toBeGreaterThan(0);
  });

  it("emits a root-node-id-only Map for a clean identified local repository", async () => {
    git(["remote", "set-url", "origin", "https://GitHub.com/Acme/Research.git"]);
    await writeDeepTree();
    await fs.mkdir(join(root, "_agent"), { recursive: true });
    await fs.writeFile(
      join(root, "_agent", "agreement.md"),
      `---\nroot_node_id: ${ROOT_NODE_ID}\n---\n# Agreement\n`,
    );
    git(["add", "."]);
    git(["commit", "-q", "-m", "seed"]);

    const result = await runMap(["."], { depth: "full" });

    expect(result.exit, result.stderr).toBe(0);
    expect(result.data.portable).toBe(true);
    expect(result.data.map.roots[0]).toMatchObject({ root_node_id: ROOT_NODE_ID });
    expect(result.data.map.roots[0]).not.toHaveProperty("repo");
    expect(parseMap(result.data.map).status).toBe("valid");
  });

  it("recognizes a hosted origin on the session's own deployment", async () => {
    vi.mocked(loadConfig).mockReturnValue({ apiUrl: "https://api.self.hosted", apiKey: "k" });
    git(["remote", "set-url", "origin", `https://git.self.hosted/repos/${ROOT_NODE_ID}.git`]);
    await writeDeepTree();
    git(["add", "."]);
    git(["commit", "-q", "-m", "seed"]);

    const result = await runMap(["."], { depth: "full" });

    expect(result.exit, result.stderr).toBe(0);
    expect(result.data.portable).toBe(true);
    expect(result.data.map.roots[0].repo).toBe(`https://self.hosted/repos/${ROOT_NODE_ID}`);
  });

  it("keeps bounded depth bounded and labels ignored local Content non-portable", async () => {
    await writeDeepTree();
    await fs.writeFile(join(root, ".gitignore"), "new.md\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "seed"]);

    const bounded = await runMap(["."], { depth: "4" });
    expect(bounded.exit, bounded.stderr).toBe(0);
    expect(bounded.data.depth).toBe(4);
    expect(bounded.data.complete).toBe(false);
    expect(bounded.data.map.members.some((member: { position: string }) =>
      member.position.includes("echo"),
    )).toBe(false);

    await fs.writeFile(join(root, "new.md"), "# New working-tree Note\n");
    const dirty = await runMap(["."], { depth: "full" });
    expect(dirty.data).toMatchObject({
      dirty: true,
      portable: false,
      complete: true,
      local_only_paths: ["new.md"],
    });
    expect(dirty.data).not.toHaveProperty("map");
    expect(dirty.data.projection.members.map((entry: { member: { position: string } }) => entry.member)).toEqual(
      expect.arrayContaining([expect.objectContaining({ position: "new.md", depth: "name" })]),
    );
    expect(JSON.stringify(dirty.data.projection.members.map((entry: { member: unknown }) => entry.member))).not.toContain(root);
  });

  it.skipIf(process.platform === "win32")(
    "omits the portable block and surfaces strict member-validation issues",
    async () => {
      await fs.writeFile(join(root, "bad\\name.md"), "# Backslash name\n");
      git(["add", "."]);
      git(["commit", "-q", "-m", "seed"]);

      const result = await runMap(["."], { depth: "full" });
      expect(result.exit, result.stderr).toBe(0);
      expect(result.data.portable).toBe(false);
      expect(result.data).not.toHaveProperty("map");
      expect(result.data.map_issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: "invalid_position" }),
        ]),
      );

      const human = await runMap(
        ["."],
        { depth: "full" },
        { ...JSON_FLAGS, json: false, quiet: false },
      );
      expect(human.exit).toBe(0);
      expect(human.stdout).toContain(
        "portable Map validation failed (run with --json for map_issues)",
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails rather than calling unreadable territory complete",
    async () => {
      const locked = join(root, "locked");
      await fs.mkdir(locked);
      await fs.writeFile(join(locked, "hidden.md"), "# Hidden\n");
      git(["add", "."]);
      git(["commit", "-q", "-m", "seed"]);
      await fs.chmod(locked, 0o000);
      try {
        const result = await runMap(["."], { depth: "full" });
        expect(result.exit).toBe(1);
        expect(result.stderr).toContain("Could not derive Map: Cannot count Content tree directory");
        expect(result.stdout).toBe("");
      } finally {
        await fs.chmod(locked, 0o700);
      }
    },
  );

  it("rejects invalid depth, non-roots, and non-repositories before walking", async () => {
    await fs.mkdir(join(root, "sub"));

    const invalidDepth = await runMap(["."], { depth: "5" });
    expect(invalidDepth.exit).toBe(1);
    expect(invalidDepth.stderr).toContain("Map depth must be 1, 2, 3, 4, or full");

    const nested = await runMap(["sub"], { depth: "full" });
    expect(nested.exit).toBe(1);
    expect(nested.stderr).toContain("is inside a repo");

    const outside = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-not-repo-")));
    try {
      const notRepo = await runMap([outside], { depth: "full" });
      expect(notRepo.exit).toBe(1);
      expect(notRepo.stderr).toContain("keeps its own history");
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  describe("curated Space Map (*.map.md)", () => {
    it("recognises a *.map.md at the position, loads it, and reports drift per root", async () => {
      // Create child repos
      const child1 = join(root, "child-pinned");
      await fs.mkdir(child1);
      const r1 = spawnSync("git", ["init", "-q", "-b", "main"], { cwd: child1 });
      spawnSync("git", ["config", "user.email", "c1@e.com"], { cwd: child1 });
      spawnSync("git", ["config", "user.name", "C1"], { cwd: child1 });
      await fs.mkdir(join(child1, "_agent"), { recursive: true });
      await fs.writeFile(
        join(child1, "_agent", "agreement.md"),
        "---\nroot_node_id: n_111111111111111111111111\n---\n# Agreement\n",
      );
      spawnSync("git", ["add", "."], { cwd: child1 });
      spawnSync("git", ["commit", "-q", "-m", "child1 seed"], { cwd: child1 });
      const child1Head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: child1, encoding: "utf8" }).stdout.trim();

      const child2 = join(root, "child-moved");
      await fs.mkdir(child2);
      spawnSync("git", ["init", "-q", "-b", "main"], { cwd: child2 });
      spawnSync("git", ["config", "user.email", "c2@e.com"], { cwd: child2 });
      spawnSync("git", ["config", "user.name", "C2"], { cwd: child2 });
      await fs.mkdir(join(child2, "_agent"), { recursive: true });
      await fs.writeFile(
        join(child2, "_agent", "agreement.md"),
        "---\nroot_node_id: n_222222222222222222222222\n---\n# Agreement\n",
      );
      spawnSync("git", ["add", "."], { cwd: child2 });
      spawnSync("git", ["commit", "-q", "-m", "child2 seed"], { cwd: child2 });
      const oldSha = spawnSync("git", ["rev-parse", "HEAD"], { cwd: child2, encoding: "utf8" }).stdout.trim();
      await fs.writeFile(join(child2, "note.md"), "# Updated\n");
      spawnSync("git", ["add", "."], { cwd: child2 });
      spawnSync("git", ["commit", "-q", "-m", "child2 advance"], { cwd: child2 });
      const child2Head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: child2, encoding: "utf8" }).stdout.trim();

      const homeMapContent = `---
name: Home
summary: The Space.
map:
  roots:
    - root_node_id: n_111111111111111111111111
      sha: "${child1Head}"
    - root_node_id: n_222222222222222222222222
      sha: "${oldSha}"
    - root_node_id: n_333333333333333333333333
      sha: "3333333333333333333333333333333333333333"
  members:
    - root: 0
      position: README.md
      depth: summary
      summary: Child 1
---

# Home Map
`;
      await fs.writeFile(join(root, "home.map.md"), homeMapContent);

      const jsonRes = await runMap(["."]);
      expect(jsonRes.exit).toBe(0);
      expect(jsonRes.data).toMatchObject({
        kind: "space-map",
        file: "home.map.md",
        name: "Home",
        summary: "The Space.",
        roots: [
          {
            root_index: 0,
            root_node_id: "n_111111111111111111111111",
            status: "pinned",
            drift: false,
            sha: child1Head,
            head_sha: child1Head,
          },
          {
            root_index: 1,
            root_node_id: "n_222222222222222222222222",
            status: "moved",
            drift: true,
            sha: oldSha,
            head_sha: child2Head,
          },
          {
            root_index: 2,
            root_node_id: "n_333333333333333333333333",
            status: "unresolved",
            drift: false,
          },
        ],
      });

      const humanRes = await runMap(["."], {}, { ...JSON_FLAGS, json: false, quiet: false });
      expect(humanRes.exit).toBe(0);
      expect(humanRes.stdout).toContain("Space Map (home.map.md)");
      expect(humanRes.stdout).toContain("[pinned] n_111111111111111111111111");
      expect(humanRes.stdout).toContain(`[moved] n_222222222222222222222222 @ ${oldSha} (now: ${child2Head})`);
      expect(humanRes.stdout).toContain("[unresolved] n_333333333333333333333333");
    });

    it("does not mistake a shared Agreement reference for a child's root identity", async () => {
      const child = join(root, "unminted-child");
      await fs.mkdir(join(child, "_agent"), { recursive: true });
      spawnSync("git", ["init", "-q", "-b", "main"], { cwd: child });
      spawnSync("git", ["config", "user.email", "child@example.com"], { cwd: child });
      spawnSync("git", ["config", "user.name", "Child"], { cwd: child });
      await fs.writeFile(join(child, "_agent", "agreement.md"),
        "---\nname: Agreement\nagreement: knowledge:repo:n_f1511280efecd7fcff155152\n---\n# Child\n");
      spawnSync("git", ["add", "."], { cwd: child });
      spawnSync("git", ["commit", "-q", "-m", "child"], { cwd: child });
      await fs.writeFile(join(root, "home.map.md"), `---
name: Home
map:
  roots:
    - root_node_id: n_f1511280efecd7fcff155152
      sha: "${"0".repeat(40)}"
  members: []
---
# Home
`);

      const result = await runMap(["."]);
      expect(result.exit, result.stderr).toBe(0);
      expect(result.data.roots[0]).toMatchObject({ status: "unresolved", head_sha: null, checkout_path: null });
    });

    it("does not trust a foreign repo URL as a local checkout identity", async () => {
      const child = join(root, "child");
      await fs.mkdir(join(child, "_agent"), { recursive: true });
      spawnSync("git", ["init", "-q", "-b", "main"], { cwd: child });
      spawnSync("git", ["config", "user.email", "child@example.com"], { cwd: child });
      spawnSync("git", ["config", "user.name", "Child"], { cwd: child });
      await fs.writeFile(join(child, "_agent", "agreement.md"),
        "---\nroot_node_id: n_111111111111111111111111\n---\n# Child\n");
      spawnSync("git", ["add", "."], { cwd: child });
      spawnSync("git", ["commit", "-q", "-m", "child"], { cwd: child });
      await fs.writeFile(join(root, "home.map.md"), `---
name: Home
map:
  roots:
    - repo: https://evil.example/repos/n_111111111111111111111111
      sha: "${"1".repeat(40)}"
  members: []
---
# Home
`);
      const result = await runMap(["."]);
      expect(result.exit, result.stderr).toBe(0);
      expect(result.data.roots[0]).toMatchObject({ status: "unresolved", checkout_path: null });
    });

    it("does not resolve a root to a fork that only names it as source lineage", async () => {
      await fs.mkdir(join(root, "fork"));
      vi.mocked(loadSpaces).mockReturnValue({
        [join(root, "fork")]: {
          kind: "unpublished_fork",
          root_node_id: "n_222222222222222222222222",
          source_root_node_id: "n_111111111111111111111111",
          source_head: "1".repeat(40),
          source_baseline_initialized: true,
          name: "Fork",
        },
      });
      await fs.writeFile(join(root, "home.map.md"), `---
name: Home
map:
  roots:
    - root_node_id: n_111111111111111111111111
      sha: "${"1".repeat(40)}"
  members: []
---
# Home
`);
      const result = await runMap(["."]);
      expect(result.exit, result.stderr).toBe(0);
      expect(result.data.roots[0]).toMatchObject({ status: "unresolved", checkout_path: null });
    });

    it("keeps the curated Map when a registered child has an unborn HEAD", async () => {
      const child = join(root, "unborn-child");
      await fs.mkdir(child);
      spawnSync("git", ["init", "-q", "-b", "main"], { cwd: child });
      vi.mocked(loadSpaces).mockReturnValue({
        [child]: {
          kind: "hosted",
          repo_id: "child-repo",
          root_node_id: "n_222222222222222222222222",
          slug: "child",
          namespace: "test",
        },
      });
      await fs.writeFile(join(root, "home.map.md"), `---
name: Home
map:
  roots:
    - root_node_id: n_222222222222222222222222
      sha: "${"2".repeat(40)}"
  members: []
---
# Home
`);
      const result = await runMap(["."]);
      expect(result.exit, result.stderr).toBe(0);
      expect(result.data).toMatchObject({ kind: "space-map", roots: [{ status: "unresolved", head_sha: null, checkout_path: child }] });
    });

    it("reports a broken curated Map rather than silently deriving a different tree", async () => {
      await fs.writeFile(join(root, "home.map.md"), "---\nname: Broken\nmap: invalid\n---\n# Broken\n");
      const result = await runMap(["."]);
      expect(result.exit).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("Could not open Space Map: Map note \"home.map.md\" has an invalid map block");
      expect(result.stderr).not.toContain("Derived Map");
    });

    it("prints an empty Map when home.map.md has no roots or members, not a derived tree", async () => {
      const emptyHomeMap = `---
name: Home
summary: The Space.
map:
  roots: []
  members: []
---

# Home
`;
      await fs.writeFile(join(root, "home.map.md"), emptyHomeMap);

      const jsonRes = await runMap(["."]);
      expect(jsonRes.exit).toBe(0);
      expect(jsonRes.data).toMatchObject({
        kind: "space-map",
        file: "home.map.md",
        roots: [],
        members: [],
      });

      const humanRes = await runMap(["."], {}, { ...JSON_FLAGS, json: false, quiet: false });
      expect(humanRes.exit).toBe(0);
      expect(humanRes.stdout).toContain("Space Map (home.map.md)");
      expect(humanRes.stdout).toContain("Roots (0):");
      expect(humanRes.stdout).toContain("(empty Map)");
      expect(humanRes.stdout).toContain("Members (0):");
      expect(humanRes.stdout).toContain("(no members)");
      expect(humanRes.stdout).not.toContain("Derived Map");
    });

    it("surfaces a notice when multiple *.map.md files are present", async () => {
      await fs.writeFile(
        join(root, "home.map.md"),
        "---\nname: Home\nmap:\n  roots: []\n  members: []\n---\n# Home\n",
      );
      await fs.writeFile(
        join(root, "team.map.md"),
        "---\nname: Team\nmap:\n  roots: []\n  members: []\n---\n# Team\n",
      );

      const jsonRes = await runMap(["."]);
      expect(jsonRes.exit).toBe(0);
      expect(jsonRes.data.file).toBe("home.map.md");
      expect(jsonRes.data.other_files).toEqual(["team.map.md"]);

      const humanRes = await runMap(["."], {}, { ...JSON_FLAGS, json: false, quiet: false });
      expect(humanRes.exit).toBe(0);
      expect(humanRes.stdout).toContain("Note: Multiple Space Maps found (home.map.md, team.map.md). Using home.map.md.");
    });
  });

  // Each case makes a Space with its own Git history: 3.8 to 4.5 s on Windows when it passes, past 5 s when it does not.
  describe("ideaspaces map --orientation", { timeout: 20_000 }, () => {
    async function setupSpaceWithMap(): Promise<{ head: string }> {
      await fs.mkdir(join(root, "_agent"), { recursive: true });
      await fs.mkdir(join(root, "notes"), { recursive: true });
      await fs.writeFile(
        join(root, "_agent", "agreement.md"),
        `---\nname: Test Space\nroot_node_id: ${ROOT_NODE_ID}\n---\n# Test Space\n`,
      );
      await fs.writeFile(
        join(root, "notes", "finding.md"),
        "---\nname: Finding Note\nsummary: Important finding.\n---\n# Finding Note\nBody content of finding.\n",
      );
      git(["add", "."]);
      git(["commit", "-q", "-m", "init"]);
      const head = git(["rev-parse", "HEAD"]);
      await fs.writeFile(
        join(root, "home.map.md"),
        `---
name: Home Map
summary: Curated home space map.
legend: User authored legend details.
map:
  roots:
    - root_node_id: ${ROOT_NODE_ID}
      sha: "${head}"
  members:
    - root: 0
      position: notes/finding.md
      depth: summary
---
# Home Map
`,
      );
      return { head };
    }

    it("prints launch orientation text matching loadMapOrientation without launching a session", async () => {
      await setupSpaceWithMap();
      const savedEnvMap = process.env.IDEASPACES_MAP;

      const expected = (await loadMapOrientation("home.map.md", root)).text + "\n";
      const result = await runMap(["home.map.md"], { orientation: true }, { ...JSON_FLAGS, json: false, quiet: false });

      expect(result.exit).toBe(0);
      expect(result.stdout).toBe(expected);
      expect(process.env.IDEASPACES_MAP).toBe(savedEnvMap);
    });

    it("emits structured JSON with budget, lowered, and legend fields", async () => {
      await setupSpaceWithMap();

      const result = await runMap(["home.map.md"], { orientation: true }, JSON_FLAGS);

      expect(result.exit).toBe(0);
      expect(result.data).toMatchObject({
        kind: "map-orientation",
        path: "home.map.md",
        budget: 12_000,
        lowered: [],
        legend: true,
        text: expect.stringContaining("[IdeaSpaces Map]"),
      });
      expect(result.data.text).toContain("Finding Note");
    });

    it("reports lowering and legend omission under a deliberately tight budget", async () => {
      await setupSpaceWithMap();
      await fs.writeFile(
        join(root, "notes", "extra.md"),
        "---\nname: Extra Note\nsummary: Second finding with a long explanation.\n---\n# Extra\nMore details.\n",
      );
      git(["add", "notes/extra.md"]);
      git(["commit", "-q", "-m", "extra"]);
      const head = git(["rev-parse", "HEAD"]);

      await fs.writeFile(
        join(root, "home.map.md"),
        `---
name: Home Map
summary: Curated home space map.
legend: User authored legend details that should be omitted when tight.
map:
  roots:
    - root_node_id: ${ROOT_NODE_ID}
      sha: "${head}"
  members:
    - root: 0
      position: notes/finding.md
      depth: full
    - root: 0
      position: notes/extra.md
      depth: full
---
# Home Map
${"A long legend, so that lowering the members can never make room for it again. ".repeat(8)}
`,
      );

      const unconstrained = await loadMapOrientation("home.map.md", root);
      const fullLen = unconstrained.text.length;

      // Budget tight enough to trigger lowering and legend omission: 40 characters under the Map without its legend, so a
      // member is lowered, and the legend takes more than lowering every member can free, so it stays out.
      const text = unconstrained.text;
      const legendLen = text.indexOf("Now (") - text.indexOf("Legend (user-authored prose):");
      const tightBudget = fullLen - legendLen - 40;
      const result = await runMap(
        ["home.map.md"],
        { orientation: true, budget: String(tightBudget) },
        JSON_FLAGS,
      );

      expect(result.exit).toBe(0);
      expect(result.data.budget).toBe(tightBudget);
      expect(result.data.legend).toBe(false);
      expect(result.data.lowered.length).toBeGreaterThan(0);
      expect(result.data.lowered[0]).toMatchObject({
        index: expect.any(Number),
        declared: "full",
        effective: expect.any(String),
      });
      expect(result.data.text.length).toBeLessThanOrEqual(tightBudget);
    });

    it("resolves the note identically for both argument orders through parseArgs", async () => {
      await setupSpaceWithMap();

      const parsedAfter = parseArgs(["map", "home.map.md", "--orientation", "--json"]);
      const resAfter = await runMap(parsedAfter.args, parsedAfter.flags, parsedAfter.global);

      const parsedBefore = parseArgs(["map", "--orientation", "home.map.md", "--json"]);
      const resBefore = await runMap(parsedBefore.args, parsedBefore.flags, parsedBefore.global);

      expect(resAfter.exit).toBe(0);
      expect(resBefore.exit).toBe(0);
      expect(resAfter.data).toEqual(resBefore.data);
    });

    it("refuses only when not even a pointer to the Map fits the budget", async () => {
      await setupSpaceWithMap();

      const result = await runMap(["home.map.md"], { orientation: true, budget: "50" }, JSON_FLAGS);

      expect(result.exit).toBe(1);
      expect(result.stderr).toContain("cannot be summarised in 50 characters, not even as a pointer to it");
    });

    it("validates --budget and rejects non-positive, non-integer, hex, or exponential values", async () => {
      await setupSpaceWithMap();

      const zero = await runMap(["home.map.md"], { orientation: true, budget: "0" }, JSON_FLAGS);
      expect(zero.exit).toBe(1);
      expect(zero.stderr).toContain("Invalid --budget: must be a positive integer");

      const negative = await runMap(["home.map.md"], { orientation: true, budget: "-10" }, JSON_FLAGS);
      expect(negative.exit).toBe(1);
      expect(negative.stderr).toContain("Invalid --budget: must be a positive integer");

      const notNumber = await runMap(["home.map.md"], { orientation: true, budget: "invalid" }, JSON_FLAGS);
      expect(notNumber.exit).toBe(1);
      expect(notNumber.stderr).toContain("Invalid --budget: must be a positive integer");

      const hex = await runMap(["home.map.md"], { orientation: true, budget: "0x10" }, JSON_FLAGS);
      expect(hex.exit).toBe(1);
      expect(hex.stderr).toContain("Invalid --budget: must be a positive integer");

      const exp = await runMap(["home.map.md"], { orientation: true, budget: "1e3" }, JSON_FLAGS);
      expect(exp.exit).toBe(1);
      expect(exp.stderr).toContain("Invalid --budget: must be a positive integer");

      const bareFlag = await runMap(["home.map.md"], { orientation: true, budget: true }, JSON_FLAGS);
      expect(bareFlag.exit).toBe(1);
      expect(bareFlag.stderr).toContain("Invalid --budget: must be a positive integer");
    });

    it("rejects --budget without --orientation", async () => {
      await setupSpaceWithMap();

      const result = await runMap(["home.map.md"], { budget: "8000" }, JSON_FLAGS);

      expect(result.exit).toBe(1);
      expect(result.stderr).toContain("--budget requires --orientation");
    });

    it("rejects --depth combined with --orientation", async () => {
      await setupSpaceWithMap();

      const result = await runMap(["home.map.md"], { orientation: true, depth: "2" }, JSON_FLAGS);

      expect(result.exit).toBe(1);
      expect(result.stderr).toContain("--depth cannot be combined with --orientation");
    });

    it("keeps path stable when run from a subdirectory", async () => {
      await setupSpaceWithMap();
      const sub = join(root, "notes");
      process.chdir(sub);

      const result = await runMap([join(root, "home.map.md")], { orientation: true }, JSON_FLAGS);

      expect(result.exit).toBe(0);
      expect(result.data.path).toBe("home.map.md");
    });

    it("rejects a directory without a curated Map note", async () => {
      await writeDeepTree();
      git(["add", "."]);
      git(["commit", "-q", "-m", "tree"]);

      const result = await runMap(["."], { orientation: true }, JSON_FLAGS);

      expect(result.exit).toBe(1);
      expect(result.stderr).toContain("is required for --orientation");
    });
  });
});
