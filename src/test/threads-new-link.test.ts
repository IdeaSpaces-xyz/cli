/**
 * `threads new --link`: what a new local Thread is about, any number of typed links or web addresses (v24 4.13; UI/UX's card
 * msg_c361b2df §3, "About can hold several things"), beside `--attached-to`'s parent and `--from-note`'s Note. The opening
 * post carries them as `about`, in the protocol's state rule; a post reference is a parent, never an about link.
 */
import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseFrontmatter } from "@ideaspaces/protocol";
import { threadsCommand } from "../commands/threads.js";
import { loadThread } from "../local/threads.js";

const ROOT_ID = "n_0123456789abcdef01234567";
const temp: string[] = [];
const saved = { HOME: process.env.HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL };
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value;
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]) { return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim(); }
function space(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "is-new-link-"))); temp.push(dir);
  process.env.HOME = dir;
  process.env.GIT_CONFIG_GLOBAL = join(dir, "no-global-gitconfig");
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), `---\nname: Agreement — Fixture\nsummary: Fixture.\nroot_node_id: ${ROOT_ID}\n---\n`);
  mkdirSync(join(dir, "Ideas"));
  writeFileSync(join(dir, "Ideas", "garden.md"), "---\nname: Garden\nsummary: What grows where.\n---\n\nThe garden.\n");
  git(dir, "init", "-q", "-b", "main"); git(dir, "config", "user.name", "er"); git(dir, "config", "user.email", "er@example.test");
  git(dir, "add", "-A"); git(dir, "commit", "-qm", "init");
  return dir;
}
async function threads(dir: string, args: string[], options: Record<string, string | boolean>) {
  const before = process.cwd(); process.chdir(dir);
  const stdout = process.stdout.write, stderr = process.stderr.write;
  let out = "", err = "";
  process.stdout.write = ((chunk: string) => { out += chunk; return true; }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => { err += chunk; return true; }) as typeof process.stderr.write;
  try {
    const code = await threadsCommand.run(args, options, { json: true, quiet: false, yes: false, help: false });
    return { code, json: code === 0 && out ? JSON.parse(out) : undefined, err };
  } catch (error) {
    return { code: 1, json: undefined, err: err + (error instanceof Error ? error.message : String(error)) };
  } finally { process.stdout.write = stdout; process.stderr.write = stderr; process.chdir(before); }
}
const opening = (dir: string, slug: string) => {
  const folder = join(dir, "_threads", slug);
  const file = readdirSync(folder).filter((name) => name.endsWith(".md") && name !== "README.md").sort()[0]!;
  return parseFrontmatter(readFileSync(join(folder, file), "utf8")) as Record<string, unknown>;
};

