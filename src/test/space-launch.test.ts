import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { threadsCommand } from "../commands/threads.js";
import { assembleSpaceLaunchText } from "../local/space-launch.js";
import { appendPost as appendPostNow, createThread } from "../local/threads.js";

/**
 * A launch from a Space's home, with no Thread (AX, v26 msg_d3dd2542; the human, msg_fe29ac3d): the same four parts a
 * Thread's launch reads, from the Space.
 */
vi.setConfig({ testTimeout: 90_000 });
const ROOT_ID = "n_0123456789abcdef01234567";
const temp: string[] = [];
const originalHome = process.env.HOME;
const originalCwd = process.cwd();
afterEach(() => { process.chdir(originalCwd); process.env.HOME = originalHome; for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

let lastStamp = 0;
const appendPost: typeof appendPostNow = (dir, options) => {
  while (Date.now() <= lastStamp) { /* a fresh millisecond */ }
  lastStamp = Date.now();
  return appendPostNow(dir, options);
};
const git = (dir: string, ...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

function space() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "space-launch-"))); temp.push(dir);
  process.env.HOME = dir;
  mkdirSync(join(dir, "_agent", "skills"), { recursive: true });
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Garden\nsummary: The garden's Space.\nroot_node_id: ${ROOT_ID}\n---\n# Garden\nSPACE-TERMS: we grow beans. Words as [the words](words.md) say.\n`);
  writeFileSync(join(dir, "_agent", "words.md"), "---\nname: Words\n---\nWORDS-BODY: a row is a row.\n");
  writeFileSync(join(dir, "_agent", "skills", "plant-a-row.md"), "---\nname: plant-a-row\ndescription: Use when planting. Dig, sow, water.\n---\nSKILL-BODY-NOT-LOADED\n");
  for (const name of ["AX", "Scout"]) {
    mkdirSync(join(dir, "agents", name.toLowerCase(), "_agent"), { recursive: true });
    writeFileSync(join(dir, "agents", name.toLowerCase(), "_agent", "agreement.md"), `---\nname: Agreement — ${name}\nsummary: ${name}.\nagreement: agent:repo:n_0935a5df1f883eeb60bcdfbb\n---\n`);
  }
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "Test"); git(dir, "config", "user.email", "test@example.test");
  const beans = createThread("2026-12-07-beans", "Beans", dir).path;
  appendPost(beans, { body: "How many rows?", name: "Rows of beans", author: "human", to: ["AX"] });
  const peas = createThread("2026-12-07-peas", "Peas", dir).path;
  appendPost(peas, { body: "Sown.", author: "Scout" });
  return { dir, beans, peas };
}

describe("a launch from a Space's home (threads home-text)", () => {
  it("reads the four parts in order: the Space's Agreement whole and its skills one line each, who's here, For you across Threads, the Threads that moved", () => {
    const s = space();
    const result = assembleSpaceLaunchText({ cwd: s.dir, facts: { you: "AX" } });
    const at = (text: string) => result.text.indexOf(text);
    expect(result.schema).toBe("ideaspaces.space.launch-text.v1");
    expect(result.text.startsWith('[Launch: "Garden", the Space this session is launched from, with no Thread, as of ')).toBe(true);
    const parts = ["[Part 1 of 4: What this place is about]", "[Part 2 of 4: Who's here]", "[Part 3 of 4: What happens, and what needs me]", "[Part 4 of 4: Subthreads]", "The rest: "].map(at);
    expect(parts.every((value, i) => value > (i ? parts[i - 1]! : 0))).toBe(true);
    // Head: the Agreement whole; the skills one line each, never their bodies.
    expect(result.text).toContain("SPACE-TERMS: we grow beans.");
    expect(result.agreement).toBe("whole");
    expect(result.text).toContain(`- plant-a-row — "Use when planting. Dig, sow, water." (${join(s.dir, "_agent", "skills", "plant-a-row.md")})`);
    expect(result.text).not.toContain("SKILL-BODY-NOT-LOADED");
    // A Note the Agreement links for its terms comes whole, right after it, and the head counts it.
    expect(at("WORDS-BODY: a row is a row.")).toBeGreaterThan(at("SPACE-TERMS"));
    expect(at("WORDS-BODY")).toBeLessThan(at("Skills (1)"));
    expect(result.head.parts.map((part) => [part.kind, part.path])).toEqual([["agreement", join(s.dir, "_agent", "agreement.md")], ["linked", join(s.dir, "_agent", "words.md")]]);
    expect(result.head.bytes).toBeGreaterThan(result.head.parts.reduce((sum, part) => sum + part.bytes, 0));
    // Who's here: the person, you, then the Space's agents by name.
    expect(result.text).toContain("- human: the person\n- AX: you\n- Scout");
    // For you: the ask to AX in beans, with its Thread.
    expect(result.for_you).toEqual({ asks: 1, replies: 0 });
    expect(result.text).toMatch(/^- asks you, open: msg_[0-9a-f-]+ in 2026-12-07-beans from human — "Rows of beans"$/m);
    expect(at("- asks you, open:")).toBeGreaterThan(parts[2]!);
    // Subthreads: the Threads that moved, newest first.
    expect(result.threads).toEqual({ total: 2, moved: 2, listed: 2 });
    expect(at(`- ${s.peas}: Peas (open, 1 post,`)).toBeLessThan(at(`- ${s.beans}: Beans (open, 1 post,`));
    expect(result.text).toContain("The rest: every Thread (2): `ideaspaces threads list`.");
  });

  it("says who you are isn't known without facts or --pov, and names the Space's Map in the rest when given", () => {
    const s = space();
    expect(() => assembleSpaceLaunchText({ cwd: join(s.dir, "nowhere") })).toThrow(`No folder at ${join(s.dir, "nowhere")}: --space names a folder of the Space`);
    const result = assembleSpaceLaunchText({ cwd: s.dir, map: join(s.dir, "home.map.md") });
    expect(result.text).toContain("For you: who you are isn't known to this launch");
    expect(result.for_you).toBeNull();
    expect(result.text).toContain(`The rest: the Space's Map: ${join(s.dir, "home.map.md")}; read it with \`ideaspaces map read ${join(s.dir, "home.map.md")}\`; every Thread (2)`);
  });

  it("is a threads verb with its own flags, and refuses a Thread or a post", async () => {
    const s = space();
    process.chdir(s.dir);
    const out: string[] = [], err: string[] = [];
    const write = process.stdout.write, error = process.stderr.write;
    process.stdout.write = ((chunk: string) => { out.push(String(chunk)); return true; }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string) => { err.push(String(chunk)); return true; }) as typeof process.stderr.write;
    try {
      expect(await threadsCommand.run(["home-text"], { facts: JSON.stringify({ you: "AX" }) }, { json: true } as never)).toBe(0);
      expect(JSON.parse(out.join(""))).toMatchObject({ schema: "ideaspaces.space.launch-text.v1", for_you: { asks: 1 } });
      expect(await threadsCommand.run(["home-text", "2026-12-07-beans"], {}, { json: true } as never)).toBe(1);
      expect(err.join("")).toContain("takes no Thread");
    } finally {
      process.stdout.write = write; process.stderr.write = error;
    }
  });
});
