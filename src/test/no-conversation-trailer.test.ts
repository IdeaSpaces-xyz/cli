// A commit travels with a push, so no writer puts a conversation number in one on its own.
// `commit --conversation <id>` still works for a caller that passes it, and the help does not offer it.
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { commitCommand } from "../commands/commit.js";
import { postCommand } from "../commands/post.js";
import { threadsCommand } from "../commands/threads.js";
import { writeCommand } from "../commands/write.js";
import { createThread } from "../local/threads.js";

const CONVERSATION = "conversation-fixture-7f3a";
const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function space() {
  const dir = mkdtempSync(join(tmpdir(), "is-no-conversation-")); temp.push(dir);
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Fixture\nsummary: Test\n---\n");
  createThread("t", "T", dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "Fixture Person");
  git(dir, "config", "user.email", "fixture@example.org");
  git(dir, "config", "commit.gpgsign", "false");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "fixture");
  return dir;
}

/** Run one command in `dir` as a host that has a conversation id in its environment would. */
async function inConversation(dir: string, run: () => Promise<number>) {
  const old = process.cwd();
  const keys = ["IDEASPACES_CONVERSATION", "CLAUDE_CODE_SESSION_ID"] as const;
  const previous = keys.map((key) => process.env[key]);
  const write = process.stdout.write; const errWrite = process.stderr.write;
  process.chdir(dir);
  for (const key of keys) process.env[key] = CONVERSATION;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try { return await run(); }
  finally {
    process.stdout.write = write; process.stderr.write = errWrite; process.chdir(old);
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
  }
}

const GLOBAL = { json: true, quiet: true, yes: false, help: false };

const writers: Array<[string, () => Promise<number>]> = [
  ["threads post", () => threadsCommand.run(["post", "t"], { author: "Tester", message: "Hello" }, GLOBAL)],
  ["post", () => postCommand.run(["t"], { author: "Tester", message: "Hello" }, GLOBAL)],
  ["post --new", () => postCommand.run([], { new: "u", name: "U", author: "Tester" }, GLOBAL)],
  ["write --history", () => writeCommand.run(["notes/a.md"], { content: "# A", name: "A", history: true }, GLOBAL)],
];

describe("no commit carries a conversation number on its own", { timeout: 20_000 }, () => {
  it.each(writers)("%s", async (_name, run) => {
    const dir = space();
    const before = git(dir, "rev-parse", "HEAD");
    expect(await inConversation(dir, run)).toBe(0);
    expect(git(dir, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(dir, "log", "--format=%B", `${before}..HEAD`)).not.toMatch(/Conversation:/i);
    for (const file of git(dir, "diff", "--name-only", before, "HEAD").split("\n")) {
      expect(readFileSync(join(dir, file), "utf8")).not.toContain(CONVERSATION);
    }
  });

  it("commit", async () => {
    const dir = space();
    writeFileSync(join(dir, "a.md"), "A\n");
    git(dir, "add", "a.md");
    expect(await inConversation(dir, () => commitCommand.run(["a.md"], { m: "Save" }, GLOBAL))).toBe(0);
    expect(git(dir, "log", "-1", "--format=%B")).toBe("Save");
  });

  it("commit's help does not offer --conversation", () => {
    expect([commitCommand.usage, ...(commitCommand.examples ?? [])].join("\n")).not.toContain("--conversation");
  });
});
