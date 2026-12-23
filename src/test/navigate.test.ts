import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assembleContentAwareness,
  assembleContentFocus,
  renderContentAwareness,
  renderContentFocus,
} from "@ideaspaces/protocol";
import { navigateCommand } from "../commands/navigate.js";
import type { GlobalFlags } from "../types.js";

const G: GlobalFlags = { json: true, quiet: true, yes: false, help: false };

let tmp: string;
let reportedRepo: string;
let cwd: string;

function git(args: string[], dir = tmp): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf-8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Capture stdout bytes and any error text; parse stdout in JSON mode. */
async function runNavigate(
  args: string[],
  flags: Record<string, string | boolean> = {},
  global: GlobalFlags = G,
): Promise<any> {
  const out: string[] = [];
  const err: string[] = [];
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  (process.stdout as unknown as { write: typeof process.stdout.write }).write = ((s: string) => (out.push(String(s)), true)) as typeof process.stdout.write;
  (process.stderr as unknown as { write: typeof process.stderr.write }).write = ((s: string) => (err.push(String(s)), true)) as typeof process.stderr.write;
  let exit: number;
  try {
    exit = await navigateCommand.run(args, flags, global);
  } finally {
    (process.stdout as unknown as { write: typeof process.stdout.write }).write = origOut;
    (process.stderr as unknown as { write: typeof process.stderr.write }).write = origErr;
  }
  const stdout = out.join("");
  return {
    exit,
    data: global.json && stdout ? JSON.parse(stdout) : null,
    stdout,
    err: err.join(""),
  };
}

beforeEach(async () => {
  tmp = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-navigate-")));
  reportedRepo = process.platform === "win32" ? tmp.replaceAll("\\", "/") : tmp;
  cwd = process.cwd();
  process.chdir(tmp);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "t@e.com"]);
  git(["config", "user.name", "T"]);
  await fs.mkdir(join(tmp, "_agent"), { recursive: true });
  await fs.writeFile(join(tmp, "_agent", "foundation.md"), "---\nname: f\n---\nFoundation.\n");
  await fs.writeFile(join(tmp, "_agent", "now.md"), "---\nname: now\n---\nShipping the navigate command.\n");
  await fs.writeFile(join(tmp, "_agent", "purpose.md"), "---\nname: p\n---\nWhy we exist.\n");
  await fs.writeFile(join(tmp, "README.md"), "# Space\n");
  git(["add", "."]);
  git(["commit", "-q", "-m", "seed"]);
});

afterEach(async () => {
  process.chdir(cwd);
  await rm(tmp, { recursive: true, force: true });
});

