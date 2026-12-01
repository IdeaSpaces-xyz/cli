import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// What loadThread hands the protocol's two readers is written down, so a test can count how often each post's
// whole frontmatter reaches a parser (msg_8f6403ac: once through inspectThreadPosts, again through currentThreadMap).
vi.mock("@ideaspaces/protocol", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ideaspaces/protocol")>();
  return { ...actual, inspectThreadPosts: vi.fn(actual.inspectThreadPosts), currentThreadMap: vi.fn(actual.currentThreadMap) };
});

const protocol = await import("@ideaspaces/protocol");
const { loadThread } = await import("../local/threads.js");
const actual = await vi.importActual<typeof import("@ideaspaces/protocol")>("@ideaspaces/protocol");

const temp: string[] = [];
afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); vi.mocked(protocol.inspectThreadPosts).mockClear(); vi.mocked(protocol.currentThreadMap).mockClear(); });

const MAP = "map:\n  roots:\n    - root_node_id: n_0123456789abcdef01234567\n      sha: 0123456789abcdef0123456789abcdef01234567\n  members:\n    - root: 0\n      position: notes/a.md\n      depth: summary\n";

function space(posts: Array<{ file: string; id?: string; kind?: string; extra?: string; raw?: string }>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "is-parse-once-")));
  temp.push(root);
  mkdirSync(join(root, "_agent"));
  writeFileSync(join(root, "_agent", "agreement.md"), "---\nname: Agreement — Space\nsummary: Space.\n---\n");
  const dir = join(root, "_threads", "t");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "README.md"), "---\nname: T\nsummary: T lens\n---\n");
  for (const p of posts) writeFileSync(join(dir, p.file), p.raw ?? `---\nid: ${p.id}\ndate: 2026-11-01T09:00:00.000Z\nkind: ${p.kind ?? "post"}\nauthor: Fixture\nname: ${p.id}\nreferences:\n  - msg_a\n  - msg_b\n${p.extra ?? ""}---\n\nBody.\n`);
  return realpathSync(dir);
}

/** The current Map the protocol finds when every post is handed to it whole, as before. */
function wholeCurrentMap(dir: string) {
  const sources = readdirSync(dir).filter((name) => name.endsWith(".md") && name !== "README.md")
    .map((name) => ({ path: `_threads/t/${name}`, content: readFileSync(join(dir, name), "utf8") }));
  const found = actual.currentThreadMap(sources);
  return { ...found, ...(found.post ? { post: { ...found.post, path: basename(found.post.path) } } : {}), skipped: found.skipped.map((entry) => ({ ...entry, path: basename(entry.path) })) };
}

/** How many times each post's whole file reached one of the protocol's parsers in one loadThread. */
function wholeReads(dir: string) {
  const counts = new Map<string, number>();
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".md") && n !== "README.md")) counts.set(name, 0);
  const whole = (sources: Array<{ path: string; content: string }>) => {
    for (const source of sources) {
      const name = basename(source.path);
      if (source.content === readFileSync(join(dir, name), "utf8")) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  };
  for (const call of vi.mocked(protocol.inspectThreadPosts).mock.calls) whole(call[0]);
  for (const call of vi.mocked(protocol.currentThreadMap).mock.calls) whole(call[0]);
  return Object.fromEntries(counts);
}

describe("loadThread parses each post's frontmatter once", () => {
  it("hands the current-Map reader only the posts a Map could come from or that it names as skipped", () => {
    const dir = space([
      { file: "01-open.md", id: "msg_open", extra: MAP },
      { file: "02.md", id: "msg_2" },
      { file: "03-map.md", id: "msg_3", extra: MAP },
      { file: "04.md", id: "msg_4" },
      { file: "05-snap.md", id: "msg_5", kind: "snapshot" },
      { file: "06-bad-map.md", id: "msg_6", extra: "map: not a map\n" },
      { file: "07.md", id: "msg_7" },
      { file: "08-unreadable.md", raw: "---\nname: no id here\n---\n" },
      { file: "09.md", id: "msg_9" },
    ]);
    const thread = loadThread(dir);
    // The same current Map, and the same posts passed over, as when every post went to the reader whole.
    expect(thread.currentMap).toEqual(wholeCurrentMap(dir));
    expect(thread.currentMap).toMatchObject({ status: "post", post: { id: "msg_3", path: "03-map.md" } });
    expect(thread.currentMap.skipped.map((entry) => entry.reason).sort()).toEqual(["invalid_map", "snapshot_requires_map", "unreadable"]);
    // A post with no Map, of a kind that needs none, reaches a parser whole once.
    expect(wholeReads(dir)).toEqual({ "01-open.md": 2, "02.md": 1, "03-map.md": 2, "04.md": 1, "05-snap.md": 2, "06-bad-map.md": 2, "07.md": 1, "08-unreadable.md": 2, "09.md": 1 });
  });

  it("finds no Map, and the opening's when it is the only one, as before", () => {
    const none = space([{ file: "01-open.md", id: "msg_open" }, { file: "02.md", id: "msg_2" }, { file: "03.md", id: "msg_3" }]);
    expect(loadThread(none).currentMap).toEqual(wholeCurrentMap(none));
    expect(loadThread(none).currentMap).toMatchObject({ status: "none", reason: "no_map" });
    vi.mocked(protocol.inspectThreadPosts).mockClear(); vi.mocked(protocol.currentThreadMap).mockClear();
    loadThread(none);
    expect(wholeReads(none)).toEqual({ "01-open.md": 1, "02.md": 1, "03.md": 1 });
    const opening = space([{ file: "01-open.md", id: "msg_open", extra: MAP }, { file: "02.md", id: "msg_2" }]);
    expect(loadThread(opening).currentMap).toEqual(wholeCurrentMap(opening));
    expect(loadThread(opening).currentMap).toMatchObject({ status: "opening", post: { id: "msg_open" } });
  });
});
