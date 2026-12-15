import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { promises as fs } from "node:fs";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { createCommand } from "../commands/create.js";
import { navigateCommand } from "../commands/navigate.js";
import { captureStdout } from "./helpers.js";
import type { GlobalFlags } from "../types.js";

const KNOWLEDGE_REFERENCE = "knowledge:repo:n_f1511280efecd7fcff155152";
const AGENT_REFERENCE = "agent:repo:n_0935a5df1f883eeb60bcdfbb";

const baseGlobal: GlobalFlags = {
  json: true, // suppress human output during tests
  quiet: true,
  yes: false,
  help: false,
};

let tmp: string;
let originalCwd: string;

// Tests scaffold real git repos. CI runners don't have a git user identity
// configured globally, so set per-process env vars that `git commit` honors
// without polluting the user's global git config.
beforeAll(() => {
  process.env.GIT_AUTHOR_NAME = "Test";
  process.env.GIT_AUTHOR_EMAIL = "test@example.com";
  process.env.GIT_COMMITTER_NAME = "Test";
  process.env.GIT_COMMITTER_EMAIL = "test@example.com";
});

beforeEach(async () => {
  tmp = await mkdtemp(join(tmpdir(), "is-cli-create-"));
  originalCwd = process.cwd();
  process.chdir(tmp);
});

afterEach(async () => {
  process.chdir(originalCwd);
  await rm(tmp, { recursive: true, force: true });
});

function configureGitIdentity(cwd: string): void {
  spawnSync("git", ["-C", cwd, "config", "user.email", "test@example.com"]);
  spawnSync("git", ["-C", cwd, "config", "user.name", "Test"]);
}

async function expectNoNodeId(path: string): Promise<void> {
  const content = await fs.readFile(path, "utf-8");
  expect(content).not.toMatch(/^node_id:/m);
}

/** The awareness manifest `navigate --json` reports from inside `dir`. */
async function manifestIn(dir: string): Promise<any> {
  const before = process.cwd();
  process.chdir(dir);
  try {
    const captured = await captureStdout(() => navigateCommand.run([], {}, baseGlobal));
    expect(captured.exit).toBe(0);
    return JSON.parse(captured.out).manifest;
  } finally {
    process.chdir(before);
  }
}

