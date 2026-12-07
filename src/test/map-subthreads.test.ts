import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mapCommand } from "../commands/map.js";
import { appendPost, createThread } from "../local/threads.js";
import type { GlobalFlags } from "../types.js";

// `map <thread>` is how a Thread is traversed: its subthreads as far down as asked, each with a name,
// a goal, a state and the path that opens it.

const JSON_FLAGS: GlobalFlags = { json: true, quiet: true, yes: false, help: false };
const TEXT: GlobalFlags = { json: false, quiet: true, yes: false, help: false };
let root: string;
let cwd: string;

function space(dir: string) {
  mkdirSync(join(dir, "_agent"), { recursive: true });
  writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Agreement — Space\nsummary: Space terms.\n---\n# Space\n");
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
}

/** A Thread with its goal in its Agreement, under a post when one is given. Returns its opening post's id. */
function thread(at: string, slug: string, name: string, under?: string) {
  const made = createThread(slug, name, at, under ? `post:${under}` : undefined);
  writeFileSync(join(made.path, "_agent", "agreement.md"), `---\nname: Agreement — ${name}\nsummary: The goal of ${name}.\n${under ? `attached_to: post:${under}\n` : ""}---\n`);
  const opening = appendPost(made.path, { body: "Opening", name, summary: `Opened ${name}.`, author: "Scout", ...(under ? { parent: `post:${under}`, attachedTo: `post:${under}` } : {}) });
  return { path: made.path, id: opening.post.id };
}

const close = (path: string) => appendPost(path, { body: "Done.", author: "Scout", closed: true });

async function run(args: string[], flags: Record<string, string | boolean> = {}, global: GlobalFlags = TEXT) {
  let out = "";
  let err = "";
  const stdout = process.stdout.write;
  const stderr = process.stderr.write;
  process.stdout.write = ((s: string) => { out += s; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((s: string) => { err += s; return true; }) as typeof process.stderr.write;
  let exit: number;
  try { exit = await mapCommand.run(args, flags, global); } finally { process.stdout.write = stdout; process.stderr.write = stderr; }
  return { exit, out, err, data: global.json && out ? JSON.parse(out) : undefined };
}

let top: { path: string; id: string };
let inner: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "is-subtree-")));
  cwd = process.cwd();
  process.chdir(root);
  space(root);
  top = thread(root, "top", "Top");
  const open = thread(root, "a-open", "Open one", top.id);
  thread(root, "deeper", "Deeper one", open.id);
  close(thread(root, "b-done", "Finished one", top.id).path);
  const shut = thread(root, "c-shut", "Shut one", top.id);
  thread(root, "still-going", "Still going", shut.id);
  close(shut.path);
  // A subthread kept in a repository of the Space.
  inner = join(root, "knowledge", "product");
  space(inner);
  thread(inner, "d-inner", "Inner one", top.id);
});

afterEach(() => {
  process.chdir(cwd);
  rmSync(root, { recursive: true, force: true });
});

const names = (data: { subthreads: Array<{ name: string; level: number }> }) => data.subthreads.map((node) => `${node.level} ${node.name}`);

describe("map at a Thread", () => {
  it("gives one level by default, with each one's name, goal, state and path", async () => {
    const mapped = await run(["_threads/top"]);
    expect(mapped.exit, mapped.err).toBe(0);
    expect(mapped.out).toContain("Open one");
    expect(mapped.out).toContain("The goal of Open one.");
    expect(mapped.out).toContain(join("_threads", "a-open"));
    expect(mapped.out).toContain("Inner one");
    expect(mapped.out).toContain("ideaspaces map <path>");
    expect(mapped.out).not.toContain("Deeper one");
    const data = (await run(["_threads/top"], {}, JSON_FLAGS)).data;
    expect(names(data)).toEqual(["1 Open one", "1 Shut one", "1 Inner one"]);
    expect(data.subthreads[0]).toMatchObject({ goal: "The goal of Open one.", closed: false, path: join(root, "_threads", "a-open"), subthreads: 1 });
  });

  it("counts a finished subthread and lists it when asked; a closed one with work still open under it is never hidden", async () => {
    const mapped = await run(["_threads/top"], {}, JSON_FLAGS);
    expect(mapped.data).toMatchObject({ closed_not_listed: 1 });
    expect(names(mapped.data)).toContain("1 Shut one");
    expect((await run(["_threads/top"])).out).toContain("1 closed not listed (--with-closed lists it)");
    expect(names((await run(["_threads/top"], { "with-closed": true }, JSON_FLAGS)).data)).toContain("1 Finished one");
  });

  it("goes as far down as asked", async () => {
    expect(names((await run(["_threads/top"], { levels: "all" }, JSON_FLAGS)).data))
      .toEqual(["1 Open one", "2 Deeper one", "1 Shut one", "2 Still going", "1 Inner one"]);
    expect(names((await run(["_threads/top"], { levels: "2" }, JSON_FLAGS)).data)).toContain("2 Deeper one");
  });

  it("finds a subthread in the outer Space from a Thread kept in an inner one", async () => {
    thread(root, "outer-child", "Outer child", thread(inner, "inner-top", "Inner top").id);
    expect(names((await run([join(inner, "_threads", "inner-top")], {}, JSON_FLAGS)).data)).toEqual(["1 Outer child"]);
  });

  it("refuses a depth or a level count it can't take, saying which flag to use", async () => {
    for (const flags of [{ levels: "0" }, { levels: "far" }, { depth: "full" }, { where: "open" }]) {
      const refused = await run(["_threads/top"], flags);
      expect(refused.exit, JSON.stringify(flags)).toBe(1);
      expect(refused.err).toContain("--levels");
    }
  });
});
