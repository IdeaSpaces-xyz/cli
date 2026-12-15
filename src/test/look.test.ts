import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAP_DEPTHS, assembleContentLook, gitState, parseMap } from "@ideaspaces/protocol";
import { loadConfig } from "../auth/credentials.js";
import { entries } from "../agent-tools/catalog.js";
import { lookCommand, projectPortableMap } from "../commands/look.js";
import { appendPost, createThread } from "../local/threads.js";
import type { GlobalFlags } from "../types.js";

vi.mock("../auth/credentials.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/credentials.js")>()),
  loadConfig: vi.fn(() => null),
}));

const JSON_FLAGS: GlobalFlags = {
  json: true,
  quiet: true,
  yes: false,
  help: false,
};
const ROOT_NODE_ID = "n_0123456789abcdef01234567";

let root: string;
let originalCwd: string;

function git(args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

async function runLook(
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
    exit = await lookCommand.run(args, flags, global);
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
  root = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-look-")));
  originalCwd = process.cwd();
  process.chdir(root);
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.email", "look@example.com"]);
  git(["config", "user.name", "Look Test"]);
  await fs.mkdir(join(root, "_agent"), { recursive: true });
  await fs.writeFile(
    join(root, "_agent", "agreement.md"),
    `---\nroot_node_id: ${ROOT_NODE_ID}\n---\n# Agreement\n\nAGREEMENT SENTINEL\n`,
  );
  await fs.writeFile(
    join(root, "_agent", "foundation.md"),
    `---\nroot_node_id: ${ROOT_NODE_ID}\nsummary: Foundation compatibility.\n---\n# Foundation\n\nFOUNDATION SENTINEL\n`,
  );
  await fs.mkdir(join(root, "notes"), { recursive: true });
  await fs.writeFile(
    join(root, "notes", "decision.md"),
    "---\nname: Decision\nsummary: The selected boundary.\n---\n# Decision\n\nBody.\n\n## Evidence\n\nProof.\n",
  );
  await fs.mkdir(join(root, "docs", "sub"), { recursive: true });
  await fs.writeFile(
    join(root, "docs", "README.md"),
    "---\nname: Documents\nsummary: Working documents.\n---\n# Documents\n\nStart here.\n",
  );
  await fs.writeFile(join(root, "docs", "alpha.md"), "---\nsummary: Alpha.\n---\n# Alpha\n");
  await fs.writeFile(join(root, "docs", "sub", "beta.md"), "# Beta\n");
  git(["add", "."]);
  git(["commit", "-q", "-m", "seed"]);
  vi.mocked(loadConfig).mockReturnValue(null);
});

afterEach(async () => {
  process.chdir(originalCwd);
  await rm(root, { recursive: true, force: true });
});