describe("ideaspaces create", () => {
  it("plans without applying when --yes is absent", async () => {
    const exit = await createCommand.run([], {}, baseGlobal);
    expect(exit).toBe(0);
    expect(existsSync(join(tmp, "_agent"))).toBe(false);
  });

  it("degrades gracefully when git is unavailable — usable space, no repo", async () => {
    // Point PATH at a git-less dir so gitAvailable() sees ENOENT. create only
    // ever spawns `git`; we're already inside node, so nothing else breaks.
    const gitless = await mkdtemp(join(tmpdir(), "is-cli-nogit-"));
    const savedPath = process.env.PATH;
    const savedGitBin = process.env.IDEASPACES_GIT_BIN;
    delete process.env.IDEASPACES_GIT_BIN;
    process.env.PATH = gitless;
    try {
      const { exit, out } = await captureStdout(() =>
        createCommand.run(["nogit-space"], {}, { ...baseGlobal, yes: true, json: false }),
      );
      expect(exit).toBe(0); // graceful, not the old exit-1 crash
      const dir = join(tmp, "nogit-space");
      // Files materialized despite no git...
      expect(existsSync(join(dir, "_agent", "agreement.md"))).toBe(true);
      expect(await fs.readFile(join(dir, "_agent", "agreement.md"), "utf-8")).toMatch(
        /^root_node_id: n_[0-9a-f]{24}$/m,
      );
      expect(existsSync(join(dir, "CLAUDE.md"))).toBe(true);
      // ...and no repo was created (git init never ran).
      expect(existsSync(join(dir, ".git"))).toBe(false);
      // ...with actionable guidance instead of a crash.
      expect(out).toMatch(/no version history/i);
      expect(out).toMatch(/git not found/i);
    } finally {
      process.env.PATH = savedPath;
      if (savedGitBin === undefined) delete process.env.IDEASPACES_GIT_BIN;
      else process.env.IDEASPACES_GIT_BIN = savedGitBin;
      await rm(gitless, { recursive: true, force: true });
    }
  });

  it("degrades honestly when git is present but unusable", async () => {
    const stubDirectory = await mkdtemp(join(tmpdir(), "is-cli-brokengit-"));
    const windows = process.platform === "win32";
    const stubGit = join(stubDirectory, windows ? "git.exe" : "git");
    if (windows) {
      const systemRoot = process.env.SystemRoot;
      if (!systemRoot) throw new Error("Windows test runner has no SystemRoot");
      // where.exe is a native executable that exits nonzero for `--version`.
      await fs.copyFile(join(systemRoot, "System32", "where.exe"), stubGit);
    } else {
      await fs.writeFile(
        stubGit,
        '#!/bin/sh\nprintf "%s\\n" "xcrun: error: active developer path is missing" >&2\nexit 69\n',
        "utf-8",
      );
      await fs.chmod(stubGit, 0o755);
    }
    const savedPath = process.env.PATH;
    const savedGitBin = process.env.IDEASPACES_GIT_BIN;
    delete process.env.IDEASPACES_GIT_BIN;
    process.env.PATH = stubDirectory;
    try {
      const { exit, out } = await captureStdout(() =>
        createCommand.run(["broken-git-space"], {}, { ...baseGlobal, yes: true, json: false }),
      );
      expect(exit).toBe(0);
      const dir = join(tmp, "broken-git-space");
      expect(existsSync(join(dir, "_agent", "agreement.md"))).toBe(true);
      expect(existsSync(join(dir, ".git"))).toBe(false);
      expect(out).toMatch(/no version history/i);
      expect(out).toMatch(/git is present but unusable/i);
      expect(out).toContain("xcode-select --install");
      expect(out).not.toMatch(/brew install git/i);
    } finally {
      process.env.PATH = savedPath;
      if (savedGitBin === undefined) delete process.env.IDEASPACES_GIT_BIN;
      else process.env.IDEASPACES_GIT_BIN = savedGitBin;
      await rm(stubDirectory, { recursive: true, force: true });
    }
  });

  it("scaffolds greenfield with --yes as an Agreement under the knowledge kind", async () => {
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    configureGitIdentity(tmp); // git-init happened; ensure identity for any subsequent ops
    // One contract file. Nothing else in _agent/ until there is something real
    // to put there — no guide, no direction files, no empty skills/.
    expect(await fs.readdir(join(tmp, "_agent"))).toEqual(["agreement.md"]);
    const agreement = await fs.readFile(join(tmp, "_agent", "agreement.md"), "utf-8");
    expect(agreement).toContain("name: Agreement — " + basename(tmp));
    expect(agreement).toMatch(new RegExp(`^agreement: ${KNOWLEDGE_REFERENCE}$`, "m"));
    // Sections ship as prompts, not filler.
    expect(agreement).toContain("## What this place is");
    expect(agreement).toContain("## When to revisit");
    expect(agreement).toContain("Every section below is a prompt");
    expect(existsSync(join(tmp, "CLAUDE.md"))).toBe(true);
    const claude = await fs.readFile(join(tmp, "CLAUDE.md"), "utf-8");
    expect(claude).toContain("_agent/agreement.md");
    expect(claude).not.toContain("foundation");
    await expectNoNodeId(join(tmp, "CLAUDE.md"));
    await expectNoNodeId(join(tmp, "_agent", "agreement.md"));
    const rootNodeId = agreement.match(/^root_node_id: (n_[0-9a-f]{24})$/m)?.[1];
    expect(rootNodeId).toMatch(/^n_[0-9a-f]{24}$/);
    const committed = spawnSync(
      "git",
      ["-C", tmp, "show", "HEAD:_agent/agreement.md"],
      { encoding: "utf-8" },
    ).stdout;
    expect(committed).toContain(`root_node_id: ${rootNodeId}`);
    expect(existsSync(join(tmp, ".gitignore"))).toBe(true);
    expect(existsSync(join(tmp, ".gitattributes"))).toBe(true);
    expect(existsSync(join(tmp, ".git"))).toBe(true);
    // First publish needs no branch rename.
    const branch = spawnSync("git", ["-C", tmp, "branch", "--show-current"], { encoding: "utf-8" });
    expect(branch.stdout.trim()).toBe("main");
    // The reader sees the Agreement and surfaces the kind it references.
    const manifest = await manifestIn(tmp);
    expect(manifest.contractSource).toBe("agreement");
    expect(manifest.agreementReference).toBe(KNOWLEDGE_REFERENCE);
  });

  it("reports the contract shape and reference in the plan and the result", async () => {
    const planned = await captureStdout(() => createCommand.run(["k"], {}, baseGlobal));
    expect(planned.exit).toBe(0);
    const plan = JSON.parse(planned.out);
    expect(plan.contract).toBe("agreement");
    expect(plan.agreement_reference).toBe(KNOWLEDGE_REFERENCE);
    expect(plan.plan.some((s: { path?: string }) => s.path?.endsWith("agreement.md"))).toBe(true);
    expect(plan.plan.some((s: { path?: string }) => s.path?.endsWith("foundation.md"))).toBe(false);
    const applied = await captureStdout(() =>
      createCommand.run(["k"], {}, { ...baseGlobal, yes: true }),
    );
    expect(applied.exit).toBe(0);
    const result = JSON.parse(applied.out);
    expect(result.contract).toBe("agreement");
    expect(result.agreement_reference).toBe(KNOWLEDGE_REFERENCE);
    expect(result.identity_state).toBe("local_only");
  });

  it("quotes a folder name that would not survive frontmatter, and the Agreement still parses", async () => {
    // `#` starts a YAML comment in a plain scalar, and is a legal folder name
    // on every platform (unlike `:`).
    const dir = join(tmp, "notes #1");
    await fs.mkdir(dir);
    process.chdir(dir);
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const agreement = await fs.readFile(join(dir, "_agent", "agreement.md"), "utf-8");
    expect(agreement).toContain('name: "Agreement — notes #1"');
    expect(parseFrontmatter(agreement)?.name).toBe("Agreement — notes #1");
  });

  it("keeps the older shape behind --foundation for one release", async () => {
    const captured = await captureStdout(() =>
      createCommand.run([], { foundation: true }, { ...baseGlobal, yes: true, json: false }),
    );
    expect(captured.exit).toBe(0);
    expect(captured.out).toMatch(/--foundation.*older/);
    configureGitIdentity(tmp);
    // Seed only — foundation + guide. purpose/now/next emerge in conversation.
    for (const file of ["foundation", "guide"]) {
      expect(existsSync(join(tmp, "_agent", `${file}.md`))).toBe(true);
    }
    expect(existsSync(join(tmp, "_agent", "agreement.md"))).toBe(false);
    for (const file of ["purpose", "now", "next"]) {
      expect(existsSync(join(tmp, "_agent", `${file}.md`))).toBe(false);
    }
    // Convention READMEs only — the character layer, no bundled content.
    expect(existsSync(join(tmp, "_agent", "skills", "README.md"))).toBe(true);
    expect(existsSync(join(tmp, "_agent", "perspectives", "README.md"))).toBe(true);
    const skillsDir = await fs.readdir(join(tmp, "_agent", "skills"));
    expect(skillsDir).toEqual(["README.md"]);
    const skillsGuide = await fs.readFile(join(tmp, "_agent", "skills", "README.md"), "utf-8");
    expect(skillsGuide).toContain("`weekly-review.md` with `name: weekly-review`");
    expect(existsSync(join(tmp, "CLAUDE.md"))).toBe(true);
    await expectNoNodeId(join(tmp, "CLAUDE.md"));
    await expectNoNodeId(join(tmp, "_agent", "foundation.md"));
    await expectNoNodeId(join(tmp, "_agent", "guide.md"));
    const foundation = await fs.readFile(join(tmp, "_agent", "foundation.md"), "utf-8");
    const rootNodeId = foundation.match(/^root_node_id: (n_[0-9a-f]{24})$/m)?.[1];
    expect(rootNodeId).toMatch(/^n_[0-9a-f]{24}$/);
    const committedFoundation = spawnSync(
      "git",
      ["-C", tmp, "show", "HEAD:_agent/foundation.md"],
      { encoding: "utf-8" },
    ).stdout;
    expect(committedFoundation).toContain(`root_node_id: ${rootNodeId}`);
    const manifest = await manifestIn(tmp);
    expect(manifest.contractSource).toBe("foundation");
    expect(manifest.agreementReference).toBeUndefined();
  });

  it("flags nesting when creating inside an existing repo, but does not block", async () => {
    // tmp is a parent git repo; create a child space inside it.
    spawnSync("git", ["-C", tmp, "init", "-q", "-b", "main"]);
    const captured = await captureStdout(() => createCommand.run(["child"], {}, baseGlobal));
    expect(captured.exit).toBe(0);
    const result = JSON.parse(captured.out);
    // Surfaced (not silent), pointing at the parent repo root.
    expect(result.nestedInRepo).toBe(realpathSync.native(tmp));
    // Plan still inits an independent repo for the child — nesting is a notice,
    // not a refusal.
    expect(result.plan.some((s: { op: string }) => s.op === "git-init")).toBe(true);
  });

  it("nesting notice shows the correct relative path for a deep, not-yet-created target", async () => {
    spawnSync("git", ["-C", tmp, "init", "-q", "-b", "main"]);
    // Human mode so the notice text is rendered; a/b don't exist yet.
    const captured = await captureStdout(() =>
      createCommand.run(["a/b/space"], {}, { ...baseGlobal, json: false }),
    );
    expect(captured.exit).toBe(0);
    expect(captured.out).toContain("`a/b/space/`"); // real relative path
    expect(captured.out).not.toContain(".."); // no bogus symlink traversal (macOS)
  });

  it("does not flag nesting for a top-level (non-nested) create", async () => {
    const captured = await captureStdout(() => createCommand.run([], {}, baseGlobal));
    expect(captured.exit).toBe(0);
    expect(JSON.parse(captured.out).nestedInRepo).toBeNull();
  });

  it("calls what it makes a repo, never a Space, in its help, examples and result", async () => {
    expect(createCommand.description).not.toMatch(/\bSpace\b/i);
    expect((createCommand.examples ?? []).join("\n")).not.toContain("my-space");
    const captured = await captureStdout(() => createCommand.run(["a-notes-repo"], {}, { ...baseGlobal, json: false, yes: true }));
    expect(captured.exit).toBe(0);
    expect(captured.out).toContain("Repo identity:");
    expect(captured.out).not.toMatch(/Space identity|the Space is made/);
  });

  it("creates `./<name>/` and scaffolds inside it", async () => {
    const exit = await createCommand.run(["my-space"], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    expect(existsSync(join(tmp, "my-space", "_agent", "agreement.md"))).toBe(true);
    expect(existsSync(join(tmp, "my-space", ".git"))).toBe(true);
    expect(existsSync(join(tmp, "my-space", "CLAUDE.md"))).toBe(true);
  });

  it("refuses when target is already a complete ideaspace", async () => {
    await fs.mkdir(join(tmp, "_agent"), { recursive: true });
    await fs.writeFile(join(tmp, "_agent", "foundation.md"), "# Foundation", "utf-8");
    await fs.writeFile(join(tmp, "CLAUDE.md"), "# CLAUDE", "utf-8");
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(5);
    // foundation untouched
    expect((await fs.readFile(join(tmp, "_agent", "foundation.md"), "utf-8")).trim()).toBe("# Foundation");
  });

  it("refuses beside a Foundation Space that has no CLAUDE.md — never two entrypoints", async () => {
    // A private code-repo scaffold under --foundation writes CLAUDE.local.md,
    // not CLAUDE.md; a default re-run must still see a complete Space.
    await fs.writeFile(join(tmp, "package.json"), '{"name":"t"}', "utf-8");
    expect(await createCommand.run([], { foundation: true }, { ...baseGlobal, yes: true })).toBe(0);
    expect(existsSync(join(tmp, "CLAUDE.md"))).toBe(false);
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(5);
    expect(existsSync(join(tmp, "_agent", "agreement.md"))).toBe(false);
    expect(existsSync(join(tmp, "_agent", "foundation.md"))).toBe(true);
  });

  it("does not scaffold beside a hand-written Agreement", async () => {
    await fs.mkdir(join(tmp, "_agent"), { recursive: true });
    await fs.writeFile(join(tmp, "_agent", "agreement.md"), "# Agreement", "utf-8");

    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });

    expect(exit).toBe(5);
    expect((await fs.readFile(join(tmp, "_agent", "agreement.md"), "utf-8")).trim()).toBe("# Agreement");
    expect(existsSync(join(tmp, "_agent", "foundation.md"))).toBe(false);
    expect(existsSync(join(tmp, "CLAUDE.md"))).toBe(false);
  });

  it("does not scaffold Foundation beside a hand-written Agreement even with --foundation", async () => {
    await fs.mkdir(join(tmp, "_agent"), { recursive: true });
    await fs.writeFile(join(tmp, "_agent", "agreement.md"), "# Agreement", "utf-8");
    const exit = await createCommand.run([], { foundation: true }, { ...baseGlobal, yes: true });
    expect(exit).toBe(5);
    expect(existsSync(join(tmp, "_agent", "foundation.md"))).toBe(false);
  });

  it("refuses without pointing at a slash command", async () => {
    await fs.mkdir(join(tmp, "_agent"), { recursive: true });
    await fs.writeFile(join(tmp, "_agent", "foundation.md"), "# Foundation", "utf-8");
    await fs.writeFile(join(tmp, "CLAUDE.md"), "# CLAUDE", "utf-8");
    const captured = await captureStdout(() =>
      createCommand.run([], {}, { ...baseGlobal, yes: true }),
    );
    expect(captured.exit).toBe(5);
    // The plugin declares no slash commands, and is-reflect / is-capture /
    // is-writing set `user-invocable: false` — a `/is-*` hint can never work.
    expect(captured.out).not.toMatch(/\/is-[a-z-]+/);
  });

  it("refuses on legacy _agent/ shape", async () => {
    await fs.mkdir(join(tmp, "_agent"), { recursive: true });
    await fs.writeFile(join(tmp, "_agent", "always.md"), "# legacy", "utf-8");
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(5);
  });

  it("detects code-repo signal and gitignores _agent/ by default (private)", async () => {
    await fs.writeFile(join(tmp, "package.json"), '{"name":"t"}', "utf-8");
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const gitignore = await fs.readFile(join(tmp, ".gitignore"), "utf-8");
    expect(gitignore).toContain("_agent/");
    expect(gitignore).toContain("CLAUDE.local.md");
    // CLAUDE.local.md instead of CLAUDE.md when private
    expect(existsSync(join(tmp, "CLAUDE.local.md"))).toBe(true);
    expect(existsSync(join(tmp, "CLAUDE.md"))).toBe(false);
    expect(await fs.readFile(join(tmp, "_agent", "agreement.md"), "utf-8")).not.toContain(
      "root_node_id:",
    );
  });

  it("opts into shared _agent/ for code repo with --shared", async () => {
    await fs.writeFile(join(tmp, "package.json"), '{"name":"t"}', "utf-8");
    const exit = await createCommand.run([], { shared: true }, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const gitignore = await fs.readFile(join(tmp, ".gitignore"), "utf-8");
    expect(gitignore).not.toContain("_agent/\n");
    expect(existsSync(join(tmp, "CLAUDE.md"))).toBe(true);
    expect(existsSync(join(tmp, "CLAUDE.local.md"))).toBe(false);
  });

  it("appends to an existing .gitignore under # ideaspace defaults", async () => {
    await fs.writeFile(join(tmp, ".gitignore"), "node_modules/\ndist/\n", "utf-8");
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const gitignore = await fs.readFile(join(tmp, ".gitignore"), "utf-8");
    expect(gitignore.startsWith("node_modules/\ndist/\n")).toBe(true);
    expect(gitignore).toContain("# ideaspace defaults");
  });

  it("scaffolds an agent with --agent as an Agreement under the agent kind", async () => {
    const exit = await createCommand.run(["scribe"], { agent: true }, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const dir = join(tmp, "scribe");
    expect(await fs.readdir(join(dir, "_agent"))).toEqual(["agreement.md"]);
    const agreement = await fs.readFile(join(dir, "_agent", "agreement.md"), "utf-8");
    expect(agreement).toContain("name: Agreement — scribe");
    expect(agreement).toMatch(new RegExp(`^agreement: ${AGENT_REFERENCE}$`, "m"));
    expect(agreement).toMatch(/^root_node_id: n_[0-9a-f]{24}$/m);
    // The opener declares point of view; the agent sections are prompts.
    expect(agreement).toContain("This folder is scribe's **point of view**, not a subject to study.");
    for (const section of ["## Character", "## Boundaries", "## What scribe is not", "## How a task goes"]) {
      expect(agreement).toContain(section);
    }
    const claude = await fs.readFile(join(dir, "CLAUDE.md"), "utf-8");
    expect(claude).toContain("being scribe");
    for (const file of ["purpose", "now", "next"]) {
      expect(existsSync(join(dir, "_agent", `${file}.md`))).toBe(false);
    }
    const manifest = await manifestIn(dir);
    expect(manifest.contractSource).toBe("agreement");
    expect(manifest.agreementReference).toBe(AGENT_REFERENCE);
    const branch = spawnSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf-8" });
    expect(branch.stdout.trim()).toBe("main");
  });

  it("scaffolds an agent in the older shape with --agent --foundation", async () => {
    const exit = await createCommand.run(
      ["scribe"],
      { agent: true, foundation: true },
      { ...baseGlobal, yes: true },
    );
    expect(exit).toBe(0);
    const dir = join(tmp, "scribe");
    const foundation = await fs.readFile(join(dir, "_agent", "foundation.md"), "utf-8");
    expect(foundation).toContain("Foundation — scribe");
    expect(foundation).toContain("point of view** — the *vantage* it works");
    // The glossed bridge is the only place the word appears in a fresh space.
    expect(foundation.match(/vantage/g)).toHaveLength(1);
    expect(foundation).toContain("core_version:"); // protocol conduct core still composed in
    expect(foundation).toContain("## The Agreement");
    const claude = await fs.readFile(join(dir, "CLAUDE.md"), "utf-8");
    expect(claude).toContain("inhabiting scribe");
    // Character layer scaffolds identically to a subject space.
    expect(existsSync(join(dir, "_agent", "skills", "README.md"))).toBe(true);
    expect(existsSync(join(dir, "_agent", "perspectives", "README.md"))).toBe(true);
    // Direction files stay emergent.
    for (const file of ["purpose", "now", "next"]) {
      expect(existsSync(join(dir, "_agent", `${file}.md`))).toBe(false);
    }
  });

  it("uses the directory name when --agent scaffolds the current directory", async () => {
    const exit = await createCommand.run([], { agent: true }, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const agreement = await fs.readFile(join(tmp, "_agent", "agreement.md"), "utf-8");
    const dirName = basename(tmp);
    expect(agreement).toContain(`Agreement — ${dirName}`);
  });

  it("refuses an agent name that would not survive frontmatter", async () => {
    const captured = await captureStdout(() =>
      createCommand.run(["scribe: v2"], { agent: true }, { ...baseGlobal, yes: true }),
    );
    expect(captured.exit).toBe(5);
    expect(existsSync(join(tmp, "scribe: v2", "_agent"))).toBe(false);
  });

  it("agent-mode dry run says so in the plan header", async () => {
    const captured = await captureStdout(() =>
      createCommand.run(["scribe"], { agent: true }, { ...baseGlobal, json: false }),
    );
    expect(captured.exit).toBe(0);
    expect(captured.out).toContain("agent: scribe");
    expect(existsSync(join(tmp, "scribe"))).toBe(false); // still a dry run
  });

  it("refuses --agent in a code repo", async () => {
    await fs.writeFile(join(tmp, "package.json"), '{"name":"t"}', "utf-8");
    const captured = await captureStdout(() =>
      createCommand.run([], { agent: true }, { ...baseGlobal, yes: true }),
    );
    expect(captured.exit).toBe(5);
    expect(existsSync(join(tmp, "_agent"))).toBe(false);
  });

  it("commits only scaffold paths — pre-staged and untracked user files stay out", async () => {
    spawnSync("git", ["-C", tmp, "init", "-q", "-b", "main"]);
    configureGitIdentity(tmp);
    await fs.writeFile(join(tmp, "notes.md"), "# existing", "utf-8");
    spawnSync("git", ["-C", tmp, "add", "."]);
    spawnSync("git", ["-C", tmp, "commit", "-q", "-m", "first"]);
    // A concurrent session's staged-but-uncommitted capture, plus loose scratch.
    await fs.writeFile(join(tmp, "secret-draft.md"), "# staged by someone else", "utf-8");
    spawnSync("git", ["-C", tmp, "add", "secret-draft.md"]);
    await fs.writeFile(join(tmp, "untracked.md"), "# loose", "utf-8");

    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);

    // The scaffold commit contains only scaffold paths.
    const shown = spawnSync(
      "git",
      ["-C", tmp, "show", "--name-only", "--format=", "HEAD"],
      { encoding: "utf-8" },
    ).stdout;
    expect(shown).toContain("_agent/agreement.md");
    expect(shown).toContain("CLAUDE.md");
    expect(shown).not.toContain("secret-draft.md");
    expect(shown).not.toContain("untracked.md");

    // The foreign staged file is still staged, uncommitted; scratch untouched.
    const status = spawnSync("git", ["-C", tmp, "status", "--porcelain"], {
      encoding: "utf-8",
    }).stdout;
    expect(status).toContain("A  secret-draft.md");
    expect(status).toContain("?? untracked.md");
  });

  it("private code-repo shape commits only the boundary files, not _agent/", async () => {
    await fs.writeFile(join(tmp, "package.json"), '{"name":"t"}', "utf-8");
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const shown = spawnSync(
      "git",
      ["-C", tmp, "show", "--name-only", "--format=", "HEAD"],
      { encoding: "utf-8" },
    ).stdout;
    // Boundary files committed; gitignored agent context and user code stay out.
    expect(shown).toContain(".gitignore");
    expect(shown).toContain(".gitattributes");
    expect(shown).not.toContain("_agent/");
    expect(shown).not.toContain("CLAUDE.local.md");
    expect(shown).not.toContain("package.json");
    // The private agent context still materialized on disk.
    expect(existsSync(join(tmp, "_agent", "agreement.md"))).toBe(true);
  });

  it("does not re-init git when target is already a repo", async () => {
    spawnSync("git", ["-C", tmp, "init", "-q", "-b", "main"]);
    configureGitIdentity(tmp);
    await fs.writeFile(join(tmp, "README.md"), "# existing", "utf-8");
    spawnSync("git", ["-C", tmp, "add", "."]);
    spawnSync("git", ["-C", tmp, "commit", "-q", "-m", "first"]);
    const exit = await createCommand.run([], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    // Two commits now: initial "first" + scaffold
    const log = spawnSync("git", ["-C", tmp, "log", "--oneline"], { encoding: "utf-8" });
    expect(log.stdout.split("\n").filter(Boolean)).toHaveLength(2);
  });
});

describe("ideaspaces create — git author identity", () => {
  let tmp: string;
  let originalCwd: string;
  let originalHome: string | undefined;
  const ENV_KEYS = [
    "GIT_AUTHOR_NAME",
    "GIT_AUTHOR_EMAIL",
    "GIT_COMMITTER_NAME",
    "GIT_COMMITTER_EMAIL",
  ] as const;
  let savedEnv: Record<string, string | undefined>;

  beforeEach(async () => {
    tmp = await mkdtemp(join(tmpdir(), "is-cli-create-id-"));
    originalCwd = process.cwd();
    originalHome = process.env.HOME;
    process.env.HOME = tmp;
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.chdir(tmp);
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    if (originalHome !== undefined) process.env.HOME = originalHome;
    else delete process.env.HOME;
    for (const k of ENV_KEYS) {
      if (savedEnv[k] !== undefined) process.env[k] = savedEnv[k];
      else delete process.env[k];
    }
    await rm(tmp, { recursive: true, force: true });
  });

  it("sets local user.email when logged in (initial commit gets correct author)", async () => {
    // Unset GIT_AUTHOR_EMAIL/GIT_COMMITTER_EMAIL so git commit picks
    // up local user.email as the source of truth (env email vars
    // override config). Leave NAME env vars in place so the commit
    // has a valid committer/author name on CI runners without global
    // git config.
    delete process.env.GIT_AUTHOR_EMAIL;
    delete process.env.GIT_COMMITTER_EMAIL;
    // Pre-populate stored credentials.
    const credsDir = join(tmp, ".ideaspaces");
    await fs.mkdir(credsDir, { recursive: true });
    await fs.writeFile(
      join(credsDir, "credentials.json"),
      JSON.stringify({ api_url: "https://api.test", api_key: "k_test" }) + "\n",
    );
    // Mock /auth/me.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/auth/me")) {
          return new Response(
            JSON.stringify({
              user_id: 1,
              username: "alice",
              email: null,
              name: null,
              repos: [],
              onboarding_complete: true,
            }),
            { status: 200 },
          );
        }
        throw new Error(`unexpected fetch: ${url}`);
      }),
    );

    const target = join(tmp, "space");
    const { createCommand: cc } = await import("../commands/create.js");
    const exit = await cc.run(["space"], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);

    // Complete repo-local identity is set for later protocol-effect commits.
    const localEmail = spawnSync(
      "git",
      ["-C", target, "config", "--local", "user.email"],
      { encoding: "utf-8" },
    ).stdout.trim();
    const localName = spawnSync(
      "git",
      ["-C", target, "config", "--local", "user.name"],
      { encoding: "utf-8" },
    ).stdout.trim();
    expect(localEmail).toBe("person:alice@ideaspaces");
    expect(localName).toBe("alice");

    // Initial commit author email matches.
    const author = spawnSync(
      "git",
      ["-C", target, "log", "-1", "--format=%ae"],
      { encoding: "utf-8" },
    ).stdout.trim();
    expect(author).toBe("person:alice@ideaspaces");
  });

  it("does not touch local git config when not logged in", async () => {
    // No credentials.json. fetch is also unstubbed so any call would throw,
    // catching a regression where the helper tries to call /auth/me anyway.
    const target = join(tmp, "space");
    const { createCommand: cc } = await import("../commands/create.js");
    const exit = await cc.run(["space"], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);

    // No local user.email set — git exits non-zero on missing key.
    const localEmail = spawnSync(
      "git",
      ["-C", target, "config", "--local", "--get", "user.email"],
      { encoding: "utf-8" },
    );
    expect(localEmail.status).not.toBe(0);
  });

  it("does not set identity when /auth/me returns empty username", async () => {
    // Logged in but onboarding incomplete: server returns username "".
    // Falsy guard skips the runGit call; create still scaffolds.
    const credsDir = join(tmp, ".ideaspaces");
    await fs.mkdir(credsDir, { recursive: true });
    await fs.writeFile(
      join(credsDir, "credentials.json"),
      JSON.stringify({ api_url: "https://api.test", api_key: "k_test" }) + "\n",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            user_id: 1,
            username: "",
            email: null,
            name: null,
            repos: [],
            onboarding_complete: false,
          }),
          { status: 200 },
        ),
      ),
    );

    const target = join(tmp, "space");
    const { createCommand: cc } = await import("../commands/create.js");
    const exit = await cc.run(["space"], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    const localEmail = spawnSync(
      "git",
      ["-C", target, "config", "--local", "--get", "user.email"],
      { encoding: "utf-8" },
    );
    expect(localEmail.status).not.toBe(0);
  });

  it("does not block scaffolding when fetchAuthMe throws (transient network)", async () => {
    // Logged in, but the auth call fails. Scaffold should still complete;
    // local user.email is just left untouched (publish recovers later).
    const credsDir = join(tmp, ".ideaspaces");
    await fs.mkdir(credsDir, { recursive: true });
    await fs.writeFile(
      join(credsDir, "credentials.json"),
      JSON.stringify({ api_url: "https://api.test", api_key: "k_test" }) + "\n",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("simulated network failure");
      }),
    );

    const target = join(tmp, "space");
    const { createCommand: cc } = await import("../commands/create.js");
    const exit = await cc.run(["space"], {}, { ...baseGlobal, yes: true });
    expect(exit).toBe(0);
    // Scaffold landed.
    expect(existsSync(join(target, "_agent", "agreement.md"))).toBe(true);
    // Identity not set (we never reached the runGit config call).
    const localEmail = spawnSync(
      "git",
      ["-C", target, "config", "--local", "--get", "user.email"],
      { encoding: "utf-8" },
    );
    expect(localEmail.status).not.toBe(0);
  });

  it("does not hang scaffolding when fetchAuthMe is slow (timeout fires)", async () => {
    // Logged in, but the API hangs forever. Without a timeout, `create`
    // would block indefinitely on the /auth/me round-trip. Verify the
    // built-in timeout aborts and falls through to silent-no-op.
    const credsDir = join(tmp, ".ideaspaces");
    await fs.mkdir(credsDir, { recursive: true });
    await fs.writeFile(
      join(credsDir, "credentials.json"),
      JSON.stringify({ api_url: "https://api.test", api_key: "k_test" }) + "\n",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn((_input: string | URL | Request, init?: RequestInit) => {
        // Honor the AbortSignal so the timeout actually unblocks the test.
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          });
        });
      }),
    );

    // create's call passes timeoutMs: 2000, so AbortError fires by ~2s.
    // Allow native Windows scaffolding overhead while keeping a strict bound
    // that catches a regression where the request timeout stops working.
    const { createCommand: cc } = await import("../commands/create.js");
    const start = Date.now();
    const exit = await cc.run(["space"], {}, { ...baseGlobal, yes: true });
    const elapsed = Date.now() - start;
    expect(exit).toBe(0);
    expect(elapsed).toBeLessThan(4500);
  }, 8_000);

  describe("ideaspaces create --home", () => {
    it("plans a Home scaffold with an Agreement and empty home.map.md when --yes is absent", async () => {
      const target = join(tmp, "my-home");
      const captured = await captureStdout(() =>
        createCommand.run([], { home: target }, baseGlobal),
      );
      expect(captured.exit).toBe(0);
      const data = JSON.parse(captured.out);
      expect(data).toMatchObject({
        target,
        home: true,
        contract: "agreement",
      });
      expect(data.plan.some((step: any) => step.path && step.path.endsWith("home.map.md"))).toBe(true);
      expect(existsSync(join(target, "home.map.md"))).toBe(false);
    });

    it("scaffolds Home with Agreement and empty home.map.md with --yes, and map prints empty Map", async () => {
      const target = join(tmp, "my-home");
      const { createCommand: cc } = await import("../commands/create.js");
      const exit = await cc.run([], { home: target }, { ...baseGlobal, yes: true });
      expect(exit).toBe(0);

      // Files materialized
      expect(existsSync(join(target, "_agent", "agreement.md"))).toBe(true);
      expect(existsSync(join(target, "home.map.md"))).toBe(true);
      expect(existsSync(join(target, "CLAUDE.md"))).toBe(true);
      expect(existsSync(join(target, ".gitignore"))).toBe(true);
      expect(existsSync(join(target, ".gitattributes"))).toBe(true);

      const agreement = await fs.readFile(join(target, "_agent", "agreement.md"), "utf-8");
      expect(agreement).toContain("name: Agreement — Home");
      expect(agreement).toContain(`agreement: ${KNOWLEDGE_REFERENCE}`);

      const homeMap = await fs.readFile(join(target, "home.map.md"), "utf-8");
      expect(homeMap).toContain("name: Home");
      expect(homeMap).toContain("roots: []");
      expect(homeMap).toContain("members: []");

      // Running ideaspaces map on that folder prints empty Map, not derived tree
      const { mapCommand: mc } = await import("../commands/map.js");
      const mapResult = await captureStdout(() =>
        mc.run([target], {}, { ...baseGlobal, json: false, quiet: false }),
      );
      expect(mapResult.exit).toBe(0);
      expect(mapResult.out).toContain("Space Map (home.map.md)");
      expect(mapResult.out).toContain("Roots (0):");
      expect(mapResult.out).toContain("(empty Map)");
      expect(mapResult.out).toContain("Members (0):");
      expect(mapResult.out).toContain("(no members)");
      expect(mapResult.out).not.toContain("Derived Map");

      // Running navigate names the Space by home.map.md
      const navResult = await captureStdout(() =>
        navigateCommand.run([target], {}, baseGlobal),
      );
      expect(navResult.exit).toBe(0);
      const navData = JSON.parse(navResult.out);
      expect(navData.space).toBe("home.map.md");
      expect(navData.text).toContain("space: home.map.md");
    });

    it("scaffolds a neutral Home: three goal prompts, a neutral Map summary and the first-conversation skill", async () => {
      const target = join(tmp, "fresh-home");
      const plan = await captureStdout(() => createCommand.run([], { home: target }, baseGlobal));
      expect(JSON.parse(plan.out).plan.some((step: { path?: string }) =>
        step.path?.endsWith(join("_agent", "skills", "first-conversation.md")))).toBe(true);

      const { createCommand: cc } = await import("../commands/create.js");
      const applied = await captureStdout(() => cc.run([], { home: target }, { ...baseGlobal, yes: true }));
      expect(applied.exit).toBe(0);
      const result = JSON.parse(applied.out);
      expect(result.root_node_id).toMatch(/^n_[0-9a-f]{24}$/);

      const agreement = await fs.readFile(join(target, "_agent", "agreement.md"), "utf-8");
      const fields = parseFrontmatter(agreement)!;
      expect(fields.root_node_id).toBe(result.root_node_id);
      expect(String(fields.summary)).toContain("A prompt");
      for (const heading of ["What this place is", "What we hold here", "What we want to accomplish"]) {
        expect(agreement).toMatch(new RegExp(`^## ${heading}\\n\\n_A prompt\\.`, "m"));
      }
      const homeMap = await fs.readFile(join(target, "home.map.md"), "utf-8");
      // Nobody's team purpose ships in a stranger's Home: not in the Agreement, the Map or CLAUDE.md.
      for (const text of [agreement, homeMap, await fs.readFile(join(target, "CLAUDE.md"), "utf-8")]) {
        for (const team of ["explore how to explore", "old shell", "from the Desktop", "ports out", "code repos", "Tier"]) {
          expect(text).not.toContain(team);
        }
      }
      expect(parseFrontmatter(homeMap)!.summary).toBe("Everything this folder holds. Each space here is its own repo, pinned by identity and commit, never copied in.");

      const skill = await fs.readFile(join(target, "_agent", "skills", "first-conversation.md"), "utf-8");
      const skillFields = parseFrontmatter(skill)!;
      expect(skillFields.name).toBe("first-conversation");
      expect(String(skillFields.description)).toMatch(/^A fresh Space's first conversation, with no agent\./);
      expect(skill).toContain("`ideaspaces create <name> --agent --yes`. It becomes `agents/<name>`.");
      expect(skill).toContain("ideaspaces create <name> --yes");
      expect(skill).not.toContain("create agents/"); // an agent's name cannot hold a path: create refuses it
      expect(skill).toContain("ideaspaces map add home.map.md --position . --checkout <path>");
      expect(skill).toContain("no name, date or detail they\ndid not give");
      expect(skill).toContain("Write nothing until the person\nsays yes in words.");

      // The skill is committed with the scaffold, so a fresh Home starts clean.
      const status = spawnSync("git", ["-C", target, "status", "--porcelain"], { encoding: "utf-8" });
      expect(status.stdout.trim()).toBe("");
      const tracked = spawnSync("git", ["-C", target, "ls-files"], { encoding: "utf-8" }).stdout.split("\n");
      expect(tracked).toContain("_agent/skills/first-conversation.md");

      // The agent command the skill teaches works as written, from Home's agents/ folder; the path form does not.
      const refused = await captureStdout(() => cc.run(["agents/Reviewer"], { agent: true }, { ...baseGlobal, yes: true }));
      expect(refused.exit).toBe(5);
      await fs.mkdir(join(target, "agents"));
      process.chdir(join(target, "agents"));
      const made = await captureStdout(() => cc.run(["Reviewer"], { agent: true }, { ...baseGlobal, yes: true }));
      expect(made.exit).toBe(0);
      expect(parseFrontmatter(await fs.readFile(join(target, "agents", "Reviewer", "_agent", "agreement.md"), "utf-8"))!.name).toBe("Agreement — Reviewer");
    });

    it("keeps an existing first-conversation skill on create --home", async () => {
      const target = join(tmp, "home-with-skill");
      await fs.mkdir(join(target, "_agent", "skills"), { recursive: true });
      await fs.writeFile(join(target, "_agent", "skills", "first-conversation.md"), "mine\n");
      const plan = await captureStdout(() => createCommand.run([], { home: target }, baseGlobal));
      expect(JSON.parse(plan.out).plan.some((step: { path?: string }) => step.path?.endsWith("first-conversation.md"))).toBe(false);
      const { createCommand: cc } = await import("../commands/create.js");
      expect(await cc.run([], { home: target }, { ...baseGlobal, yes: true })).toBe(0);
      expect(await fs.readFile(join(target, "_agent", "skills", "first-conversation.md"), "utf-8")).toBe("mine\n");
    });

    it("refuses to scaffold Home in a code repo", async () => {
      const target = join(tmp, "repo");
      await fs.mkdir(target);
      await fs.writeFile(join(target, "package.json"), "{}");
      const { createCommand: cc } = await import("../commands/create.js");
      const captured = await captureStdout(() =>
        cc.run([], { home: target }, { ...baseGlobal, yes: true }),
      );
      expect(captured.exit).toBe(5);
      expect(existsSync(join(target, "_agent"))).toBe(false);
      expect(existsSync(join(target, "home.map.md"))).toBe(false);
    });

    it("does not overwrite an existing home.map.md on create --home", async () => {
      const target = join(tmp, "existing-home");
      await fs.mkdir(target);
      const existingMapContent = "---\nname: Existing Home\nsummary: Custom.\nmap:\n  roots: []\n  members: []\n---\n# Existing\n";
      await fs.writeFile(join(target, "home.map.md"), existingMapContent);

      const plan = await captureStdout(() => createCommand.run([], { home: target }, baseGlobal));
      expect(plan.exit).toBe(0);
      expect(JSON.parse(plan.out).plan.some((step: { path?: string }) => step.path?.endsWith("home.map.md"))).toBe(false);

      const { createCommand: cc } = await import("../commands/create.js");
      const exit = await cc.run([], { home: target }, { ...baseGlobal, yes: true });
      expect(exit).toBe(0);

      const mapAfter = await fs.readFile(join(target, "home.map.md"), "utf-8");
      expect(mapAfter).toBe(existingMapContent);
    });

    it("refuses --home with --foundation before writing an inconsistent contract", async () => {
      const target = join(tmp, "invalid-home");
      const captured = await captureStdout(() =>
        createCommand.run([], { home: target, foundation: true }, { ...baseGlobal, yes: true }),
      );
      expect(captured.exit).toBe(5);
      expect(existsSync(target)).toBe(false);
    });

    it("refuses when both positional target and --home <dir> are provided", async () => {
      const { createCommand: cc } = await import("../commands/create.js");
      const exit = await cc.run(["dir1"], { home: "dir2" }, { ...baseGlobal, yes: true });
      expect(exit).toBe(5);
    });
  });
});
