import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { promises as fs } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withFinalNewline, writeCommand } from "../commands/write.js";
import { lookCommand } from "../commands/look.js";
import type { GlobalFlags } from "../types.js";

const G: GlobalFlags = { json: true, quiet: true, yes: false, help: false };

let tmp: string;
let cwd: string;

function git(args: string[]): string {
  return spawnSync("git", args, { cwd: tmp, encoding: "utf-8" }).stdout.trim();
}

/** Run write, capturing the JSON result from stdout. */
async function writeCapture(args: string[], flags: Record<string, string | boolean>) {
  let out = "";
  const orig = process.stdout.write.bind(process.stdout);
  (process.stdout as any).write = (s: any) => {
    out += s;
    return true;
  };
  let exit: number;
  try {
    exit = await writeCommand.run(args, flags, G);
  } finally {
    (process.stdout as any).write = orig;
  }
  return { exit, result: out ? JSON.parse(out) : null };
}

beforeEach(async () => {
  tmp = realpathSync(await mkdtemp(join(tmpdir(), "is-cli-ifmatch-")));
  cwd = process.cwd();
  process.chdir(tmp);
  spawnSync("git", ["init", "-q", "-b", "main"], { cwd: tmp });
  spawnSync("git", ["config", "user.email", "t@e.com"], { cwd: tmp });
  spawnSync("git", ["config", "user.name", "T"], { cwd: tmp });
});

afterEach(async () => {
  process.chdir(cwd);
  await rm(tmp, { recursive: true, force: true });
});

