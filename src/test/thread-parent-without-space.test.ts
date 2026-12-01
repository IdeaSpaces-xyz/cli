import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Every file read the CLI makes in this file is written down, so a test can say which Threads were read.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const readFileSync = vi.fn(actual.readFileSync);
  return { ...actual, readFileSync, default: { ...actual, readFileSync } };
});

const { listLocal, loadThread, resolveThreadParent } = await import("../local/threads.js");
const { threadsCommand } = await import("../commands/threads.js");

// A Space whose Threads name their parent post three ways: by id in the post's file name, by an id only its
// `id:` line carries, and by path; one names a post that is nowhere. Beside them, a Thread no reader can load
// and a healthy one no parent lives in. All names and ids are synthetic.
const temp: string[] = [];
const originalHome = process.env.HOME;
afterEach(() => { process.env.HOME = originalHome; for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const BY_FILE = "msg_parent-by-file";
const BY_LINE = "msg_parent-by-line";
const BY_FILE_NAME = "2026-11-01T09-00-00-000Z-msg_parent-by-file.md";
const reads = () => vi.mocked(readFileSync).mock.calls.map((call) => String(call[0]));
/** A path with forward slashes: Windows reads with backslashes, and these checks match folder names. */
const slash = (path: string) => path.split("\\").join("/");

function post(dir: string, file: string, id: string, extra = "", name = id) {
  writeFileSync(join(dir, file), `---\nid: ${id}\ndate: 2026-11-01T09:00:00.000Z\nkind: post\nauthor: Fixture\nname: ${name}\nsummary: ${name}, in one line.\n${extra}---\n\nBody of ${id}.\n`);
}

function thread(root: string, slug: string, agreement = `---\nname: Agreement — ${slug}\nsummary: ${slug} terms.\n---\n# ${slug}\n`): string {
  const dir = join(root, "_threads", slug);
  mkdirSync(join(dir, "_agent"), { recursive: true });
  writeFileSync(join(dir, "README.md"), `---\nname: ${slug}\nsummary: ${slug} lens\n---\n\n# ${slug}\n`);
  writeFileSync(join(dir, "_agent", "agreement.md"), agreement);
  return realpathSync(dir);
}

function space() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "is-parent-")));
  temp.push(root);
  process.env.HOME = root;
  mkdirSync(join(root, "_agent"));
  writeFileSync(join(root, "_agent", "agreement.md"), "---\nname: Agreement — Fixture Space\nsummary: Space terms.\n---\n# Space\n");
  const parent = thread(root, "parent");
  post(parent, BY_FILE_NAME, BY_FILE, "", "Parent named in its file");
  post(parent, "2026-11-01T09-05-00-000Z-a-post-named-in-words.md", BY_LINE, `in_reply_to: ${BY_FILE}\n`, "Parent named in its id line");
  const other = thread(root, "other");
  for (let n = 1; n <= 3; n++) post(other, `2026-11-01T10-0${n}-00-000Z-msg_other-${n}.md`, `msg_other-${n}`, n > 1 ? `in_reply_to: msg_other-${n - 1}\n` : "");
  // A stray file: loading this Thread throws, as any Space-wide read would.
  const broken = thread(root, "broken");
  post(broken, "2026-11-01T11-00-00-000Z-msg_broken-1.md", "msg_broken-1");
  writeFileSync(join(broken, "stray.txt"), "not a post\n");
  const child = (slug: string, attachment: string, where: "post" | "agreement" = "post") => {
    const dir = thread(root, slug, where === "agreement" ? `---\nname: Agreement — ${slug}\nsummary: ${slug} terms.\nattached_to: ${attachment}\n---\n# ${slug}\n` : undefined);
    post(dir, `2026-11-02T09-00-00-000Z-msg_${slug}-opening.md`, `msg_${slug}-opening`, where === "post" ? `attached_to: ${attachment}\n` : "");
    post(dir, `2026-11-02T09-01-00-000Z-msg_${slug}-reply.md`, `msg_${slug}-reply`, `in_reply_to: msg_${slug}-opening\n`);
    return dir;
  };
  return {
    root, parent, other, broken,
    byFile: child("by-file", `post:${BY_FILE}`),
    byBareId: child("by-bare-id", BY_FILE, "agreement"),
    byLine: child("by-line", `post:${BY_LINE}`),
    byPath: child("by-path", `_threads/parent/${BY_FILE_NAME}`, "agreement"),
    byTypedPath: child("by-typed-path", `post:_threads/parent/${BY_FILE_NAME}`),
    missing: child("missing", "post:msg_nowhere"),
  };
}

/** Today's answer: every Thread of the Space loaded, the broken one left out, and the parent found among them. */
function spaceWide(root: string, dir: string) {
  return resolveThreadParent(dir, listLocal(root, () => {}));
}