describe("ideaspaces look", () => {
  it("executes every catalogued look read flag against a valid fixture, not just its allowlist", async () => {
    const thread = createThread("catalog-proof", "Catalog proof", root);
    const first = appendPost(thread.path, { body: "Executable evidence", author: "Reader", name: "First" });
    git(["add", "."]); git(["commit", "-qm", "read fixtures"]);
    const pin = git(["rev-parse", "HEAD"]);
    const map = join(root, "read.map.md");
    await fs.writeFile(map, `---\nname: Read proof\nmap:\n  roots:\n    - root_node_id: ${ROOT_NODE_ID}\n      sha: ${pin}\n  members:\n    - root: 0\n      position: notes/decision.md\n      depth: full\n---\n`);
    const vectors: Record<string, {args: string[]; value: string | boolean; flags?: Record<string,string>}> = {
      depth: { args: ["notes/decision.md"], value: "full" },
      contract: { args: ["notes/decision.md"], value: "agreement" },
      agreement: { args: ["notes/decision.md"], value: "full" },
      frame: { args: ["notes/decision.md"], value: "full" },
      count: { args: ["docs"], value: true },
      limit: { args: ["docs"], value: "1" },
      since: { args: ["docs"], value: "alpha.md" },
      order: { args: ["docs"], value: "newer" },
      post: { args: ["_threads/catalog-proof"], value: first.post.id },
      as_of: { args: ["_threads/catalog-proof"], value: "2030-01-01" },
      pin: { args: ["notes/decision.md"], value: pin },
      map: { args: ["//notes/decision.md"], value: map },
      at: { args: ["//notes/decision.md"], value: "pin", flags: { map } },
    };
    const entry = entries.find(entry => entry.id === "look")!;
    expect(Object.keys(entry.cli!.flags).sort()).toEqual(Object.keys(vectors).sort());
    expect(entry.parameters.properties).not.toHaveProperty("new");
    expect(entries.find(entry => entry.id === "threads.open")!.cli!.flags.new.flag).toBe("--new");
    for (const [parameter, mapping] of Object.entries(entry.cli!.flags)) {
      const vector = vectors[parameter];
      const result = await runLook(vector.args, { ...vector.flags, [mapping.flag.replace(/^--/, "")]: vector.value });
      expect(result.exit, `${mapping.flag}: ${result.stderr}`).toBe(0);
      if (parameter === "count") expect(result.data.count, mapping.flag).toBe(2);
      else expect(result.data.target, mapping.flag).toBeDefined();
    }
  }, 30_000);

  it("reads a Thread folder through five canonical look rungs", async () => {
    const thread = createThread("decision", "Current decision", root);
    const first = appendPost(thread.path, { body: "Private body", author: "Integrator", name: "First", summary: "One finding" });
    // A post's file is named by its millisecond, then a random id: two posts written in the same millisecond sort
    // either way, and the cursor step below pages by file name. In full runs they often did (2 of 2 on 2026-12-01).
    for (const at = Date.now(); Date.now() === at;) { /* wait for the next millisecond */ }
    const second = appendPost(thread.path, { body: "Second body", author: "Scout", name: "Second", summary: "Next finding", replyTo: [first.post.id] });

    const named = await runLook(["_threads/decision"], { depth: "name" });
    expect(named.exit, named.stderr).toBe(0);
    expect(named.data.target.name).toBe("Current decision");
    expect(named.data.target.children).toBeUndefined();
    expect(named.stdout).not.toContain("Private body");
    expect(named.data.kind).toBe("content-look");
    expect(named.data.schema).not.toBe("ideaspaces.local-thread.open.v2");

    const withSlash = await runLook(["_threads/decision/"], { depth: "name" });
    expect(withSlash.exit, withSlash.stderr).toBe(0);
    expect(withSlash.data.target.name).toBe("Current decision");

    const summary = await runLook(["_threads/decision"], { depth: "summary" });
    expect(summary.exit, summary.stderr).toBe(0);
    expect(summary.data.target.name).toBe("Current decision");

    const children = await runLook(["_threads/decision"], { depth: "children" });
    expect(children.exit, children.stderr).toBe(0);
    expect(children.data.target.children).toHaveLength(2);

    const full = await runLook(["_threads/decision"], { depth: "full" });
    expect(full.exit, full.stderr).toBe(0);
    expect(full.data.target.children).toHaveLength(2);
    const asText = await runLook(["_threads/decision"], { depth: "children" }, { ...JSON_FLAGS, json: false });
    expect(asText.exit, asText.stderr).toBe(0);
    expect(asText.stdout).toContain("Current decision");
    expect(asText.stderr).toBe("");
    const contracted = await runLook(["_threads/decision"], { contract: "agreement" });
    expect(contracted.exit, contracted.stderr).toBe(0);
    expect(contracted.data.kind).toBe("content-look");
    git(["add", "."]);
    git(["commit", "-q", "-m", "thread"]);
    const pinned = await runLook(["_threads/decision"], { pin: git(["rev-parse", "HEAD"]), depth: "children" });
    expect(pinned.exit, pinned.stderr).toBe(0);
    expect(pinned.data.target.children).toHaveLength(2);
    const unknown = await runLook(["_threads/decision"], { typo: "value" });
    expect(unknown.exit).toBe(1);
    expect(unknown.stderr).toContain("Unknown flag for look: --typo");
    const cursorMisuse = await runLook(["_threads/decision"], { since: second.post.id, depth: "summary" });
    expect(cursorMisuse.exit).toBe(1);
    expect(cursorMisuse.stderr).toContain("children or full depth");
    // Without --depth, --since pages children; in a folder that keeps time a post id is a cursor too (0.33.0):
    // the page continues after that post, here with nothing left after the second.
    const idAsCursor = await runLook(["_threads/decision"], { since: second.post.id });
    expect(idAsCursor.exit, idAsCursor.stderr).toBe(0);
    expect(idAsCursor.data.target.children).toHaveLength(0);
    expect(idAsCursor.data.state).toMatchObject({ keeping: "placement", entries: 2 });
    const unread = await runLook(["_threads/decision"], { new: true });
    expect(unread.exit).toBe(1);
    expect(unread.stderr).toContain("threads open --new");
    const byId = await runLook(["_threads/decision"], { post: first.post.id, depth: "full" });
    expect(byId.exit, byId.stderr).toBe(0);
    expect(byId.data.target.position).toBe(`_threads/decision/${first.post.path}`);
    expect(byId.data.target.surface).toContain("Private body");
    const shorthand = await runLook(["_threads/decision"], { post: first.post.id.slice(0, 12), depth: "summary" }); // msg_ + exactly eight hex characters
    expect(shorthand.exit, shorthand.stderr).toBe(0);
    expect(shorthand.data.target.position).toBe(`_threads/decision/${first.post.path}`);
    const byRoot = await runLook([], { post: first.post.id, depth: "summary" });
    expect(byRoot.exit, byRoot.stderr).toBe(0);
    expect(byRoot.data.target.position).toBe(`_threads/decision/${first.post.path}`);
  }, 30_000); // Pinned Thread look and fixture Git startup can exceed 5s on Windows.

  it("pages 58 Thread posts and opens the Engine fix id at an authored Map pin from outside the checkout", async () => {
    const dir = join(root, "_threads", "engine");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, "README.md"), "# Engine\n");
    const fixId = "msg_75cc2f37-e925-48e0-a801-c0ac7920c8be";
    for (let i = 0; i < 58; i++) {
      const id = i === 55 ? fixId : `msg_${String(i).padStart(8, "0")}-fixture`;
      await fs.writeFile(join(dir, `${String(i).padStart(2, "0")}-post.md`),
        `---\nid: ${id}\nname: ${i === 55 ? "Dev-run fix" : `Post ${i}`}\n---\n${i === 55 ? "The panic was fixed." : `Body ${i}`}\n`);
    }
    git(["add", "."]); git(["commit", "-q", "-m", "Thread posts"]);
    const pin = git(["rev-parse", "HEAD"]);
    const first = await runLook(["_threads/engine"], { depth: "children", limit: "50", order: "older" });
    expect(first.exit, first.stderr).toBe(0);
    expect(first.data.portable).toBe(true); // Recheck must use this same page, not a different first-page cap.
    expect(first.data.target.page).toEqual({ total: 58, shown: 50, order: "older", nextCursor: "49-post.md" });
    const next = await runLook(["_threads/engine"], { depth: "children", limit: "10", since: first.data.target.page.nextCursor });
    expect(next.exit, next.stderr).toBe(0);
    expect(next.data.target.page).toEqual({ total: 58, shown: 8, order: "older" });
    expect(next.data.target.children.map((child: { name: string }) => child.name)).toContain("Dev-run fix");
    const pinned = await runLook(["_threads/engine"], { depth: "children", limit: "3", order: "newer", pin });
    expect(pinned.exit, pinned.stderr).toBe(0);
    expect(pinned.data.target.page).toEqual({ total: 58, shown: 3, order: "newer", nextCursor: "55-post.md" });
    const pinnedId = await runLook(["_threads/engine"], { pin, post: "msg_75cc2f37", depth: "full" });
    expect(pinnedId.exit, pinnedId.stderr).toBe(0);
    expect(pinnedId.data.target.position).toBe("_threads/engine/55-post.md");
    const byId = await runLook(["_threads/engine"], { post: "msg_75cc2f37", depth: "full" });
    expect(byId.exit, byId.stderr).toBe(0);
    expect(byId.data.target.position).toBe("_threads/engine/55-post.md");
    expect(byId.data.target.surface).toContain("panic was fixed");
    const byRoot = await runLook([], { post: fixId, depth: "summary" });
    expect(byRoot.exit, byRoot.stderr).toBe(0);
    expect(byRoot.data.target.position).toBe("_threads/engine/55-post.md");
    const map = join(root, "engine.map.md");
    await fs.writeFile(map, `---\nname: Engine\nmap:\n  roots:\n    - root_node_id: ${ROOT_NODE_ID}\n      sha: ${pin}\n  members:\n    - root: 0\n      position: _threads/engine/msg_75cc2f37\n      depth: full\n---\nPinned selection\n`);
    const outside = realpathSync.native(await mkdtemp(join(tmpdir(), "is-cli-look-outside-")));
    try {
      process.chdir(outside);
      const address = await runLook([`@${ROOT_NODE_ID}//_threads/engine/msg_75cc2f37`], { map, at: "pin", depth: "full" });
      expect(address.exit, address.stderr).toBe(0);
      expect(address.data.target.position).toBe("_threads/engine/55-post.md");
      expect(address.data.text).toContain("panic was fixed");
      const virtual = `@${ROOT_NODE_ID}//_threads/engine/msg_75cc2f37`;
      const pagedId = await runLook([virtual], { map, at: "pin", depth: "children", limit: "1" });
      expect(pagedId.exit).toBe(1);
      expect(pagedId.stderr).toContain("post-id address selects one post");
      const both = await runLook([virtual], { map, at: "pin", post: fixId });
      expect(both.exit).toBe(1);
      expect(both.stderr).toContain("not both");
      const wrongPinForm = await runLook([virtual], { map, pin, depth: "full" });
      expect(wrongPinForm.exit).toBe(1);
      expect(wrongPinForm.stderr).toContain("--pin reads a path");
      const staleAddress = await runLook([`@${ROOT_NODE_ID}//_threads/engine`], { map, at: "pin", depth: "children", since: "gone.md" });
      expect(staleAddress.exit).toBe(1);
      expect(staleAddress.data.status).toBe("read_error");
      expect(staleAddress.data.reason).toContain("cursor");
    } finally { process.chdir(root); await rm(outside, { recursive: true, force: true }); }
    for (const flags of [{ post: fixId, limit: "1" }, { post: fixId, since: "49-post.md" }, { post: fixId, order: "newer" }]) {
      const conflict = await runLook(["_threads/engine"], flags);
      expect(conflict.exit).toBe(1);
      expect(conflict.stderr).toContain("omit limit, since and order");
    }
    for (const flags of [{ order: "random", depth: "children" }, { since: "", depth: "children" }, { post: "" }]) {
      const invalid = await runLook(["_threads/engine"], flags);
      expect(invalid.exit).toBe(1);
      expect(invalid.stderr).toContain("--");
    }
    const stale = await runLook(["_threads/engine"], { depth: "children", since: "gone.md", pin });
    expect(stale.exit).toBe(1);
    expect(stale.data.status).toBe("read_error");
    expect(stale.stderr).toContain("cursor");
    const missing = await runLook(["_threads/engine"], { post: "msg_absent" });
    expect(missing.exit).toBe(1);
    expect(missing.data.status).toBe("unresolved");
    await fs.mkdir(join(root, "_threads", "copy"));
    await fs.writeFile(join(root, "_threads", "copy", "copy.md"), `---\nid: ${fixId}\n---\nCopy\n`);
    const ambiguous = await runLook([], { post: fixId });
    expect(ambiguous.exit).toBe(1);
    expect(ambiguous.data.status).toBe("ambiguous");
    await fs.writeFile(join(dir, "58-collision.md"), "---\nid: msg_75cc2f37-aaaaaaaa-bbbb-cccc-dddddddddddd\n---\nCollision\n");
    const sharedPrefix = await runLook(["_threads/engine"], { post: "msg_75cc2f37" });
    expect(sharedPrefix.exit).toBe(1);
    expect(sharedPrefix.data.status).toBe("ambiguous");
  }, 30_000);

  it("pages at children when a paging flag comes without --depth, and reads a --post whole", async () => {
    const dir = join(root, "_threads", "paging");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, "README.md"), "# Paging\n");
    const ids = ["msg_1b7f2056-1111-4111-8111-111111111111", "msg_2c8e3167-2222-4222-8222-222222222222", "msg_3d9f4278-3333-4333-8333-333333333333"];
    for (const [i, id] of ids.entries()) {
      await fs.writeFile(join(dir, `0${i}-named-post.md`), `---\nid: ${id}\nname: Post ${i}\nsummary: Summary ${i}.\n---\nBody ${i} in full.\n`);
    }
    git(["add", "."]); git(["commit", "-q", "-m", "Paging posts"]);
    // Each paging flag alone says "a page of this folder".
    for (const flags of [{ limit: "2" }, { order: "newer" }, { since: "00-named-post.md" }] as Record<string, string>[]) {
      const paged = await runLook(["_threads/paging"], flags);
      expect(paged.exit, `${JSON.stringify(flags)}: ${paged.stderr}`).toBe(0);
      expect(paged.data.depth).toBe("children");
      expect(paged.data.target.children.length).toBeGreaterThan(0);
    }
    const pinned = await runLook(["_threads/paging"], { limit: "1", order: "newer", pin: git(["rev-parse", "HEAD"]) });
    expect(pinned.exit, pinned.stderr).toBe(0);
    expect(pinned.data.target.page).toMatchObject({ shown: 1, order: "newer" });
    // An explicit rung still wins, and still refuses paging below children.
    const refused = await runLook(["_threads/paging"], { depth: "summary", limit: "2" });
    expect(refused.exit).toBe(1);
    // One post asked for by id is read whole, by full id or short id.
    for (const post of [ids[1], "msg_2c8e3167"]) {
      const read = await runLook(["_threads/paging"], { post });
      expect(read.exit, read.stderr).toBe(0);
      expect(read.data.depth).toBe("full");
      expect(read.data.target.surface).toContain("Body 1 in full.");
    }
    const summary = await runLook(["_threads/paging"], { post: ids[1], depth: "summary" });
    expect(summary.exit, summary.stderr).toBe(0);
    expect(summary.data.target).not.toHaveProperty("surface");
  }, 30_000); // Several looks with Git startup exceed 5s on Windows.

  it("shows each post's id, kind and author, though named posts' filenames carry no id", async () => {
    // AX's probe children could not cite a slug-named post's id (v20 msg_5a4b1d05, fix 3).
    const dir = join(root, "_threads", "named");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(join(dir, "README.md"), "# Named\n");
    const opening = "msg_4e6477d8-975e-463a-84ec-918c13238764";
    const fix = "msg_12eee1b5-e422-4873-9f55-d04fa26b9abc";
    await fs.writeFile(join(dir, "2026-11-12T06-56-30-471Z-friction-look-never-shows.md"),
      `---\nid: ${opening}\nauthor: AX\nname: Friction\nsummary: Look hides ids.\n---\nBody.\n`);
    await fs.writeFile(join(dir, "2026-11-12T07-07-37-672Z-evidence.md"),
      `---\nid: ${fix}\nkind: snapshot\nin_reply_to: ${opening}\nname: Evidence\nsummary: Eighty refusals.\n---\nBody.\n`);
    git(["add", "."]); git(["commit", "-q", "-m", "Named posts"]);
    const listed = await runLook(["_threads/named"], { limit: "10" }, { ...JSON_FLAGS, json: false });
    expect(listed.exit, listed.stderr).toBe(0);
    expect(listed.stdout).toContain(`2026-11-12T06-56-30-471Z-friction-look-never-shows.md [${opening} · post · AX] — Friction — Look hides ids.`);
    expect(listed.stdout).toContain(`2026-11-12T07-07-37-672Z-evidence.md [${fix} · snapshot] — Evidence — Eighty refusals.`);
    const json = await runLook(["_threads/named"], { limit: "10" });
    expect(json.data.target.children.map((child: { post?: unknown }) => child.post)).toEqual([
      { id: opening, kind: "post", author: "AX" }, { id: fix, kind: "snapshot" }]);
    const read = await runLook(["_threads/named"], { post: "msg_12eee1b5" }, { ...JSON_FLAGS, json: false });
    expect(read.exit, read.stderr).toBe(0);
    expect(read.stdout).toContain(`  post: ${fix} · snapshot`);
  }, 30_000); // Several looks with Git startup exceed 5s on Windows.

  it("reads the Agreement by path as reference content", async () => {
    const read = await runLook(["_agent/agreement.md"], { depth: "full" });
    expect(read.exit, read.stderr).toBe(0);
    expect(read.data.target.position).toBe("_agent/agreement.md");
    expect(read.stdout).toContain("AGREEMENT SENTINEL");
    const rejected = await runLook(["notes/decision.md"], { post: "msg_example" });
    expect(rejected.exit).toBe(1);
    expect(rejected.stderr).toContain("Select a Thread folder");
    expect(rejected.data.status).toBe("invalid_post_scope");
  });

  it("defaults to Agreement summary and emits one valid portable Map", async () => {
    const cwd = process.cwd();
    const result = await runLook(["notes/decision.md"]);

    expect(result.exit, result.stderr).toBe(0);
    expect(process.cwd()).toBe(cwd);
    expect(result.data).toMatchObject({
      kind: "content-look",
      source: "local-working-tree",
      depth: "summary",
      portable: true,
      dirty: false,
      local_only_paths: [],
      reference: {
        contractRole: "reference",
        contractSource: "agreement",
        tree: null,
      },
      target: {
        placement: "history",
        position: "notes/decision.md",
        depth: "summary",
        name: "Decision",
        summary: "The selected boundary.",
      },
      projection: {
        root: { root_node_id: ROOT_NODE_ID },
        member: { position: "notes/decision.md", depth: "summary" },
      },
      map: {
        roots: [{ root_node_id: ROOT_NODE_ID }],
        members: [{ root: 0, position: "notes/decision.md", depth: "summary" }],
      },
    });
    expect(result.data.projection.root.local_path).toBe(result.data.reference.position.repoRoot);
    expect(parseMap(result.data.map).status).toBe("valid");
    // The default frame is short: the target, and the one Agreement to read before writing there.
    expect(result.data.text).toContain("Terms here (reference, not yours): _agent/agreement.md — read it in full before writing here.");
    expect(result.data.text).not.toContain("contract role: reference");
    expect(result.data.text).not.toContain("FOUNDATION SENTINEL");
    expect(result.data.frame).toMatchObject({ mode: "short", omitted: { contract: 0, skills: 0 } });
    // The protocol's frame, as it renders it, is behind --frame full.
    const full = await runLook(["notes/decision.md"], { frame: "full" });
    expect(full.data.text).toContain("contract role: reference — read, never composed");
    expect(full.data.text).toContain("AGREEMENT SENTINEL");
    expect(full.data.text).not.toContain("FOUNDATION SENTINEL");
    expect(full.data.frame).toEqual({ mode: "full" });
  });

  it("prints a short frame by default and counts what --frame full adds, skills and ancestor Agreements", async () => {
    await fs.mkdir(join(root, "_agent", "skills"), { recursive: true });
    for (const name of ["alpha", "beta"]) {
      await fs.writeFile(join(root, "_agent", "skills", `${name}.md`), `---\nname: ${name}\ndescription: Use when ${name} matters.\n---\n# ${name}\n`);
    }
    await fs.mkdir(join(root, "inner", "_agent"), { recursive: true });
    await fs.writeFile(join(root, "inner", "_agent", "agreement.md"), "---\nname: Inner\nsummary: INNER SENTINEL\n---\n# Inner\n");
    await fs.writeFile(join(root, "inner", "page.md"), "---\nname: Page\n---\n# Page\n");
    git(["add", "."]); git(["commit", "-qm", "frame fixtures"]);
    const short = await runLook(["inner/page.md"], { depth: "name" }, { ...JSON_FLAGS, json: false });
    expect(short.exit, short.stderr).toBe(0);
    expect(short.stdout).toContain("Terms here (reference, not yours): inner/_agent/agreement.md — read it in full before writing here.");
    expect(short.stdout).toContain("Behind frame full: 1 more Agreement, 2 skills, and the Focus lines.");
    for (const left of ["Focus:", "Operating skills:", "alpha", "INNER SENTINEL", "contract role"]) expect(short.stdout).not.toContain(left);
    // Look: is where the protocol's target begins, and it is all there.
    expect(short.stdout).toMatch(/\nLook:\n  position: inner\/page\.md\n/);
    const full = await runLook(["inner/page.md"], { depth: "name", frame: "full" }, { ...JSON_FLAGS, json: false });
    expect(full.stdout).toContain("Focus:");
    expect(full.stdout).toContain("Operating skills:");
    expect(full.stdout).toContain("INNER SENTINEL");
    expect(full.stdout.length).toBeGreaterThan(short.stdout.length);
    // --json: the reference keeps the nearest Agreement, says what it left out, and its skills array is empty because it is.
    const json = await runLook(["inner/page.md"], { depth: "name" });
    expect(json.data.reference.contract.map((entry: { path: string }) => entry.path.split("\\").join("/").endsWith("inner/_agent/agreement.md"))).toEqual([true]);
    expect(json.data.reference.skills).toEqual([]);
    expect(json.data.frame).toEqual({ mode: "short", omitted: { contract: 1, skills: 2 } });
    // Asking for the Agreement itself, or naming the frame to read, is asking about the frame.
    const agreement = await runLook(["inner/page.md"], { depth: "name", agreement: "full" });
    expect(agreement.data.frame.mode).toBe("full");
    expect((await runLook(["inner/page.md"], { depth: "name", contract: "agreement" })).data.frame.mode).toBe("full");
  });

  it("--count answers with one line and nothing else; a --limit read leaves the Here block out", async () => {
    const thread = createThread("counted", "Counted", root);
    appendPost(thread.path, { body: "One.", author: "Scout", name: "First" });
    for (const at = Date.now(); Date.now() === at;) { /* the next millisecond */ }
    appendPost(thread.path, { body: "Two.", author: "Scout", name: "Second" });
    git(["add", "."]); git(["commit", "-qm", "counted thread"]);

    const text = await runLook(["_threads/counted"], { count: true }, { ...JSON_FLAGS, json: false });
    expect(text.exit, text.stderr).toBe(0);
    expect(text.stdout.trim()).toBe("_threads/counted: 2 posts");
    expect(text.stdout.length).toBeLessThan(60);
    const json = await runLook(["_threads/counted"], { count: true });
    expect(json.data).toEqual({ kind: "count", position: "_threads/counted", count: 2, unit: "posts" });
    // The count is the page total look reports, README left out.
    const page = await runLook(["_threads/counted"], { limit: "1" });
    expect(page.data.target.page.total).toBe(2);
    // A folder that is not a Thread counts items; one entry is singular.
    expect((await runLook(["docs/sub"], { count: true }, { ...JSON_FLAGS, json: false })).stdout.trim()).toBe("docs/sub: 1 item");

    for (const [args, flags, said] of [
      [["_threads/counted"], { count: true, depth: "name" }, "takes no other flag"],
      [["notes/decision.md"], { count: true }, "is a file"],
      [["missing"], { count: true }, "No such path"],
      [["//notes/decision.md"], { count: true, map: join(root, "x.map.md") }, "folder on this computer"],
    ] as const) {
      const refused = await runLook([...args], { ...flags }, { ...JSON_FLAGS, json: false });
      expect(refused.exit, said).toBe(1);
      expect(refused.stderr, said).toContain(said);
    }

    // The Here block opens a first look at a Thread; a paged read, which already knows where it is, leaves it out.
    const first = await runLook(["_threads/counted"], {}, { ...JSON_FLAGS, json: false });
    expect(first.stdout).toContain("[Here:");
    const paged = await runLook(["_threads/counted"], { limit: "1" }, { ...JSON_FLAGS, json: false });
    expect(paged.stdout).not.toContain("[Here:");
    expect(paged.stdout).toContain("showing 1 of 2");
    expect(paged.stdout).toContain("entries: 2");
  });

  it("refuses a frame that is neither short nor full, and says what each is", async () => {
    const result = await runLook(["notes/decision.md"], { frame: "tiny" });
    expect(result.exit).toBe(1);
    expect(result.stderr).toContain("--frame must be short or full");
  });

  it("says where the target stands in history, and prints the id write takes", async () => {
    const text = (path: string, flags: Record<string, string | boolean> = { depth: "name" }) =>
      runLook([path], flags, { ...JSON_FLAGS, json: false }).then((result) => result.stdout);
    const blob = (path: string) => git(["hash-object", path]);
    // Committed, unchanged.
    const clean = await text("notes/decision.md");
    expect(clean).toMatch(/\n  history: in history, last changed [0-9a-f]+ \(\d{4}-\d\d-\d\d\)\n/);
    expect(clean).toContain(`\n  if-match: ${blob("notes/decision.md")}\n`);
    expect(clean).not.toContain("placement: history");
    // Changed since.
    await fs.writeFile(join(root, "notes", "decision.md"), "---\nname: Decision\n---\n# Changed\n");
    const changed = await runLook(["notes/decision.md"], { depth: "name" });
    expect(changed.data.history).toMatchObject({ state: "in_history", waiting: 1 });
    expect(await text("notes/decision.md")).toMatch(/history: in history, last changed [0-9a-f]+ \(\d{4}-\d\d-\d\d\); a change is waiting\n/);
    expect(changed.data.if_match).toBe(blob("notes/decision.md"));
    // Never added to history: the answer AX asked for, not the protocol's prompt placement.
    await fs.writeFile(join(root, "notes", "fresh.md"), "---\nname: Fresh\n---\n# Fresh\n");
    const fresh = await runLook(["notes/fresh.md"], { depth: "name" });
    expect(fresh.data.history).toEqual({ state: "not_yet", waiting: 0, commit: null, date: null });
    expect(await text("notes/fresh.md")).toContain("\n  history: not in history yet\n");
    // The protocol's field stays in --json for callers that read it.
    expect(fresh.data.target.placement).toBe("history");
    // A folder says how many of its changes wait; it has no id for write.
    const folder = await runLook(["notes"], { depth: "name" });
    expect(folder.data.history).toMatchObject({ state: "in_history", waiting: 2 });
    expect(folder.data.if_match).toBeNull();
    expect(await text("notes")).toContain("2 changes are waiting");
  });

  it("a read at a commit says which commit, and carries the same short frame", async () => {
    const pin = git(["rev-parse", "HEAD"]);
    const read = await runLook(["notes/decision.md"], { pin, depth: "name" }, { ...JSON_FLAGS, json: false });
    expect(read.exit, read.stderr).toBe(0);
    expect(read.stdout).toContain(`  history: read as it was at ${pin.slice(0, 12)}`);
    expect(read.stdout).toContain("Terms here (reference, not yours)");
    expect(read.stdout).not.toContain("Focus:");
    expect(read.stdout).not.toContain("placement: history");
    const full = await runLook(["notes/decision.md"], { pin, depth: "name", frame: "full" }, { ...JSON_FLAGS, json: false });
    expect(full.stdout).toContain("Focus:");
  });

  it("passes all five canonical rungs through the protocol reader", async () => {
    for (const depth of MAP_DEPTHS) {
      const result = await runLook(["notes/decision.md"], { depth });
      expect(result.exit, `${depth}: ${result.stderr}`).toBe(0);
      expect(result.data.target.depth).toBe(depth);
      expect(result.data.target.member.depth).toBe(depth);
    }

    const children = await runLook(["notes/decision.md"], { depth: "children" });
    expect(children.data.target.children.map((child: { name: string }) => child.name))
      .toEqual(["Decision", "Evidence"]);
    expect(children.data.target).not.toHaveProperty("surface");

    const full = await runLook(["notes/decision.md"], { depth: "full" });
    expect(full.data.target.surface).toContain("# Decision");
    expect(full.data.target).not.toHaveProperty("children");
  }, 20_000);

  it("returns directory surface plus bounded children at full", async () => {
    const result = await runLook(["docs"], { depth: "full", limit: "1" });

    expect(result.exit, result.stderr).toBe(0);
    expect(result.data.target).toMatchObject({
      kind: "directory",
      name: "Documents",
      summary: "Working documents.",
      surface: "# Documents\n\nStart here.\n",
      omittedChildren: 1,
      children: [{ kind: "directory", name: "sub", position: "docs/sub" }],
    });
    expect(result.data.target.children.some((child: { name: string }) => child.name === "README.md"))
      .toBe(false);
  });

  it("keeps explicit Foundation selection isolated", async () => {
    const result = await runLook(["notes/decision.md"], { contract: "foundation" });

    expect(result.exit, result.stderr).toBe(0);
    expect(result.data.reference.contractSource).toBe("foundation");
    expect(result.data.text).toContain("Foundation compatibility.");
    expect(result.data.text).not.toContain("AGREEMENT SENTINEL");
  });

  it("does not treat an ignored but nonexistent README as observed local Content", async () => {
    await fs.writeFile(join(root, ".gitignore"), "README.md\n");
    await fs.mkdir(join(root, "without-readme"));
    await fs.writeFile(join(root, "without-readme", "child.md"), "# Child\n");
    git(["add", ".gitignore", "without-readme/child.md"]);
    git(["commit", "-q", "-m", "add directory without a surface"]);

    const result = await runLook(["without-readme"], { depth: "children" });
    expect(result.exit, result.stderr).toBe(0);
    expect(result.data).toMatchObject({
      portable: true,
      dirty: false,
      local_only_paths: [],
    });
    expect(result.data.target).not.toHaveProperty("surface");
    expect(result.data.map).toBeDefined();
  });

  it("fails closed to a local projection when the root is dirty or the target is ignored", async () => {
    await fs.writeFile(join(root, "notes", "decision.md"), "# Changed\n");
    const dirty = await runLook(["notes/decision.md"], { depth: "full" });
    expect(dirty.exit, dirty.stderr).toBe(0);
    expect(dirty.data).toMatchObject({ portable: false, dirty: true });
    expect(dirty.data).not.toHaveProperty("map");

    git(["checkout", "--", "notes/decision.md"]);
    await fs.writeFile(join(root, ".gitignore"), "ignored.md\n");
    git(["add", ".gitignore"]);
    git(["commit", "-q", "-m", "ignore local note"]);
    await fs.writeFile(join(root, "ignored.md"), "# Private\n");
    const ignored = await runLook(["ignored.md"], { depth: "name" });
    expect(ignored.exit, ignored.stderr).toBe(0);
    expect(ignored.data).toMatchObject({
      portable: false,
      dirty: true,
      local_only_paths: ["ignored.md"],
    });
    expect(ignored.data).not.toHaveProperty("map");
  });

  it("surfaces portability state in human output", async () => {
    await fs.writeFile(join(root, "notes", "decision.md"), "# Changed\n");
    const result = await runLook(
      ["notes/decision.md"],
      { depth: "full" },
      { ...JSON_FLAGS, json: false, quiet: false },
    );

    expect(result.exit, result.stderr).toBe(0);
    expect(result.stdout).toContain("Look:\n  position: notes/decision.md");
    expect(result.stdout).toContain(
      "Map: this computer only — there are changes not yet in history",
    );
  });

  it("fails portable projection closed when HEAD changes during verification", async () => {
    const looked = await assembleContentLook({
      position: join(root, "notes", "decision.md"),
      depth: "summary",
      contractSource: "agreement",
    });
    expect(looked?.status).toBe("ok");
    if (!looked || looked.status !== "ok") return;
    const actual = await gitState(root);
    let reads = 0;
    const projection = await projectPortableMap(looked, {
      readGitState: async () => ({
        ...actual,
        headSha: reads++ === 0 ? actual.headSha : "f".repeat(40),
      }),
    });

    expect(projection).toMatchObject({
      portable: false,
      issue: "The target or Git HEAD changed while verifying the portable Map",
    });
    expect(projection).not.toHaveProperty("map");
  });

  it("reports invalid, remote, missing, and non-Content targets through the error channel", async () => {
    expect((await runLook(["notes/decision.md"], { depth: "deep" })).stderr)
      .toContain("--depth must be one of");
    expect((await runLook(["notes/decision.md"], { contract: "both" })).stderr)
      .toContain("--contract must be");
    expect((await runLook(["https://ideaspaces.xyz/repos/n_example"])).stderr)
      .toContain("look can't open");
    expect((await runLook(["missing.md"])).stderr).toContain("No such path");
    await fs.writeFile(join(root, "data.txt"), "plain data");
    expect((await runLook(["data.txt"])).stderr).toContain("Not a Content target");
  });
});
