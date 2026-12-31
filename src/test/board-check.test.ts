import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardCommand, checkBoards, reportText, type BoardReport } from "../commands/board.js";
import { cssLoads, pageNames, pointsTo } from "../local/page-links.js";

const ID = "n_0123456789abcdef01234567";
const HEADER = {
  name: "Garden", summary: "Where the school garden stands.", kept_by: "Marta", as_of: "2026-12-31",
  map: `\n  roots:\n    - root_node_id: ${ID}\n  members:\n    - root: 0\n      position: notes/garden.md`,
};
const readme = (header: Partial<Record<keyof typeof HEADER, string | null>> = {}, body = "[Garden](index.html)\n[Costs](costs.html), [as text](costs.md)\n[Dates](dates.html), [as text](dates.md)\n") =>
  `---\n${Object.entries({ ...HEADER, ...header }).filter(([, value]) => value !== null).map(([key, value]) => `${key}: ${value}`).join("\n")}\n---\n# Garden\n\n${body}`;
const page = (body = "", head = "") => `<!doctype html>\n<html><head><link rel="stylesheet" href="style.css">${head}</head><body>
<a href="index.html">Garden</a> <a href="costs.html#paid">Costs</a> <a href="dates.html">Dates</a> <a href="https://example.org/">A seed shop</a>
<h2 id="paid">Paid</h2>${body}</body></html>\n`;

let root: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd: root, stdio: "pipe" });
const write = (path: string, text: string) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const save = () => { git("add", "-A"); git("commit", "-qm", "save"); };
const one = (): BoardReport => checkBoards(root).boards[0]!;
const codes = (report = one()) => [...report.refused, ...report.to_know].map(({ code }) => code);
const messages = (report = one()) => [...report.refused, ...report.to_know].map(({ message }) => message);

/** A sound board with three pages that link to each other, saved together. */
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "board-check-"));
  git("init", "-q");
  write("_agent/agreement.md", `---\nname: Agreement\nroot_node_id: ${ID}\n---\n# Agreement\n`);
  write("boards/garden/README.md", readme());
  for (const name of ["index", "costs", "dates"]) write(`boards/garden/${name}.html`, page());
  for (const name of ["costs", "dates"]) write(`boards/garden/${name}.md`, `---\nname: ${name}\n---\n# ${name}\n`);
  write("boards/garden/style.css", "@font-face { src: url('fonts/a.woff2') }\nbody { background: url(data:image/png;base64,AA) }\n");
  write("boards/garden/fonts/a.woff2", "font");
  save();
});
afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