describe("threads new --link", () => {
  it("opens a Thread about several things: typed links and a web address, as written", async () => {
    const dir = space();
    const links = [`folder:@${ROOT_ID}//knowledge/research`, `file:@${ROOT_ID}//data/run.csv`, "https://example.test/a?b=1"];
    const made = await threads(dir, ["new", "about-things"], { about: "About things", link: links.join(",") });
    expect(made.code).toBe(0);
    expect(made.json.about).toEqual(links);
    expect(opening(dir, "about-things").about).toEqual(links);
    expect(loadThread(join(dir, "_threads", "about-things")).about.map((link) => link.raw)).toEqual(links);
  });

  it("goes with a parent post: the opening hangs under it and is about the links", async () => {
    const dir = space();
    const parent = await threads(dir, ["new", "parent"], { about: "Parent" });
    const made = await threads(dir, ["new", "child"], { about: "Child", "attached-to": `post:${parent.json.opening_post_id}`, link: `folder:@${ROOT_ID}//Ideas` });
    expect(made.code).toBe(0);
    const head = opening(dir, "child");
    expect(head.parent).toBe(`post:${parent.json.opening_post_id}`);
    expect(head.about).toEqual([`folder:@${ROOT_ID}//Ideas`]);
  });

  it("goes with --from-note: the Note first, then the links, each once", async () => {
    const dir = space();
    const note = `note:@${ROOT_ID}//Ideas/garden.md`;
    const made = await threads(dir, ["new", "garden"], { "from-note": "Ideas/garden.md", link: `${note},https://example.test/seeds` });
    expect(made.code).toBe(0);
    expect(opening(dir, "garden").about).toEqual([note, "https://example.test/seeds"]);
  });

  it("writes the first link as the legacy attached_to when there is no parent, for readers before 0.33.0", async () => {
    const dir = space();
    await threads(dir, ["new", "legacy"], { about: "Legacy", link: `repo:${ROOT_ID},https://example.test` });
    expect(opening(dir, "legacy").attached_to).toBe(`repo:${ROOT_ID}`);
  });

  it("refuses a post, a word that isn't a link, or an empty value, before anything is written", async () => {
    const dir = space();
    for (const [link, words] of [["post:msg_abc", "a post goes in --attached-to"], ["garden", "Not a link: \"garden\""], ["", "--link requires"], [true, "--link requires"]] as const) {
      const refused = await threads(dir, ["new", "refused"], { about: "Refused", link });
      expect(refused.code, String(link)).toBe(1);
      expect(refused.err, String(link)).toContain(words);
      expect(refused.err).toContain("No Thread created.");
    }
    expect(() => readdirSync(join(dir, "_threads", "refused"))).toThrow();
  });
});

/**
 * Security's TA-A (v24 msg_d0b277ce): --link takes only what the app's engine takes (aboutLinkOf): a web address with no user
 * or password, or a typed link to a Note, file or folder in a named root, a Repo or a hosted Thread; nothing with a space, a
 * quote, a line break or a path that climbs out. Refused before anything is written. The cases are Security's run, plus the
 * kept ones beside them.
 */
describe("threads new --link takes only links the app takes (TA-A)", () => {
  const KEPT = ["http://example.org/a", "https://example.org/a?b=1#c", `note:@${ROOT_ID}//Ideas/garden.md`, `folder:@${ROOT_ID}//knowledge`,
    `file:@${ROOT_ID}//data/run.csv`, `repo:${ROOT_ID}`, "thread:x_0123456789abcdef01234567"];
  const REFUSED = ["javascript:alert(1)", "JavaScript:alert(1)", "vbscript:x", "file:///etc/passwd", "ideaspaces://thread.post", "mailto:a@b.c", "x:y",
    "data:text/html;base64,PGI+", "https://user:pass@a.example/", "https://user@a.example/", "https://example.org/a b", 'https://a.example/x"onmouseover=y',
    "https://a.example/x\nkind: closure", `note:@${ROOT_ID}//../../etc/passwd`, `folder:@${ROOT_ID}//knowledge/./x`, "https://", "note:@//x.md", "repo:n_short"];

  it("keeps each link the app keeps, as written", async () => {
    const dir = space();
    for (const [n, link] of KEPT.entries()) {
      const made = await threads(dir, ["new", `kept-${n}`], { about: "Kept", link });
      expect(made.code, link).toBe(0);
      expect(opening(dir, `kept-${n}`).about, link).toEqual([link]);
    }
  });

  it("refuses every other one before anything is written, and says which", async () => {
    const dir = space();
    for (const [n, link] of REFUSED.entries()) {
      const refused = await threads(dir, ["new", `refused-${n}`], { about: "Refused", link });
      expect(refused.code, JSON.stringify(link)).toBe(1);
      expect(refused.err, JSON.stringify(link)).toMatch(/--link names what the Thread is about: a web address or a typed link .*No Thread created\./s);
      expect(existsSync(join(dir, "_threads", `refused-${n}`)), JSON.stringify(link)).toBe(false);
    }
    // One bad link in a list refuses the whole list.
    const mixed = await threads(dir, ["new", "mixed"], { about: "Mixed", link: `https://example.org/a,javascript:alert(1)` });
    expect(mixed.code).toBe(1);
    expect(existsSync(join(dir, "_threads", "mixed"))).toBe(false);
  });
});
