import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { lookCommand } from "../commands/look.js";
import { navigateCommand } from "../commands/navigate.js";
import { LAUNCH_MAP_ENV, launchMapEnv, looksLikeMapAddress } from "../local/address-read.js";
import { APP_READ_TOOLS, loadMapOrientation, MapBudgetError } from "../local/map-orientation.js";
import { relabeller } from "../local/map-look.js";
import type { CommandDef, GlobalFlags } from "../types.js";

const ID_NOTES = "n_111111111111111111111111";
const ID_PLANS = "n_222222222222222222222222";
const ID_ABSENT = "n_333333333333333333333333";

const JSON_FLAGS: GlobalFlags = { json: true, quiet: true, yes: false, help: false };
const TEXT_FLAGS: GlobalFlags = { json: false, quiet: true, yes: false, help: false };

function git(cwd: string, args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf-8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function repo(dir: string, name: string, id: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  commit(dir, "_agent/agreement.md", `---\nname: Agreement — ${name}\nroot_node_id: ${id}\nsummary: The ${name} space.\n---\n# ${name}\n`);
  return dir;
}

function commit(dir: string, path: string, content: string): string {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), content);
  git(dir, ["add", path]);
  git(dir, ["commit", "-q", "-m", `write ${path}`]);
  return git(dir, ["rev-parse", "HEAD"]);
}

function note(name: string, summary: string, body = ""): string {
  return `---\nname: ${name}\nsummary: ${summary}\n---\n# ${name}\n${body}`;
}

function writeMap(path: string, roots: object[], members: object[], legend = "A legend.\n"): string {
  const block = (items: object[]) =>
    items.flatMap((item) =>
      Object.entries(item).map(([key, value], index) => `${index ? "      " : "    - "}${key}: ${JSON.stringify(value)}`),
    );
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    ["---", "name: Space", "summary: The test Space.", "map:", "  roots:", ...block(roots), "  members:", ...block(members), "---", legend].join("\n"),
  );
  return path;
}

async function run(
  command: CommandDef,
  args: string[],
  flags: Record<string, string | boolean> = {},
  global: GlobalFlags = JSON_FLAGS,
): Promise<{ exit: number; data: any; stdout: string; stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const out = process.stdout.write.bind(process.stdout);
  const err = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => (stdout.push(String(chunk)), true)) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => (stderr.push(String(chunk)), true)) as typeof process.stderr.write;
  let exit: number;
  try {
    exit = await command.run(args, flags, global);
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  const text = stdout.join("");
  return { exit, data: global.json && text ? JSON.parse(text) : null, stdout: text, stderr: stderr.join("") };
}

