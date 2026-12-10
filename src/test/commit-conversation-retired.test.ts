import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { catalogFlagError } from "../agent-tools/flags.js";
import { commitCommand } from "../commands/commit.js";

// A commit travels with a push, so it takes no conversation number.
const BUNDLE = resolve("bundle/ideaspaces.js");

it("commit knows no --conversation, and offers none", () => {
  expect(catalogFlagError("commit", [], { conversation: "sess_9" })).toContain("Unknown flag for commit: --conversation");
  expect([commitCommand.usage, ...(commitCommand.examples ?? [])].join("\n")).not.toContain("--conversation");
});

it.skipIf(!existsSync(BUNDLE))("refuses it and commits nothing (requires npm run build)", () => {
  const dir = mkdtempSync(join(tmpdir(), "cli-commit-conversation-"));
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.test" } }).trim();
    git("init", "-q");
    writeFileSync(join(dir, "a.md"), "A\n");
    git("add", "a.md");
    git("commit", "-q", "-m", "first");
    writeFileSync(join(dir, "b.md"), "B\n");
    git("add", "b.md");
    const head = git("rev-parse", "HEAD");
    const result = spawnSync(process.execPath, [BUNDLE, "commit", "-m", "x", "b.md", "--conversation", "sess_9"], { cwd: dir, encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown flag for commit: --conversation");
    expect(git("rev-parse", "HEAD")).toBe(head);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