describe("ideaspaces navigate", () => {
  it("renders the protocol Position bytes and preserves the output newline", async () => {
    const expectedPosition = [
      "Position:",
      `  repo: ${reportedRepo}`,
      "  cwd: .",
      "  space root: .",
      "  active _agent: .",
    ].join("\n");

    const { exit, data, stdout } = await runNavigate(["."]);
    expect(exit).toBe(0);
    expect(data.position).toBe(".");
    expect(data.root).toBe(tmp);
    expect(data.repoRoot).toBe(reportedRepo);
    expect(data.text.split("\n\n")[0]).toBe(expectedPosition);
    expect(data.text).toContain("Now:");
    expect(stdout.endsWith("\n")).toBe(true);

    const human = await runNavigate(["."], {}, { ...G, json: false });
    expect(human.stdout.startsWith(`${expectedPosition}\n\n`)).toBe(true);
    expect(human.stdout.endsWith("\n")).toBe(true);
  });

  it("derives ambient head and tail from the protocol placement renderer", async () => {
    const baseline = git(["rev-parse", "HEAD"]);
    git(["update-ref", "refs/ideaspaces/seen", baseline]);
    await fs.writeFile(join(tmp, "changed.md"), "# Changed\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "change"]);

    const manifest = await assembleContentAwareness({ position: tmp });
    expect(manifest?.status).toBe("ok");
    const head = renderContentAwareness(manifest!, { placement: "head" });
    const tail = renderContentAwareness(manifest!, { placement: "tail" });
    const { exit, data } = await runNavigate(["."]);

    expect(exit).toBe(0);
    expect(data.text).toBe(`${head}\n\n${tail}`);
    expect(head).not.toContain("Since last session");
    expect(tail).toContain("Since last session (1 changes):");
    expect(tail).not.toContain("Agent context:");
  });

  it("renders the protocol focus block without ambient authority or drift", async () => {
    await fs.writeFile(
      join(tmp, "_agent", "agreement.md"),
      "# Agreement\n\nAGREEMENT FULL SENTINEL\n",
    );
    await fs.writeFile(
      join(tmp, "_agent", "purpose.md"),
      "---\nsummary: Purpose handle.\n---\nPURPOSE BODY SENTINEL\n",
    );

    const expected = await assembleContentFocus({
      position: tmp,
      contractSource: "agreement",
    });
    expect(expected?.status).toBe("ok");
    const { exit, data } = await runNavigate(["."], { focus: true });

    expect(exit).toBe(0);
    expect(data.manifest).toMatchObject({
      kind: "content-focus",
      contractRole: "reference",
      contractSource: "agreement",
      position: { placement: "history" },
    });
    expect(data.text).toBe(renderContentFocus(expected!));
    expect(data.text).toContain("AGREEMENT FULL SENTINEL");
    expect(data.text).not.toContain("PURPOSE BODY SENTINEL");
    expect(data.text).not.toContain("Position:");
    expect(data.text).not.toContain("Now:");
    expect(data.text).not.toContain("Git:");

    for (const [flag, value] of [
      ["depth", "2"],
      ["mark-seen", true],
      ["workspace", tmp],
      ["mount", tmp],
      ["pullable", "notes:alice"],
      ["no-git", true],
    ] as const) {
      const incompatible = await runNavigate(["."], { focus: true, [flag]: value });
      expect(incompatible.exit).toBe(1);
      expect(incompatible.err).toContain(`--focus cannot be combined with --${flag}`);
    }

    await rm(join(tmp, "_agent", "agreement.md"));
    const unavailable = await runNavigate(["."], {
      focus: true,
      contract: "agreement",
    });
    expect(unavailable.exit).toBe(1);
    expect(unavailable.err).toContain("Contract source unavailable: agreement");
  });

  it("tracks position when navigating into a subdir (fractal contract from root)", async () => {
    await fs.mkdir(join(tmp, "sub"), { recursive: true });
    await fs.writeFile(join(tmp, "sub", "note.md"), "# Note\n");
    const { data } = await runNavigate(["sub"]);
    // The subdir has no _agent of its own, so the contract composes from the
    // root space — root stays the space root, position moves.
    expect(data.position).toBe("sub");
    expect(data.root).toBe(tmp);
    expect(data.text.split("\n\n")[0]).toBe(
      [
        "Position:",
        `  repo: ${reportedRepo}`,
        "  cwd: sub",
        "  space root: .",
        "  active _agent: .",
      ].join("\n"),
    );
  });

  it("distinguishes non-Content, non-directory, and missing paths", async () => {
    const agentContext = await runNavigate(["_agent"]);
    expect(agentContext.exit).toBe(1);
    expect(agentContext.err).toContain("Not a Content position");
    const file = await runNavigate(["_agent/now.md"]);
    expect(file.exit).toBe(1);
    expect(file.err).toContain("Not a directory");
    const missing = await runNavigate(["does/not/exist"]);
    expect(missing.exit).toBe(1);
    expect(missing.err).toContain("No such path");
  });

  it("surfaces missing-direction drift when purpose/now are absent", async () => {
    await rm(join(tmp, "_agent", "now.md"));
    await rm(join(tmp, "_agent", "purpose.md"));
    git(["add", "-A"]);
    git(["commit", "-q", "-m", "drop direction"]);
    const { data } = await runNavigate(["."]);
    expect(data.text).toContain("`_agent/now.md` not yet captured");
    expect(data.text).toContain("`_agent/purpose.md` not yet captured");
  });

  it("renders the local catalog + working set when --workspace is given", async () => {
    const ws = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-nav-ws-")));
    try {
      const child = join(ws, "childrepo");
      await fs.mkdir(child, { recursive: true });
      git(["init", "-q", "-b", "main"], child);
      git(["config", "user.email", "t@e.com"], child);
      git(["config", "user.name", "T"], child);
      git(["commit", "-q", "-m", "seed", "--allow-empty"], child);
      const { data } = await runNavigate(["."], { workspace: ws });
      expect(data.text).toContain("Repos in scope (local):");
      expect(data.text).toContain("childrepo (local-only)");
      expect(data.text).toContain("Working set:");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("renders no catalog without --workspace (no cwd default)", async () => {
    const { data } = await runNavigate(["."]);
    expect(data.text).not.toContain("Repos in scope");
    expect(data.text).not.toContain("Working set:");
  });

  it("warns and skips the catalog when --workspace is not a readable directory", async () => {
    const { data } = await runNavigate(["."], { workspace: join(tmp, "does-not-exist") });
    expect(data.text).toContain("--workspace is not a readable directory");
    expect(data.text).not.toContain("Repos in scope");
  });

  it("renders the remote pullable tier from --pullable", async () => {
    // tmp has no child repos → the local tier is empty, so only the pullable
    // tier shows: the caller passes the list it fetched via `catalog`.
    const { data } = await runNavigate(["."], { workspace: tmp, pullable: "team:acme.com,notes:alice" });
    expect(data.text).toContain("Pullable (remote — not yet local):");
    expect(data.text).toContain("  team (acme.com)");
    expect(data.text).toContain("  notes (alice)");
  });

  it("--no-git suppresses the compact Git line (caller renders its own state)", async () => {
    const withGit = await runNavigate(["."]);
    expect(withGit.data.text).toContain("Git: branch main");
    const noGit = await runNavigate(["."], { "no-git": true });
    expect(noGit.data.text).not.toContain("Git:");
  });

  it("renders the catalog + hint at a bare workspace folder (no _agent contract)", async () => {
    const ws = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-nav-bare-")));
    try {
      const child = join(ws, "childrepo");
      await fs.mkdir(child, { recursive: true });
      git(["init", "-q", "-b", "main"], child);
      git(["config", "user.email", "t@e.com"], child);
      git(["config", "user.name", "T"], child);
      git(["commit", "-q", "-m", "seed", "--allow-empty"], child);
      // ws has no _agent and isn't itself a git repo → a bare workspace folder.
      const { data } = await runNavigate([ws], { workspace: ws });
      expect(data.root).toBe(ws); // floor orientation is still rooted
      expect(data.text).toContain("Repos in scope (local):");
      expect(data.text).toContain("childrepo (local-only)");
      expect(data.text).toContain("Navigate into a repo below"); // the bare-folder hint
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("nudges to clone at an empty bare workspace folder (no repos yet)", async () => {
    const ws = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-nav-empty-")));
    try {
      // A fresh workspace folder — no child repos, no _agent, not a git repo.
      const { data } = await runNavigate([ws], { workspace: ws });
      expect(data.root).toBe(ws);
      expect(data.text).not.toContain("Repos in scope"); // nothing to list
      expect(data.text).toContain("no repos yet"); // the empty-folder hint, not "navigate into a repo below"
      expect(data.text).not.toContain("Navigate into a repo below");
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("reports position relative to the space root outside a git repo", async () => {
    // A space with an _agent/ but NOT a git repo (tmpdir isn't under git).
    const nogit = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-nav-nogit-")));
    try {
      await fs.mkdir(join(nogit, "_agent"), { recursive: true });
      await fs.writeFile(join(nogit, "_agent", "foundation.md"), "---\nname: f\n---\nF.\n");
      await fs.mkdir(join(nogit, "branch"), { recursive: true });
      const { data } = await runNavigate([join(nogit, "branch")]);
      expect(data.repoRoot).toBeNull();
      expect(data.root).toBe(nogit);
      // Must reflect the real position, not collapse to "." (the fixed bug).
      expect(data.position).toBe("branch");
      // The protocol Position renderer works outside git too; no repo line.
      expect(data.text.split("\n\n")[0]).toBe(
        [
          "Position:",
          "  cwd: branch",
          "  space root: .",
          "  active _agent: .",
        ].join("\n"),
      );
    } finally {
      await rm(nogit, { recursive: true, force: true });
    }
  });

  it("exposes the structured manifest in the JSON envelope", async () => {
    const { data } = await runNavigate(["."]);
    expect(data.manifest).toMatchObject({ kind: "content", spaceRoot: tmp });
    expect(data.manifest.contract.map((e: { name: string }) => e.name)).toContain("foundation");
    // Floor orientation carries an explicit null source and an empty contract.
    const ws = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-nav-mf-")));
    try {
      const bare = await runNavigate([ws]);
      expect(bare.data.manifest).toMatchObject({
        status: "ok",
        contractSource: null,
        contract: [],
      });
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("prefers Agreement when both entrypoints exist and permits explicit Foundation", async () => {
    await fs.writeFile(
      join(tmp, "_agent", "agreement.md"),
      "---\nsummary: Agreement summary.\n---\n# Agreement\n\nAGREEMENT BODY",
      "utf-8",
    );

    const normal = await runNavigate(["."]);
    expect(normal.exit).toBe(0);
    expect(normal.data.manifest.contractSource).toBe("agreement");
    expect(normal.data.text).toContain("AGREEMENT BODY");
    expect(normal.data.manifest.contract.map((entry: { name: string }) => entry.name))
      .not.toContain("foundation");

    const comparison = await runNavigate(["."], { contract: "foundation" });
    expect(comparison.exit).toBe(0);
    expect(comparison.data.manifest.contractSource).toBe("foundation");
    expect(comparison.data.text).not.toContain("AGREEMENT BODY");
    expect(comparison.data.manifest.contract.map((entry: { name: string }) => entry.name))
      .toContain("foundation");
  });

  it("rejects invalid or unavailable explicit contract choices", async () => {
    const invalid = await runNavigate(["."], { contract: "other" });
    expect(invalid.exit).toBe(1);
    expect(invalid.err).toContain("--contract must be");

    const unavailable = await runNavigate(["."], { contract: "agreement" });
    expect(unavailable.exit).toBe(1);
    expect(unavailable.err).toContain("Contract source unavailable: agreement");
  });

  it("shows the full contract stack and inherited skills at a branch", async () => {
    await fs.mkdir(join(tmp, "_agent", "skills"), { recursive: true });
    await fs.writeFile(
      join(tmp, "_agent", "skills", "review.md"),
      "---\nname: review\nsummary: Root review procedure.\n---\nR.\n",
    );
    await fs.mkdir(join(tmp, "branch", "_agent"), { recursive: true });
    await fs.writeFile(
      join(tmp, "branch", "_agent", "guide.md"),
      "---\nname: guide\nsummary: Branch guide.\n---\nG.\n",
    );
    const { data } = await runNavigate(["branch"]);
    // Branch-level contract entries are annotated with their composing level.
    expect(data.text).toContain("guide (branch/) — Branch guide.");
    // A root skill reaches the branch — inherited along the path, where the
    // legacy block showed nothing at a position without its own _agent/skills.
    expect(data.text).toContain("review — Root review procedure.");
  });

  it("keeps the forest handles between the stable block and the drift tail", async () => {
    const ws = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-nav-order-")));
    try {
      const child = join(ws, "childrepo");
      await fs.mkdir(child, { recursive: true });
      git(["init", "-q", "-b", "main"], child);
      git(["config", "user.email", "t@e.com"], child);
      git(["config", "user.name", "T"], child);
      git(["commit", "-q", "-m", "seed", "--allow-empty"], child);
      const { data } = await runNavigate(["."], { workspace: ws });
      const t: string = data.text;
      // Handle-depth index order: stable block → forest handles → drift tail.
      expect(t.indexOf("Working set:")).toBeGreaterThan(t.indexOf("Now:"));
      expect(t.indexOf("Repos in scope (local):")).toBeGreaterThan(t.indexOf("Working set:"));
      expect(t.indexOf("Git: branch")).toBeGreaterThan(t.indexOf("Repos in scope (local):"));
    } finally {
      await rm(ws, { recursive: true, force: true });
    }
  });

  it("--depth probes the map: summaries at level 1, name-rung outline below", async () => {
    await fs.mkdir(join(tmp, "research", "deep"), { recursive: true });
    await fs.writeFile(
      join(tmp, "research", "README.md"),
      "---\nname: Research\nsummary: EU landscape sweep.\n---\n# R\n",
    );
    await fs.writeFile(join(tmp, "research", "notes.md"), "# Notes\n");
    await fs.writeFile(join(tmp, "research", "deep", "more.md"), "# More\n");

    // Default stays the depth-1 ambient orientation — no outline.
    // Protocol 0.33.0 (#105) takes file counts out of the stable head: a folder line is its name and summary.
    const ambient = await runNavigate(["."]);
    expect(ambient.data.text).toContain("research/ — EU landscape sweep.");
    expect(ambient.data.text).not.toContain("deep/");

    const probed = await runNavigate(["."], { depth: "2" });
    expect(probed.data.text).toContain("research/ — EU landscape sweep.");
    expect(probed.data.text).toContain("    deep/");
    expect(probed.data.text).toContain("    notes.md");
    // The manifest carries the probe structurally too.
    expect(probed.data.manifest.tree.entries[0].children).toMatchObject([
      { name: "deep", kind: "directory" },
      { name: "notes.md", kind: "markdown" },
    ]);
  });

  it("only persists the seen marker with --mark-seen", async () => {
    const ref = () => spawnSync("git", ["-C", tmp, "rev-parse", "--verify", "--quiet", "refs/ideaspaces/seen"], { encoding: "utf-8" }).stdout.trim();
    await runNavigate(["."]);
    expect(ref()).toBe(""); // read-only navigate leaves no marker
    await runNavigate(["."], { "mark-seen": true });
    expect(ref()).toBe(git(["rev-parse", "HEAD"]));
  });

  it("names the Space by *.map.md when a curated Map exists at the position", async () => {
    await fs.writeFile(
      join(tmp, "home.map.md"),
      "---\nname: Home\nsummary: The Space.\nmap:\n  roots: []\n  members: []\n---\n# Home\n",
    );

    const normal = await runNavigate(["."]);
    expect(normal.exit).toBe(0);
    expect(normal.data.space).toBe("home.map.md");
    expect(normal.data.text).toContain("  space: home.map.md\n");

    const human = await runNavigate(["."], {}, { ...G, json: false });
    expect(human.exit).toBe(0);
    expect(human.stdout).toContain("  space: home.map.md\n");

    const focus = await runNavigate(["."], { focus: true });
    expect(focus.exit).toBe(0);
    expect(focus.data.space).toBe("home.map.md");
    expect(focus.data.text).toContain("  space: home.map.md\n");
  });
});

describe("navigate and look walk up to every Agreement above (protocol 0.40.0)", () => {
  // The protocol renders a folder above the root whole, with `/` on every system.
  const shown = (path: string) => path.replaceAll("\\", "/");
  async function nested(outer: string): Promise<{ base: string; inner: string }> {
    const base = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-walk-")));
    await fs.mkdir(join(base, "_agent"), { recursive: true });
    await fs.writeFile(join(base, "_agent", "agreement.md"), outer);
    const inner = join(base, "repo");
    await fs.mkdir(inner);
    await fs.writeFile(join(inner, "README.md"), "# A repository with no _agent\n");
    git(["init", "-q", "-b", "main"], inner);
    return { base, inner };
  }

  it("gives a repository with no _agent/ of its own the Agreement above it", async () => {
    const { base, inner } = await nested("---\nname: Outer\nsummary: Outer terms.\n---\n# Outer\nOUTER-WALK-SENTINEL\n");
    try {
      process.chdir(inner);
      const human = await runNavigate(["."], {}, { ...G, json: false });
      expect(human.exit).toBe(0);
      expect(human.stdout).toContain("OUTER-WALK-SENTINEL");
      expect(human.stdout).toContain(`  agreement (${shown(base)}/) [full]:`);
      const { lookCommand } = await import("../commands/look.js");
      const out: string[] = [];
      const write = process.stdout.write.bind(process.stdout);
      (process.stdout as unknown as { write: typeof process.stdout.write }).write = ((s: string) => (out.push(String(s)), true)) as typeof process.stdout.write;
      try { expect(await lookCommand.run(["README.md"], {}, { ...G, json: false })).toBe(0); }
      finally { (process.stdout as unknown as { write: typeof process.stdout.write }).write = write; }
      // look's short frame names the nearest terms, here the Agreement above, relative to the repository.
      expect(out.join("")).toContain("Terms here (reference, not yours): ../_agent/agreement.md — read it in full before writing here.");
    } finally {
      process.chdir(tmp);
      await rm(base, { recursive: true, force: true });
    }
  });

  it("names a broken Agreement above and stays at floor, rather than failing", async () => {
    const { base, inner } = await nested("---\ncontext: [broken\n---\n# Broken\n");
    try {
      process.chdir(inner);
      const human = await runNavigate(["."], {}, { ...G, json: false });
      expect(human.exit).toBe(0);
      expect(human.stdout).toContain(`Couldn't read ${shown(join(base, "_agent", "agreement.md"))} (agreement_frontmatter_malformed). Look at it to see why.`);
    } finally {
      process.chdir(tmp);
      await rm(base, { recursive: true, force: true });
    }
  });
});