// Every test builds several Git repositories; Windows process startup exceeds the 5s default.
describe("reading a Map member by address", { timeout: 30_000 }, () => {
  let base: string;
  let space: string;
  let notes: string;
  let plans: string;
  let pin: string;
  let elsewhere: string;
  let originalHome: string | undefined;
  let originalMap: string | undefined;
  let originalCwd: string;

  beforeEach(() => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), "is-map-address-read-")));
    originalHome = process.env.HOME;
    originalMap = process.env[LAUNCH_MAP_ENV];
    originalCwd = process.cwd();
    // The registry lives under HOME; never touch the real one.
    process.env.HOME = join(base, "user");
    mkdirSync(process.env.HOME);
    delete process.env[LAUNCH_MAP_ENV];

    space = join(base, "space");
    mkdirSync(space);
    // The Space is a repository too; its children are their own, ignored by it.
    git(space, ["init", "-q"]);
    notes = repo(join(space, "knowledge", "notes"), "Notes", ID_NOTES);
    commit(notes, "README.md", note("Notes", "Where notes live."));
    pin = commit(notes, "ideas/first.md", note("First idea", "The pinned wording.", "\n## Why\n\nBecause.\n"));
    commit(notes, "ideas/first.md", note("First idea", "The wording after the pin.", "\n## Why\n\nBecause.\n"));
    plans = repo(join(space, "agents", "planner"), "Planner", ID_PLANS);
    const plansPin = commit(plans, "plans/one.md", note("Plan one", "The first plan."));
    writeMap(
      join(space, "space.map.md"),
      [
        { root_node_id: ID_NOTES, sha: pin },
        { root_node_id: ID_PLANS, sha: plansPin, name: "plans" },
        { root_node_id: ID_ABSENT, sha: "a".repeat(40) },
      ],
      [
        { root: 0, position: "ideas", depth: "children", summary: "Ideas, by the curator." },
        { root: 1, position: "plans/one.md", depth: "surface" },
        { root: 2, position: ".", depth: "summary", summary: "A root nobody here has." },
        { address: "https://example.com/source", depth: "summary", name: "Primary source" },
      ],
    );
    writeMap(
      join(space, "_threads", "t", "_agent", "maps", "sent.md"),
      [{ root_node_id: ID_NOTES, sha: pin }],
      [{ root: 0, position: "ideas/first.md", depth: "summary" }],
    );
    elsewhere = join(base, "elsewhere");
    mkdirSync(elsewhere);
    process.chdir(elsewhere);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (originalHome === undefined) delete process.env.HOME;
    else process.env.HOME = originalHome;
    if (originalMap === undefined) delete process.env[LAUNCH_MAP_ENV];
    else process.env[LAUNCH_MAP_ENV] = originalMap;
    rmSync(base, { recursive: true, force: true });
  });

  it("relabels the private folder however a reader spells it, Windows included", () => {
    const relabel = relabeller("C:\\Temp\\ideaspaces-commit-read-Ab12\\notes", { root: "@notes//", prefix: "@notes//" });
    expect(relabel("repo: C:/Temp/ideaspaces-commit-read-Ab12/notes\ntarget: C:\\Temp\\ideaspaces-commit-read-Ab12\\notes\\ideas\\a b.md"))
      .toBe("repo: @notes//\ntarget: @notes//ideas\\a b.md");
  });

  it("tells an address from a path", () => {
    expect(looksLikeMapAddress("@notes//ideas/first.md")).toBe(true);
    expect(looksLikeMapAddress(`@${ID_NOTES}//.`)).toBe(true);
    expect(looksLikeMapAddress("//ideas")).toBe(true);
    expect(looksLikeMapAddress("ideas/first.md")).toBe(false);
    expect(looksLikeMapAddress("@notes/ideas")).toBe(false);
  });

  it("reads a Space's member at HEAD from another folder, naming its root and identity", async () => {
    const { exit, data } = await run(lookCommand, ["@notes//ideas/first.md"], { map: join(space, "space.map.md") });
    expect(exit).toBe(0);
    expect(data.status).toBe("checkout_at_head");
    expect(data.root).toMatchObject({ index: 0, name: "notes", root_node_id: ID_NOTES });
    expect(data.canonical).toBe(`@${ID_NOTES}//ideas/first.md`);
    expect(data.drift).toBe(true);
    expect(data.target.summary).toBe("The wording after the pin.");
    // The short frame leaves the Focus lines out; the header above it already names the root, and
    // the protocol's own frame, with its repo line, is behind --frame full.
    expect(data.text).not.toContain("repo: @notes//");
    expect(data.text).toContain("Look:\n  position: ideas/first.md");
    expect(data.text).toContain("  history: read as it was at ");
    expect(data.frame.mode).toBe("short");
    const full = await run(lookCommand, ["@notes//ideas/first.md"], { map: join(space, "space.map.md"), frame: "full" });
    expect(full.data.text).toContain("repo: @notes//");
    expect(JSON.stringify(data)).not.toContain("ideaspaces-commit-read-");
    expect(JSON.stringify(full.data)).not.toContain("ideaspaces-commit-read-");
  });

  it("matches a path look's revision for the same bytes", async () => {
    const byAddress = await run(lookCommand, ["@notes//ideas/first.md"], { map: join(space, "space.map.md"), depth: "full" });
    process.chdir(notes);
    const byPath = await run(lookCommand, ["ideas/first.md"], { depth: "full" });
    expect(byPath.exit).toBe(0);
    expect(byAddress.data.target.revision).toBe(byPath.data.target.revision);
  });

  it("reads a Thread's Map at the pin, and HEAD only when asked", async () => {
    const sent = join(space, "_threads", "t", "_agent", "maps", "sent.md");
    const pinned = await run(lookCommand, [`@${ID_NOTES}//ideas/first.md`], { map: sent });
    expect(pinned.data).toMatchObject({ status: "checkout_at_pin", commit: pin, at: "pin" });
    expect(pinned.data.target.summary).toBe("The pinned wording.");

    const head = await run(lookCommand, [`@${ID_NOTES}//ideas/first.md`], { map: sent, at: "head" });
    expect(head.data).toMatchObject({ status: "checkout_at_head", drift: true });
    expect(head.data.target.summary).toBe("The wording after the pin.");
  });

  it("reads a directory's children at the commit, and focuses on it with navigate", async () => {
    const looked = await run(lookCommand, ["@notes//ideas"], { map: join(space, "space.map.md"), depth: "children" });
    expect(looked.data.target.children.map((child: { position: string }) => child.position)).toEqual(["ideas/first.md"]);

    const focus = await run(navigateCommand, ["@plans//plans"], { map: join(space, "space.map.md") }, TEXT_FLAGS);
    expect(focus.exit).toBe(0);
    expect(focus.stdout).toContain("root: plans");
    expect(focus.stdout).toContain("one.md — The first plan.");
    expect(focus.stdout).toContain("repo: @plans//");
  });

  it("relabels a position with spaces whole, leaving no private path behind", async () => {
    commit(notes, "my drafts/a first draft.md", note("A first draft", "Spaces in the path."));
    const map = join(space, "space.map.md");
    const looked = await run(lookCommand, ["@notes//my drafts/a first draft.md"], { map, depth: "full" });
    expect(looked.exit).toBe(0);
    expect(looked.data.target.path).toBe("@notes//my drafts/a first draft.md");
    const listed = await run(lookCommand, ["@notes//my drafts"], { map, depth: "children" }, TEXT_FLAGS);
    expect(listed.stdout).toContain("my drafts/a first draft.md — Spaces in the path.");
    for (const output of [JSON.stringify(looked.data), listed.stdout]) {
      expect(output).not.toContain("ideaspaces-commit-read-");
    }
  });

  it("never reads a position that climbs out of its root or is absolute", async () => {
    for (const address of ["@notes//../planner/plans/one.md", "@notes///etc/passwd", "@notes//ideas/../../x.md", "@notes//_agent/../private.md"]) {
      const { exit, stderr } = await run(lookCommand, [address], { map: join(space, "space.map.md") }, TEXT_FLAGS);
      expect(exit, address).toBe(1);
      expect(stderr, address).toContain("status: invalid_address");
    }
  });

  it("says when an address names something that is not Content", async () => {
    writeFileSync(join(notes, "data.txt"), "plain data", "utf-8");
    git(notes, ["add", "data.txt"]);
    git(notes, ["commit", "-m", "data"]);
    const { exit, stderr } = await run(lookCommand, ["@notes//data.txt"], { map: join(space, "space.map.md") }, TEXT_FLAGS);
    expect(exit).toBe(1);
    expect(stderr).toContain("status: not_content — data.txt is not a Markdown Note or Content directory.");
  });

  it("reads _agent agreement by address", async () => {
    const { exit, data } = await run(lookCommand, ["@notes//_agent/agreement.md"], { map: join(space, "space.map.md") });
    expect(exit).toBe(0);
    expect(data.target.name).toBe("Agreement — Notes");
  });

  it("reads a pinned _agent file and directory as Map members, never substituting HEAD", async () => {
    const agreement = (summary: string, body: string) =>
      `---\nname: Agreement — Notes\nroot_node_id: ${ID_NOTES}\nsummary: ${summary}\n---\n# Notes\n\n${body}\n`;
    const agentPin = commit(notes, "_agent/agreement.md", agreement("At the authored pin.", "OLD_AGENT_BODY"));
    const map = writeMap(
      join(space, "agent-context.map.md"),
      [{ root_node_id: ID_NOTES, sha: agentPin, name: "notes" }],
      [
        { root: 0, position: "_agent/agreement.md", depth: "full" },
        { root: 0, position: "_agent", depth: "children" },
      ],
    );
    commit(notes, "_agent/agreement.md", agreement("Changed after the pin.", "NEW_AGENT_BODY"));

    const pinned = await run(lookCommand, ["@notes//_agent/agreement.md"], { map, at: "pin", depth: "full" });
    expect(pinned.exit, pinned.stderr).toBe(0);
    expect(pinned.data).toMatchObject({ status: "checkout_at_pin", commit: agentPin, at: "pin" });
    expect(pinned.data.target.position).toBe("_agent/agreement.md");
    expect(pinned.data.target.summary).toBe("At the authored pin.");
    expect(pinned.data.target.surface).toContain("OLD_AGENT_BODY");
    expect(JSON.stringify(pinned.data)).not.toContain("NEW_AGENT_BODY");

    const folder = await run(lookCommand, ["@notes//_agent"], { map, at: "pin", depth: "children" });
    expect(folder.exit, folder.stderr).toBe(0);
    expect(folder.data).toMatchObject({ status: "checkout_at_pin", commit: agentPin });
    expect(folder.data.target.children).toContainEqual(expect.objectContaining({ position: "_agent/agreement.md" }));

    const head = await run(lookCommand, ["@notes//_agent/agreement.md"], { map, at: "head", depth: "full" });
    expect(head.exit, head.stderr).toBe(0);
    expect(head.data).toMatchObject({ status: "checkout_at_head", drift: true });
    expect(head.data.target.summary).toBe("Changed after the pin.");
    expect(head.data.target.surface).toContain("NEW_AGENT_BODY");
  });

  it("gives navigate by address one JSON shape: where it read, then the focus", async () => {
    const { exit, data } = await run(navigateCommand, ["@plans//plans"], { map: join(space, "space.map.md") });
    expect(exit).toBe(0);
    expect(Object.keys(data).sort()).toEqual(
      ["address", "at", "canonical", "commit", "drift", "focus", "head_sha", "kind", "map", "ok", "pinned_sha", "position", "root", "source", "status", "text"].sort(),
    );
    expect(data.focus.position.path).toBe("@plans//plans");
  });

  it("uses the launch Map when no Map is named", async () => {
    process.env[LAUNCH_MAP_ENV] = join(space, "space.map.md");
    process.chdir("/");
    const { exit, data } = await run(lookCommand, ["@plans//plans/one.md"]);
    expect(exit).toBe(0);
    expect(data.root).toMatchObject({ name: "plans", root_node_id: ID_PLANS });
    expect(data.map).toBe(join(space, "space.map.md"));
  });

  it("says how to give a Map when there is none", async () => {
    const { exit, stderr } = await run(lookCommand, ["@notes//ideas"], {}, TEXT_FLAGS);
    expect(exit).toBe(1);
    expect(stderr).toContain("pass --map <note.md>, or launch the session with --map");
  });

  it("fails loudly, by root name and identity, when a root cannot be reached", async () => {
    const { exit, stderr } = await run(lookCommand, [`@${ID_ABSENT}//`], { map: join(space, "space.map.md") }, TEXT_FLAGS);
    expect(exit).toBe(1);
    expect(stderr).toContain(ID_ABSENT);
    expect(stderr).toContain("status: unreachable");
    expect(stderr).toContain("No local checkout");
  });

  it("gives --json callers a failed read's status on stdout, and still exits 1", async () => {
    const { exit, data, stderr } = await run(lookCommand, [`@${ID_ABSENT}//`], { map: join(space, "space.map.md") });
    expect(exit).toBe(1);
    expect(data).toMatchObject({ ok: false, status: "unreachable", root: { index: 2, root_node_id: ID_ABSENT } });
    expect(data.reason).toContain("No local checkout");
    expect(stderr).toContain("status: unreachable");
  });

  it("refuses --pin on navigate by address rather than ignoring it", async () => {
    const { exit, stderr } = await run(navigateCommand, ["@plans//plans"], { map: join(space, "space.map.md"), pin }, TEXT_FLAGS);
    expect(exit).toBe(1);
    expect(stderr).toContain("drop --pin");
  });

  it("refuses an address with --pin and a path with --at", async () => {
    expect((await run(lookCommand, ["@notes//ideas"], { pin: pin }, TEXT_FLAGS)).exit).toBe(1);
    expect((await run(lookCommand, ["ideas"], { at: "pin" }, TEXT_FLAGS)).exit).toBe(1);
  });

  it("reads the caller's own checkout at an authored pin", async () => {
    process.chdir(notes);
    const { exit, data } = await run(lookCommand, ["ideas/first.md"], { pin });
    expect(exit).toBe(0);
    expect(data).toMatchObject({ source: "pin", commit: pin, position: "ideas/first.md" });
    expect(data.target.summary).toBe("The pinned wording.");
    expect(data.target.path).toBe(join(notes, "ideas", "first.md"));
    expect((await run(lookCommand, ["ideas/first.md"], { pin: "abc123" }, TEXT_FLAGS)).exit).toBe(1);
  });

  it("gives a launched session its own launch Map, never the caller's", () => {
    expect(launchMapEnv({ PATH: "/bin", [LAUNCH_MAP_ENV]: "/parent.md" }, "/child.md")).toEqual({ PATH: "/bin", [LAUNCH_MAP_ENV]: "/child.md" });
    expect(launchMapEnv({ PATH: "/bin", [LAUNCH_MAP_ENV]: "/parent.md" }, undefined)).toEqual({ PATH: "/bin" });
  });

  describe("launch orientation", () => {
    it("reads each member at its declared depth, shows an unreachable root by name and summary, and is stable", async () => {
      const first = await loadMapOrientation("space.map.md", space);
      const second = await loadMapOrientation("space.map.md", space);
      expect(second.text).toBe(first.text);
      expect(first.text).toContain("Budget: 12000 characters");
      expect(first.text).toContain("[0] @notes//ideas — Folder, directory, children at head");
      expect(first.text).toContain('"ideas/first.md" — "The wording after the pin."');
      expect(first.text).toContain('map summary: "Ideas, by the curator."');
      expect(first.text).toContain("[1] @plans//plans/one.md — Note, markdown, surface at head");
      expect(first.text).toContain("        | # Plan one");
      expect(first.text).toContain(`[2] @${ID_ABSENT}// — Repo, unreachable: No local checkout of ${ID_ABSENT}`);
      expect(first.text).toContain('map summary: "A root nobody here has."');
      expect(first.text).toContain('[3] kind="URL (not fetched)" address="https://example.com/source" depth=summary name="Primary source" (not read');
      expect(first.text).toContain("  | A legend.");
      expect(first.text).not.toContain("ideaspaces-commit-read-");
    });

    it("lowers the last member first, then the one before, rather than cutting", async () => {
      const full = (await loadMapOrientation("space.map.md", space)).text.length;
      const { text } = await loadMapOrientation("space.map.md", space, { budget: full - 20 });
      expect(text.length).toBeLessThanOrEqual(full - 20);
      // The unreachable root is last and has no bytes to lower; the plan above it goes first.
      expect(text).toMatch(/lowered to fit: \[1\] surface→(summary|name)$/m);
      expect(text).toContain("[0] @notes//ideas — Folder, directory, children at head");
    });

    it("omits the legend before lowering anything it can keep, drops members when names do not fit, and refuses only when not even a pointer does", async () => {
      const long = Array.from({ length: 60 }, (_, line) => `Legend line ${line} of the curator's prose.`).join("\n");
      writeMap(join(space, "long.map.md"), [{ root_node_id: ID_PLANS, sha: "b".repeat(40), name: "plans" }], [
        { root: 0, position: "plans/one.md", depth: "full" },
        { root: 0, position: "plans/one.md", depth: "full" },
      ], long);
      const roomy = await loadMapOrientation("long.map.md", space);
      expect(roomy.text).toContain("Legend line 59");
      // Without its legend the members fit as declared, so nothing is lowered to make room.
      const noLegend = await loadMapOrientation("long.map.md", space, { budget: roomy.text.length - 400 });
      expect(noLegend.text).toContain("legend omitted");
      expect(noLegend.text).not.toContain("Legend line");
      expect(noLegend.legendOmitted).toBe(true);
      expect(noLegend.lowered).toEqual([]);
      // One character short of that: members are lowered, the last among them, and nothing is refused.
      const tighter = await loadMapOrientation("long.map.md", space, { budget: noLegend.text.length - 1 });
      expect(tighter.text.length).toBeLessThanOrEqual(noLegend.text.length - 1);
      expect(tighter.lowered.map((entry) => entry.index)).toContain(1);
      // Not even the header fits: a pointer to the Map, every member named as dropped.
      const stub = await loadMapOrientation("long.map.md", space, { budget: 420 });
      expect(stub.text).toContain("none shown: no member fits the room this launch leaves");
      expect(stub.dropped.map((entry) => entry.index)).toEqual([0, 1]);
      // Smaller than a pointer: the only refusal, told apart by type.
      const refusal = await loadMapOrientation("long.map.md", space, { budget: 100 }).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(MapBudgetError);
      expect((refusal as Error).message).toContain("not even as a pointer");
    });

    it("labels roots that share a default name by identity, as the resolver accepts them", async () => {
      const twin = repo(join(space, "knowledge", "notes-copy"), "Notes", "n_444444444444444444444444");
      const twinPin = commit(twin, "ideas/other.md", note("Other", "Another notes space."));
      writeMap(join(space, "twins.map.md"), [
        { root_node_id: ID_NOTES, sha: pin },
        { root_node_id: "n_444444444444444444444444", sha: twinPin },
      ], [
        { root: 0, position: "ideas", depth: "name" },
        { root: 1, position: "ideas", depth: "name" },
      ]);
      const { text } = await loadMapOrientation("twins.map.md", space);
      expect(text).toContain(`[0] @${ID_NOTES}//ideas`);
      expect(text).toContain("[1] @n_444444444444444444444444//ideas");
      expect(text).not.toContain("@notes//");
    });

    it("reads a Thread's Map at the pin", async () => {
      const { text } = await loadMapOrientation(join("_threads", "t", "_agent", "maps", "sent.md"), space);
      expect(text).toContain("a thread's Map: members read at the pin");
      expect(text).toContain('summary: "The pinned wording."');
    });

    it("calls a full member's text whole, says what a pin is for, sizes each member as rendered, and says how much moved (rows 7 and 8)", async () => {
      // AX's card, awareness-assembly msg_2b15fb18, rows 7 and 8.
      const map = writeMap(join(space, "_threads", "t", "_agent", "maps", "sized.md"), [{ root_node_id: ID_NOTES, sha: pin }], [
        { root: 0, position: "ideas/first.md", depth: "full" },
        { root: 0, position: "README.md", depth: "surface" },
      ]);
      const { text } = await loadMapOrientation(map, space);
      expect(text).toMatch(new RegExp(`\\[0\\] @notes — ${ID_NOTES} — pin ${pin}, committed \\S+: its members are read at this commit\n`));
      // At full the text is whole, and says so; at surface it is the surface.
      const block = (index: number) => {
        const start = text.indexOf(`  [${index}] @notes//`);
        const end = text.slice(start + 1).search(/\n {2}\[\d+\] |\n[A-Z]/);
        return text.slice(start, start + 1 + end + 1);
      };
      expect(block(0)).toContain("      text (whole):\n");
      expect(block(0)).toContain("        | ## Why");
      expect(block(0)).not.toContain("      surface:");
      expect(block(1)).toContain("      surface:\n");
      // Each member's first line gives the bytes its lines take, its own line included.
      for (const index of [0, 1]) {
        const lines = block(index);
        const stated = Number(/, ([\d,]+) bytes\n/.exec(lines)![1]!.replace(/,/g, ""));
        expect(stated, lines).toBe(Buffer.byteLength(lines));
      }
      // The member changed after the pin by one line: how much, in lines.
      expect(text).toContain("Moved since the pin: [0] @notes//ideas/first.md (in history, +1 −1 lines); 1 unchanged.");
    });

    it("keeps what changes with each commit after the Map's fixed lines, gives a path per member and says which moved since the pin", async () => {
      // AX's thick-head test (2026-12-21) and Integrator's check (msg_3819ba0b), on the human's "Yes, go on" (2026-12-22 09:47).
      const head = git(notes, ["rev-parse", "HEAD"]);
      const map = writeMap(
        join(space, "_threads", "t", "_agent", "maps", "moved.md"),
        [
          { root_node_id: ID_NOTES, sha: pin },
          { root_node_id: ID_PLANS, sha: "b".repeat(40), name: "plans" },
          { root_node_id: ID_ABSENT, sha: "a".repeat(40) },
        ],
        [
          { root: 0, position: "ideas/first.md", depth: "summary" },
          { root: 0, position: "README.md", depth: "name" },
          { root: 0, position: "_agent/agreement.md", depth: "name" },
          { root: 0, position: "ideas", depth: "name" },
          { root: 2, position: ".", depth: "name" },
          { root: 1, position: "plans/one.md", depth: "name" },
        ],
      );
      // An edit not saved to history, and a new file in a folder member.
      writeFileSync(join(notes, "README.md"), note("Notes", "Edited, not committed."));
      writeFileSync(join(notes, "ideas", "second.md"), note("Second", "Not in history yet."));
      const { text } = await loadMapOrientation(map, space);

      // The block: the reading line, each root at its pin with when it was made, each member with its path.
      expect(text).toContain("Read a member at its path with your shell or file tools: that is the file as it is now, and the Map's last lines say which members moved since the pin.");
      expect(text).toContain('Or read it by address with is_look or is_navigate (address "@<root>//<position>"); this Map is the default.');
      expect(text).toMatch(new RegExp(`\\[0\\] @notes — ${ID_NOTES} — pin ${pin}, committed \\d{4}-\\d{2}-\\d{2}T`));
      expect(text).toContain(`[1] @plans — ${ID_PLANS} — pin ${"b".repeat(40)}\n`);
      expect(text).toContain(`[2] @${ID_ABSENT} — ${ID_ABSENT} — unreachable here, pin ${"a".repeat(40)}`);
      expect(text).toContain(`      path: ${JSON.stringify(join(notes, "ideas", "first.md"))}`);
      expect(text).toContain(`      path: ${JSON.stringify(join(notes, "ideas"))}`);

      // After the block's fixed lines: the checkout as it is now, then what moved.
      const now = text.indexOf("Now (the lines below change with each commit; everything above is fixed at the pins):");
      expect(now).toBeGreaterThan(text.indexOf("Legend (user-authored prose):"));
      expect(text.slice(0, now)).not.toContain(head);
      expect(text.slice(now)).toContain(`  [0] @notes — checkout at ${head}, drifted from pin ${pin}`);
      expect(text).toContain(
        "Moved since the pin: [0] @notes//ideas/first.md (in history, +1 −1 lines), [1] @notes//README.md (on disk, not in history yet), " +
        "[3] @notes//ideas (in history, +1 −1 lines and on disk); 1 unchanged; " +
        `can't say for [4] @${ID_ABSENT}// (no checkout here), [5] @plans//plans/one.md (the pin isn't in this checkout).\n[End IdeaSpaces Map]`,
      );

      // A commit that touches no member changes only the last lines: the bytes up to them stay the same.
      git(notes, ["add", "README.md", "ideas/second.md"]);
      git(notes, ["commit", "-q", "-m", "save both"]);
      const after = (await loadMapOrientation(map, space)).text;
      const nowAfter = after.indexOf("Now (the lines below change");
      expect(after.slice(0, nowAfter)).toBe(text.slice(0, now));
      expect(after).toContain("[1] @notes//README.md (in history, +1 −1 lines), [3] @notes//ideas (in history, +6 −1 lines)");

      // The app's agents have look, which takes the root's identity: the block names it, and not is_look.
      const app = (await loadMapOrientation(map, space, { tools: APP_READ_TOOLS })).text;
      expect(app).toContain('Or read it by address with look (target "@<root_node_id>//<position>", the identity in the root\'s line).');
      expect(app).not.toContain("is_look");
    });
  });
});