describe("ideaspaces write — if_match optimistic concurrency", () => {
  it("returns the content sha on create, usable as the next if_match", async () => {
    const { exit, result } = await writeCapture(["a.md"], { content: "# A", name: "A" });
    expect(exit).toBe(0);
    expect(result.sha).toBe(git(["hash-object", "a.md"]));
  });

  it("updates when if_match matches — no --force needed", async () => {
    const first = await writeCapture(["a.md"], { content: "# A", name: "A" });
    const second = await writeCapture(["a.md"], {
      content: "# A v2",
      name: "A",
      "if-match": first.result.sha,
    });
    expect(second.exit).toBe(0);
    expect(second.result.sha).not.toBe(first.result.sha);
    expect(await fs.readFile(join(tmp, "a.md"), "utf-8")).toContain("# A v2");
  });

  it("refuses when if_match does not match the current content", async () => {
    await writeCapture(["a.md"], { content: "# A", name: "A" });
    const { exit } = await writeCapture(["a.md"], {
      content: "# clobber",
      name: "A",
      "if-match": "0000000000000000000000000000000000000000",
    });
    expect(exit).toBe(6);
    // The file is unchanged after a refused write.
    expect(await fs.readFile(join(tmp, "a.md"), "utf-8")).toContain("# A");
  });

  it("refuses --if-match when the file does not exist", async () => {
    const { exit } = await writeCapture(["ghost.md"], {
      content: "# ghost",
      name: "G",
      "if-match": "abc123",
    });
    expect(exit).toBe(6);
  });

  it("--force overrides an if_match mismatch", async () => {
    await writeCapture(["a.md"], { content: "# A", name: "A" });
    const { exit } = await writeCapture(["a.md"], {
      content: "# forced",
      name: "A",
      "if-match": "deadbeef",
      force: true,
    });
    expect(exit).toBe(0);
    expect(await fs.readFile(join(tmp, "a.md"), "utf-8")).toContain("# forced");
  });

  it("takes the id look prints as if-match, and says so when given look's sha256 revision", async () => {
    await fs.writeFile(join(tmp, "a.md"), "---\nname: A\n---\n# A\n\nOne.\n");
    spawnSync("git", ["add", "a.md"], { cwd: tmp });
    spawnSync("git", ["commit", "-qm", "seed"], { cwd: tmp });
    let out = "";
    const orig = process.stdout.write.bind(process.stdout);
    (process.stdout as any).write = (s: any) => { out += s; return true; };
    try { await lookCommand.run(["a.md"], { depth: "name" }, G); } finally { (process.stdout as any).write = orig; }
    const looked = JSON.parse(out);
    // The id look gives is the id write checks: the file's Git blob.
    expect(looked.if_match).toBe(git(["hash-object", "a.md"]));
    const saved = await writeCapture(["a.md"], { content: "# A\n\nTwo.", "if-match": looked.if_match });
    expect(saved.exit).toBe(0);
    // look's revision is a sha256 of what was read at one depth: refused, and the refusal says which id to use.
    const wrong = await writeCapture(["a.md"], { content: "# A\n\nThree.", "if-match": looked.target.revision });
    expect(wrong.exit).toBe(6);
    expect(wrong.result.message).toContain("is look's revision");
    expect(wrong.result.message).toContain("`if-match:` line of look");
  });

  it("keeps a file's final newline when the body arrives without one, and ends a new file with one", async () => {
    const created = await writeCapture(["a.md"], { content: "# A", name: "A" });
    expect(await fs.readFile(join(tmp, "a.md"), "utf-8")).toMatch(/# A\n$/);
    // A shell argument has lost its newline; the change is one line, not one line and the end of the file.
    const next = await writeCapture(["a.md"], { content: "# A\n\nChanged", "if-match": created.result.sha });
    expect(next.exit).toBe(0);
    expect(await fs.readFile(join(tmp, "a.md"), "utf-8")).toMatch(/Changed\n$/);
    // A file that never ended in a newline keeps ending without one.
    await fs.writeFile(join(tmp, "b.md"), "---\nname: B\n---\n# B");
    const b = await writeCapture(["b.md"], { content: "# B2", force: true });
    expect(b.exit).toBe(0);
    expect(await fs.readFile(join(tmp, "b.md"), "utf-8")).toMatch(/# B2$/);
  });

  it("changes one line when one line changed: quoted frontmatter kept, no empty block for a Note with no fields", async () => {
    await fs.writeFile(join(tmp, "q.md"), '---\nname: "Quoted Name"\n# a kept comment\nsummary:   spaced\n---\n# Q\n\nSilence is not a yes.\n');
    const ok = await writeCapture(["q.md"], { content: "# Q\n\nSilence is not a yes, ever.", "if-match": git(["hash-object", "q.md"]) });
    expect(ok.exit).toBe(0);
    expect(await fs.readFile(join(tmp, "q.md"), "utf-8"))
      .toBe('---\nname: "Quoted Name"\n# a kept comment\nsummary:   spaced\n---\n# Q\n\nSilence is not a yes, ever.\n');
    // A Note with no fields has no frontmatter block, written new or written over.
    await writeCapture(["plain.md"], { content: "# plain" });
    expect(await fs.readFile(join(tmp, "plain.md"), "utf-8")).toBe("# plain\n");
    await fs.writeFile(join(tmp, "bare.md"), "# bare\n");
    await writeCapture(["bare.md"], { content: "# changed", force: true });
    expect(await fs.readFile(join(tmp, "bare.md"), "utf-8")).toBe("# changed\n");
    // Setting a field still writes the block, and keeps the fields it was not told about.
    const named = await writeCapture(["bare.md"], { content: "# changed", name: "Bare", force: true });
    expect(named.exit).toBe(0);
    expect(await fs.readFile(join(tmp, "bare.md"), "utf-8")).toBe("---\nname: Bare\n---\n# changed\n");
  });

  it("withFinalNewline adds one only to a body that lacks it, for a new file or one that ended in one", () => {
    expect(withFinalNewline("x", null)).toBe("x\n");
    expect(withFinalNewline("x", "old\n")).toBe("x\n");
    expect(withFinalNewline("x", "old")).toBe("x");
    expect(withFinalNewline("x\n", "old")).toBe("x\n");
    expect(withFinalNewline("", "old\n")).toBe("");
  });
});