describe("a Thread's parent is resolved without loading the Space", () => {
  it("gives the same parent and title as a Space-wide read, by id, by id line, by path and when missing", () => {
    const s = space();
    const expected = {
      byFile: { attached_to: `post:${BY_FILE}`, id: BY_FILE, slug: "parent", path: `_threads/parent/${BY_FILE_NAME}`, name: "Parent named in its file", summary: "Parent named in its file, in one line." },
      byBareId: { attached_to: BY_FILE, id: BY_FILE, slug: "parent", path: `_threads/parent/${BY_FILE_NAME}`, name: "Parent named in its file", summary: "Parent named in its file, in one line." },
      byLine: { attached_to: `post:${BY_LINE}`, id: BY_LINE, slug: "parent", path: "_threads/parent/2026-11-01T09-05-00-000Z-a-post-named-in-words.md", name: "Parent named in its id line", summary: "Parent named in its id line, in one line." },
      byPath: { attached_to: `_threads/parent/${BY_FILE_NAME}`, id: BY_FILE, slug: "parent", path: `_threads/parent/${BY_FILE_NAME}`, name: "Parent named in its file", summary: "Parent named in its file, in one line." },
      byTypedPath: { attached_to: `post:_threads/parent/${BY_FILE_NAME}`, id: BY_FILE, slug: "parent", path: `_threads/parent/${BY_FILE_NAME}`, name: "Parent named in its file", summary: "Parent named in its file, in one line." },
      missing: { attached_to: "post:msg_nowhere", status: "unresolved" },
    } as const;
    for (const [key, want] of Object.entries(expected)) {
      const dir = s[key as keyof typeof expected];
      expect(spaceWide(s.root, dir), key).toEqual(want);
      // A Thread nobody can load sits in the Space: a read that loads every Thread throws on it; this one never looks.
      expect(resolveThreadParent(dir), key).toEqual(want);
      expect(resolveThreadParent(dir, undefined, loadThread(dir)), key).toEqual(want);
    }
  });

  it("reads no post of a Thread the parent is not in, and none of the Thread it was handed", () => {
    const s = space();
    for (const dir of [s.byFile, s.byPath, s.byLine]) {
      const loaded = loadThread(dir);
      vi.mocked(readFileSync).mockClear();
      expect(resolveThreadParent(dir, undefined, loaded)?.slug).toBe("parent");
      const read = reads().map(slash);
      expect(read.filter((path) => path.includes("/_threads/other/") || path.includes("/_threads/broken/"))).toEqual([]);
      expect(read.filter((path) => path.startsWith(slash(dir)) && !path.endsWith("/_agent/agreement.md"))).toEqual([]);
    }
    // By file name, only the parent post itself is read.
    vi.mocked(readFileSync).mockClear();
    resolveThreadParent(s.byFile, undefined, loadThread(s.byFile));
    expect(reads().map(slash).filter((path) => path.includes("/_threads/parent/"))).toEqual([slash(join(s.parent, BY_FILE_NAME))]);
  });

  it("says ambiguous when two Threads hold the same id, as a Space-wide read does", () => {
    const s = space();
    post(s.other, `2026-11-01T10-09-00-000Z-msg_parent-by-file.md`, BY_FILE, "", "A second post with the same id");
    expect(spaceWide(s.root, s.byFile)).toEqual({ attached_to: `post:${BY_FILE}`, status: "ambiguous" });
    expect(resolveThreadParent(s.byFile)).toEqual({ attached_to: `post:${BY_FILE}`, status: "ambiguous" });
  });

  it("threads open reads each of the Thread's posts once and gives the parent a Space-wide read gives", async () => {
    const s = space();
    const previous = process.cwd(); process.chdir(s.root);
    const stdout = process.stdout.write; const stderr = process.stderr.write;
    let out = "";
    process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    vi.mocked(readFileSync).mockClear();
    try {
      expect(await threadsCommand.run(["open", s.byFile], { depth: "full", limit: "30", order: "newer" }, { json: true, quiet: true, yes: false, help: false })).toBe(0);
    } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(previous); }
    const own = reads().map(slash).filter((path) => path.startsWith(`${slash(s.byFile)}/`) && /msg_by-file-(opening|reply)\.md$/.test(path));
    expect(own.sort()).toEqual([slash(join(s.byFile, "2026-11-02T09-00-00-000Z-msg_by-file-opening.md")), slash(join(s.byFile, "2026-11-02T09-01-00-000Z-msg_by-file-reply.md"))]);
    expect(reads().map(slash).filter((path) => path.includes("/_threads/other/"))).toEqual([]);
    const opened = JSON.parse(out);
    expect(opened.thread.parent).toEqual({ attached_to: `post:${BY_FILE}`, id: BY_FILE, slug: "parent", path: `_threads/parent/${BY_FILE_NAME}`, name: "Parent named in its file", summary: "Parent named in its file, in one line." });
    expect(opened.thread.parent_warning).toBeUndefined();
  });

  it("still refuses a symlinked parent post named by path", async () => {
    const { symlinkSync } = await import("node:fs");
    const s = space();
    symlinkSync(join(s.parent, BY_FILE_NAME), join(s.parent, "alias.md"));
    writeFileSync(join(s.byPath, "_agent", "agreement.md"), "---\nname: Agreement — by-path\nattached_to: _threads/parent/alias.md\n---\n");
    expect(() => resolveThreadParent(s.byPath)).toThrow(/Unexpected thread entry: alias\.md/);
  });
});