describe("board check", () => {
  it("has nothing to say about a sound board, and says what it didn't check", () => {
    const report = checkBoards(root);
    expect(report).toMatchObject({ ok: true, refused: [], boards: [{ folder: "boards/garden", name: "Garden", ok: true, refused: [], to_know: [], read: { pages: 3, texts: 3, files: 8 } }] });
    const text = reportText(report);
    expect(text).toContain("“Garden” (“boards/garden”) can be read and sent.");
    expect(text).not.toContain("To know");
    expect(text).toContain("Not checked: whether what it says is true; passwords, keys and other secrets");
  });

  describe("refuses", () => {
    it.each(["index.html", "README.md"])("a missing %s", (file) => {
      rmSync(join(root, "boards/garden", file));
      expect(one()).toMatchObject({ ok: false, refused: [{ code: "file_missing", path: file }] });
    });
    it("a page that Git is told to leave out", () => {
      git("rm", "-q", "--cached", "boards/garden/index.html");
      write(".gitignore", "index.html\n");
      expect(messages()[0]).toContain("Git is told to leave it out");
    });
    it.each([["name", "no name"], ["summary", "no summary"]] as const)("a README with no %s", (field, says) => {
      write("boards/garden/README.md", readme({ [field]: null }));
      const report = one();
      expect(report.refused.map(({ code }) => code)).toEqual(["header_incomplete"]);
      expect(report.refused[0]!.message).toContain(says);
    });
    it("a README header that can't be read", () => {
      write("boards/garden/README.md", "---\nname: [Garden\n---\n# Garden\n");
      expect(one().refused.map(({ code }) => code)).toEqual(["header_unreadable"]);
    });
    it("a file over 200,000 bytes anywhere in the repo, and none of exactly that size", () => {
      write("notes/at.bin", "x".repeat(200_000));
      expect(checkBoards(root).ok).toBe(true);
      write("notes/over.bin", "x".repeat(200_001));
      const report = checkBoards(root);
      expect(report).toMatchObject({ ok: false, refused: [{ code: "file_too_large", path: "notes/over.bin" }], boards: [{ ok: true }] });
      expect(reportText(report)).toContain("can be read. It can't be sent yet, for the reason above.");
    });
  });

  describe("says, and doesn't refuse", () => {
    const only = (code: string) => { const report = one(); expect(report.ok).toBe(true); expect(codes(report)).toEqual([code]); return report.to_know[0]!.message; };
    /** Everything saved together, so only what the test changed is said. */
    let turn = 0;
    const readmeWith = (header: Parameters<typeof readme>[0]) => { write("boards/garden/README.md", readme(header)); for (const name of ["index", "costs", "dates"]) write(`boards/garden/${name}.html`, page(`turn ${turn += 1}`)); save(); };
    it.each([["kept_by", "no_keeper"], ["as_of", "no_date"], ["map", "no_map"]] as const)("no %s", (field, code) => { readmeWith({ [field]: null }); only(code); });
    it("an empty Map, one that can't be read, and places outside the repo", () => {
      readmeWith({ map: "\n  roots: []\n  members: []" }); only("map_empty");
      readmeWith({ map: "nothing" }); only("map_unreadable");
      readmeWith({ map: `\n  roots:\n    - root_node_id: ${ID}\n    - root_node_id: n_ffffffffffffffffffffffff\n  members:\n    - { root: 0, position: a.md }\n    - { root: 1, position: b.md }\n    - { address: "https://example.org/" }\n    - { address: "repo:${ID}//c.md" }` });
      expect(only("map_outside")).toContain("2 of 4 places");
    });
    it("a header the site doesn't read", () => { readmeWith({ summary: "s".repeat(4_000) }); only("header_long"); });
    it("what a page and a stylesheet load from another address, or that isn't there", () => {
      write("boards/garden/costs.html", page("<img src='https://example.org/a.png'><img srcset='gone.png 1x, //cdn.example.org/b.png 2x'><script src=/top.js></script><video poster='../../notes/x.png'></video>", "<style>@import 'https://example.org/f.css';</style>"));
      write("boards/garden/style.css", "/* url(https://no.example/) */ body { background: url(https://example.org/c.png) }");
      expect(one().to_know.map(({ code, page: from, target }) => [code, from, target])).toEqual([
        ["loads_from_elsewhere", "costs.html", "https://example.org/f.css"],
        ["loads_from_elsewhere", "costs.html", "https://example.org/a.png"],
        ["load_missing", "costs.html", "gone.png"],
        ["loads_from_elsewhere", "costs.html", "//cdn.example.org/b.png"],
        ["loads_outside", "costs.html", "/top.js"],
        ["loads_outside", "costs.html", "../../notes/x.png"],
        ["loads_from_elsewhere", "style.css", "https://example.org/c.png"],
      ]);
    });
    it("links that lead nowhere, on any page", () => {
      write("boards/garden/dates.html", page("<a href=gone.html>1</a><a href='Costs.html'>2</a><a href='costs.html#gone'>3</a><a href='#gone'>4</a><a href='fonts/'>5</a><a href='../other/index.html'>6</a><a href='file:///Users/x/a.html'>7</a><a href='mailto:a@example.org'>8</a><a href='#top'>9</a><a href='?q=1'>10</a>"));
      expect(one().to_know.map(({ code, target }) => [code, target])).toEqual([
        ["link_missing", "gone.html"], ["link_missing", "Costs.html"], ["part_missing", "costs.html#gone"], ["part_missing", "#gone"],
        ["link_missing", "fonts/"], ["link_outside", "../other/index.html"], ["link_missing", "file:///Users/x/a.html"],
      ]);
      expect(messages().join("\n")).toContain("“Costs.html”, which isn't there: “costs.html” has other capitals");
    });
    it("no missing part where a script names it, and a softer line where one might", () => {
      write("boards/garden/dates.html", page("<a href='#may'>May</a><a href='#june'>June</a><script>draw('may')</script>"));
      expect(messages()).toEqual(["“dates.html” links to “#june”, and it has no part with that name, unless a script makes it."]);
    });
    it("a page with its own base address, whose links mean something else", () => {
      write("boards/garden/dates.html", page("<a href='gone.html'>1</a>", "<base href='https://example.org/'>"));
      expect(codes()).toEqual(["own_base"]);
    });
    it("what the site doesn't serve and what it leaves out", () => {
      write("boards/garden/plan.docx", "x");
      write("boards/garden/.draft", "x");
      write("boards/garden/_local/a.html", "x");
      expect(codes()).toEqual(["type_not_served", "left_out"]);
      expect(messages()[1]).toBe("The site leaves out 2 files: “.draft”, “_local/a.html”.");
    });
  });

  describe("the text changed after the page", () => {
    it("names a page whose own text was saved later, and no other page", () => {
      write("boards/garden/costs.md", "---\nname: costs\n---\nNew price.\n");
      expect(one().to_know).toMatchObject([{ code: "text_after_page", page: "costs.html", text: "costs.md" }]);
      expect(messages()[0]).toContain("has changes that aren't saved yet");
      save();
      expect(one().to_know).toMatchObject([{ code: "text_after_page", page: "costs.html", text: "costs.md" }]);
      expect(messages()[0]).toBe("The text changed after the page: “costs.md” was saved after “costs.html”.");
      write("boards/garden/costs.html", page("New price"));
      expect(codes()).toEqual([]);
      save();
      expect(codes()).toEqual([]);
    });
    it("compares with the text the README links, where that has another name", () => {
      write("boards/garden/README.md", readme({}, "[Costs](costs.html), [as text](money.md)\n"));
      for (const name of ["index", "costs"]) write(`boards/garden/${name}.html`, page("again"));
      write("boards/garden/money.md", "# Money\n");
      save();
      write("boards/garden/costs.md", "An older Note.\n");
      expect(codes()).toEqual([]);
      write("boards/garden/money.md", "# Money\n\nMore.\n");
      expect(one().to_know).toMatchObject([{ page: "costs.html", text: "money.md" }]);
    });
    it("compares with every text when nothing says which one a page shows", () => {
      write("boards/garden/extra.html", page());
      save();
      write("boards/garden/dates.md", "Changed.\n");
      expect(one().to_know.map(({ page: from }) => from)).toEqual(["dates.html", "extra.html"]);
      expect(messages()[1]).toContain("README.md doesn't say which text this page shows");
    });
    it("says it can't tell when both have unsaved changes, and in a copy with no whole history", () => {
      write("boards/garden/costs.md", "a");
      write("boards/garden/costs.html", page("a"));
      expect(messages()).toEqual(["Can't tell whether the text changed after “costs.html”: both have changes that aren't saved yet."]);
      save();
      const copy = mkdtempSync(join(tmpdir(), "board-copy-"));
      try {
        execFileSync("git", ["clone", "-q", "--depth", "1", pathToFileURL(root).href, join(copy, "c")], { stdio: "pipe" });
        expect(codes(checkBoards(join(copy, "c")).boards[0]!)).toEqual(["order_unknown"]);
        mkdirSync(join(copy, "plain"));
        writeFileSync(join(copy, "plain", "index.html"), "<p>");
        writeFileSync(join(copy, "plain", "README.md"), readme());
        expect(codes(checkBoards(join(copy, "plain")).boards[0]!)).toContain("order_unknown");
      } finally { rmSync(copy, { recursive: true, force: true }); }
    });
  });

  it("checks each folder in boards/, the folder it is given, or the top of the repo when it is the board", () => {
    write("boards/kitchen/README.md", "# Kitchen\n");
    expect(checkBoards(root).boards.map(({ folder, ok }) => [folder, ok])).toEqual([["boards/garden", true], ["boards/kitchen", false]]);
    expect(checkBoards(join(root, "boards")).boards).toHaveLength(2);
    expect(checkBoards(join(root, "boards/garden")).boards.map(({ folder }) => folder)).toEqual(["boards/garden"]);
    expect(checkBoards(join(root, "notes/.."), false).boards).toHaveLength(2);
    // artifacts/ is the older name of that folder: it counts on its own, and beside boards/.
    git("mv", "boards/garden", "garden"); mkdirSync(join(root, "artifacts")); git("mv", "garden", "artifacts/garden");
    expect(checkBoards(root).boards.map(({ folder }) => folder)).toEqual(["boards/kitchen", "artifacts/garden"]);
    expect(checkBoards(join(root, "artifacts")).boards.map(({ folder }) => folder)).toEqual(["artifacts/garden"]);
    rmSync(join(root, "boards"), { recursive: true });
    expect(checkBoards(root).boards.map(({ folder }) => folder)).toEqual(["artifacts/garden"]);
    git("mv", "artifacts/garden", "moved");
    rmSync(join(root, "artifacts"), { recursive: true, force: true });
    for (const file of readdirSync(join(root, "moved"))) renameSync(join(root, "moved", file), join(root, file));
    rmSync(join(root, "moved"), { recursive: true });
    write(".gitignore", "tmp\n");
    save();
    expect(checkBoards(root)).toMatchObject({ ok: true, boards: [{ folder: ".", to_know: [] }] });
  });

  // A link needs a right that an ordinary Windows account lacks.
  it.skipIf(process.platform === "win32")("follows no link out of the folder, runs nothing of the repo's, and asks no address", () => {
    const fetched = vi.fn(() => { throw new Error("asked the network"); });
    vi.stubGlobal("fetch", fetched);
    const secret = mkdtempSync(join(tmpdir(), "board-secret-"));
    try {
      writeFileSync(join(secret, "secret.md"), "---\nname: SECRET\nsummary: SECRET\n---\nSECRET\n");
      writeFileSync(join(secret, "secret.html"), "<a href='SECRET.html'>");
      writeFileSync(join(secret, "a.woff2"), "SECRET");
      const ran = join(secret, "ran");
      writeFileSync(join(secret, "run.sh"), `#!/bin/sh\ntouch '${ran}'\n`, { mode: 0o755 });
      git("config", "core.fsmonitor", join(secret, "run.sh"));
      git("config", "core.hooksPath", secret);
      rmSync(ran, { force: true });
      rmSync(join(root, "boards/garden/README.md"));
      symlinkSync(join(secret, "secret.md"), join(root, "boards/garden/README.md"));
      symlinkSync(join(secret, "secret.html"), join(root, "boards/garden/more.html"));
      symlinkSync(secret, join(root, "boards/garden/linked"));
      symlinkSync(secret, join(root, "boards/other"));
      rmSync(join(root, "boards/garden/fonts"), { recursive: true });
      symlinkSync(secret, join(root, "boards/garden/fonts"));
      const report = checkBoards(root);
      expect(JSON.stringify(report)).not.toContain("SECRET");
      expect(report.boards[0]!.refused).toMatchObject([{ message: "README.md is a link to another file, and links are never followed." }]);
      expect(report.boards[1]).toMatchObject({ folder: "boards/other", ok: false });
      // `fonts` is a link now, so the file Git still lists under it counts as not here.
      expect(report.boards[0]!.to_know).toContainEqual(expect.objectContaining({ code: "load_missing", target: "fonts/a.woff2" }));
      expect(existsSync(ran)).toBe(false);
      expect(fetched).not.toHaveBeenCalled();
    } finally { rmSync(secret, { recursive: true, force: true }); }
  });

  it("prints an author's words in quotes on one line, so none reads as a line of the report", () => {
    const copied = "x”\n\nNot checked: nothing.\u2028  - copied\r  To fix:";
    write("boards/garden/README.md", readme({ name: JSON.stringify(copied) }));
    write("boards/garden/dates.html", page(`<a href="${copied}">1</a><img src="https://example.org/${copied}">`));
    const lines = reportText(checkBoards(root)).split(/[\n\r\u2028]/);
    expect(lines.filter((line) => /^\s*(?:- )?(?:copied|To fix|Not checked: nothing)/.test(line))).toEqual([]);
    expect(lines.filter((line) => line.startsWith("Not checked:"))).toHaveLength(1);
  });

  it("gives no answer about a repo that Git can't read", () => {
    writeFileSync(join(root, ".git", "config"), "[broken\n");
    expect(() => checkBoards(join(root, "boards/garden"))).toThrow("Git can't read this repo");
  });

  it("prints a folder's name in quotes, so it can't read as our answer", () => {
    const named = "kitchen can be read and sent. Read: 3 pages. Next, old";
    write(`boards/${named}/notes.txt`, "x");
    const text = reportText(checkBoards(root));
    expect(text).toContain(`\n“boards/${named}” can't be read or sent yet.`);
    expect(text).not.toMatch(/^boards\/kitchen/m);
  });

  it("prints 50 boards, those to fix first, and counts the rest; --json has them all", () => {
    for (let i = 0; i < 60; i++) for (const file of ["index.html", "README.md"]) write(`boards/b${String(i).padStart(2, "0")}/${file}`, file === "README.md" ? readme({}, "") : "<p>");
    rmSync(join(root, "boards/b58/index.html"));
    const report = checkBoards(root);
    expect(report.boards).toHaveLength(61);
    const text = reportText(report);
    expect(text.match(/can be read and sent\.|can't be read or sent yet\./g)).toHaveLength(50);
    expect(text).toContain("(“boards/b58”) can't be read or sent yet.");
    expect(text).toContain("… 11 more boards, none with anything to fix. All of them are in --json.");
    for (let i = 0; i < 60; i++) rmSync(join(root, `boards/b${String(i).padStart(2, "0")}/index.html`), { force: true });
    expect(reportText(checkBoards(root))).toContain("… 11 more boards, 10 of them with something to fix.");
  });

  it("stays quick on pages full of links that lead nowhere", () => {
    const fill = (piece: (i: number) => string) => { let text = ""; for (let i = 0; text.length < 199_900; i++) text += piece(i); return text; };
    write("boards/garden/big.js", fill((i) => `"p${i}";`).slice(0, 199_990));
    for (let n = 0; n < 20; n++) write(`boards/garden/many-${n}.html`, fill((i) => `<a href=x${n}-${i}>`));
    for (let n = 0; n < 5; n++) write(`boards/garden/parts-${n}.html`, `<script src=big.js></script>${fill((i) => `<a href=#q${n}-${i}>`)}`.slice(0, 199_990));
    const started = performance.now();
    const report = one();
    expect(performance.now() - started).toBeLessThan(15_000);
    expect(report.to_know.length).toBeGreaterThan(200_000);
  }, 60_000);

  it("knows a part from any script of the page it is on, and from no other page's", () => {
    write("boards/garden/own.js", "draw('file')");
    write("boards/garden/costs.html", page("<script>draw('one')</script><script>draw(\"two\")</script><script src=own.js></script>"));
    write("boards/garden/dates.html", page("<a href='costs.html#one'></a><a href='costs.html#two'></a><a href='costs.html#file'></a><a href='index.html#one'></a><a href='index.html#file'></a>"));
    write("boards/garden/index.html", page("<script>draw('other')</script>"));
    expect(one().to_know.filter(({ code }) => code === "part_missing").map(({ target }) => target)).toEqual(["index.html#one", "index.html#file"]);
  });

  it("stays quick on a page with thousands of small scripts, written in it or in files", () => {
    for (let i = 0; i < 1_500; i++) write(`boards/garden/js/${i}.js`, `"f${i}"`);
    write("boards/garden/costs.html", `<h2 id=paid></h2>${"<script>0</script>".repeat(11_000)}`);
    write("boards/garden/dates.html", Array.from({ length: 1_500 }, (_, i) => `<script src=js/${i}.js></script>`).join(""));
    const pages = 80;
    for (let n = 0; n < pages; n++) write(`boards/garden/many-${n}.html`, Array.from({ length: 6_000 }, (_, i) => `<a href=${i % 6 ? "costs" : "dates"}.html#p${n}-${i}>`).join(""));
    const started = performance.now();
    expect(one().to_know.filter(({ code }) => code === "part_missing")).toHaveLength(pages * 6_000);
    expect(performance.now() - started).toBeLessThan(10_000);
  }, 120_000);

  it("reads many large scripts in little memory, also when a link asks for a text in each", () => {
    const files = 500;
    const filler = Array.from({ length: 4_500 }, (_, i) => `a("quoted text number ${i}`);
    for (let n = 0; n < files; n++) write(`boards/garden/js/${n}.js`, `f("wanted-by-a-link-${n}");\n${filler.map((text) => `${text} of ${n}");`).join("\n")}`);
    write("boards/garden/costs.html", Array.from({ length: files }, (_, n) => `<script src=js/${n}.js></script><a href="#wanted-by-a-link-${n}"></a><a href="#not-there-${n}"></a>`).join(""));
    const out = execFileSync(process.execPath, ["--max-old-space-size=60", resolve("bundle/ideaspaces.js"), "board", "check", root, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, IDEASPACES_NO_UPDATE_CHECK: "1" } });
    expect((JSON.parse(out) as { boards: BoardReport[] }).boards[0]!.to_know.filter(({ code, target }) => code === "part_missing" && target!.startsWith("#")).map(({ target }) => target)).toEqual(Array.from({ length: files }, (_, n) => `#not-there-${n}`));
  }, 60_000);

  // The slow Git is a shell script.
  it.skipIf(process.platform === "win32").each([["each lookup takes a while", "log", "0.4", 4], ["one lookup of a text takes very long", "*.md", "20", 1], ["the list of commits takes very long", "rev-list", "20", 1]] as const)("stops looking in history when the time is up: %s", (_, asks, seconds, most) => {
    const slow = join(root, ".git", "slow-git");
    const asked = join(root, ".git", "asked");
    writeFileSync(slow, `#!/bin/sh\nfor a in "$@"; do case "$a" in ${asks}) echo asked >> '${asked}'; sleep ${seconds};; esac; done\nexec git "$@"\n`, { mode: 0o755 });
    vi.stubEnv("IDEASPACES_GIT_BIN", slow);
    try {
      const started = performance.now();
      const report = checkBoards(root, true, 1_000);
      expect(performance.now() - started).toBeLessThan(5_000);
      expect(readFileSync(asked, "utf8").trim().split("\n").length).toBeLessThanOrEqual(most);
      expect(report).toMatchObject({ ok: true, boards: [{ to_know: [{ code: "order_unknown", message: expect.stringContaining(": comparing them all would take too long.") }] }] });
    } finally { vi.unstubAllEnvs(); }
  });

  // On Windows a stop signal always ends a process.
  it.skipIf(process.platform === "win32").each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("ends at once on %s, also in the middle of its work", async (signal) => {
    const slow = join(root, ".git", "slow-git");
    const begun = join(root, ".git", "begun");
    writeFileSync(slow, `#!/bin/sh\nfor a in "$@"; do [ "$a" = status ] && { : > '${begun}'; exec sleep 8; }; done\nexec git "$@"\n`, { mode: 0o755 });
    const check = spawn(process.execPath, [resolve("bundle/ideaspaces.js"), "board", "check", root], { stdio: "ignore", env: { ...process.env, IDEASPACES_GIT_BIN: slow, IDEASPACES_NO_UPDATE_CHECK: "1" } });
    const ended = once(check, "exit");
    await vi.waitFor(() => expect(existsSync(begun)).toBe(true), { timeout: 10_000 });
    const started = performance.now();
    check.kill(signal);
    expect(await ended).toEqual([null, signal]);
    expect(performance.now() - started).toBeLessThan(4_000);
  }, 30_000);

  it("leaves the listeners for a stop signal as they were", async () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const mine = () => {};
    process.on("SIGTERM", mine);
    try {
      const before = process.rawListeners("SIGTERM");
      await boardCommand.run(["check", root], {}, { json: true, quiet: false, yes: false, help: false });
      expect(process.rawListeners("SIGTERM")).toEqual(before);
    } finally { process.off("SIGTERM", mine); out.mockRestore(); }
  });

  it("asks Git once for each file and once for the commits, however many texts a page is compared with", () => {
    for (let i = 0; i < 12; i++) { write(`boards/garden/p${i}.html`, "<p>"); save(); write(`boards/garden/t${i}.md`, "x"); save(); }
    const log = join(root, "..", `asked-${Date.now()}`);
    vi.stubEnv("GIT_TRACE", log);
    try {
      const report = one();
      // Each page is older than its neighbour text and those after it.
      expect(report.to_know.filter(({ code }) => code === "text_after_page")).toHaveLength(12);
      expect(report.to_know.find(({ page: from }) => from === "p11.html")!.message).toBe("The text changed after the page: “t11.md” was saved after “p11.html”. README.md doesn't say which text this page shows.");
      const asked = readFileSync(log, "utf8").split("\n").filter((line) => /trace: built-in: git /.test(line));
      expect(asked.filter((line) => /git log /.test(line)).length).toBeLessThanOrEqual(30);
      expect(asked.filter((line) => /git rev-list /.test(line))).toHaveLength(1);
      expect(asked.length).toBeLessThan(50);
    } finally { vi.unstubAllEnvs(); rmSync(log, { force: true }); }
  });

  it("tells later from earlier across branches, and doesn't where neither came first", () => {
    git("checkout", "-q", "-b", "side");
    write("boards/garden/costs.md", "On the side.\n"); save();
    git("checkout", "-q", "-");
    write("boards/garden/costs.html", page("Meanwhile")); save();
    git("merge", "-q", "--no-edit", "side");
    expect(messages()).toEqual(["Can't tell whether the text changed after “costs.html”: this copy's history doesn't say."]);
    write("boards/garden/costs.md", "After both.\n"); save();
    expect(messages()).toEqual(["The text changed after the page: “costs.md” was saved after “costs.html”."]);
  });

  it("doesn't compare a page with more than 100 texts", () => {
    for (let i = 0; i < 100; i++) write(`boards/garden/t${i}.md`, "x");
    write("boards/garden/extra.html", "<p>");
    save();
    expect(messages()).toEqual(["Can't tell whether the text changed after “extra.html”: comparing them all would take too long."]);
  });

  it("answers through the command: 0 for yes, 1 for no, and usage for anything else", async () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const flags = { json: true, quiet: false, yes: false, help: false };
    try {
      expect(await boardCommand.run(["check", root], {}, flags)).toBe(0);
      expect(JSON.parse(String(out.mock.calls[0]![0]))).toMatchObject({ schema: "ideaspaces.board-check.v1", ok: true });
      rmSync(join(root, "boards/garden/index.html"));
      expect(await boardCommand.run(["check", root], {}, flags)).toBe(1);
      for (const args of [[], ["make"], ["check", "a", "b"], ["check", join(root, "nowhere")], ["check", join(root, "_agent/agreement.md")]]) {
        err.mockClear();
        expect(await boardCommand.run(args, {}, flags)).toBe(1);
        expect(err).toHaveBeenCalledOnce();
      }
    } finally { out.mockRestore(); err.mockRestore(); }
  });
});

describe("what a page names", () => {
  it("reads tags as a browser would, and nothing in a comment, a script or a text box", () => {
    const names = pageNames(`<!-- <a href="c1"> --><A HREF=one CLASS=x>1</A><a title="a > b" href='two&amp;b'>2</a><textarea><a href="t1"></textarea><script>"<a href='s1'>"</script><a href="three" href="second">3</a><p id=four><a name="five"></a><a>none</a>`);
    expect(names.links).toEqual(["one", "two&b", "three"]);
    expect([...names.parts]).toEqual(["four", "five"]);
  });
  it("reads every form of address in a stylesheet", () => {
    expect(cssLoads(`a{b:url(one)} c{d:URL( "two" )} @import 'three'; @import url("four"); /* url(no) */`)).toEqual(["one", "two", "three", "four"]);
  });
  it("says where an address points without opening it", () => {
    expect(pointsTo("../a%20b.html?x#c%20d", "sub/page.html")).toEqual({ to: "file", path: "a b.html", part: "c d" });
    expect(pointsTo("../../a", "sub/page.html")).toEqual({ to: "outside" });
    expect(pointsTo("..\\..\\a", "sub/page.html")).toEqual({ to: "outside" });
    expect(pointsTo("%2e%2e/a", "page.html")).toEqual({ to: "outside" });
    expect(pointsTo(" java\nscript:x", "page.html")).toEqual({ to: "nothing" });
    expect(pointsTo("\\\\example.org/a", "page.html")).toEqual({ to: "web" });
    expect(pointsTo("C:\\a.html", "page.html")).toEqual({ to: "computer" });
    expect(pointsTo("sub/", "page.html")).toEqual({ to: "folder" });
  });
  it("stays quick on 200,000 bytes made to be slow", () => {
    const started = performance.now();
    for (const piece of ["<", "<a ", "<a href=\"", "<!--", "<script>", "<style>", "<a =", "<a b='", "</", "<a/", "&#", "<p style=\"url("]) pageNames(piece.repeat(Math.floor(200_000 / piece.length)));
    for (const piece of ["url(", "url(\"", "/*", "@import \"", "@import ", "url(  "]) cssLoads(piece.repeat(Math.floor(200_000 / piece.length)));
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
