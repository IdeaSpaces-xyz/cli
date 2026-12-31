import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as protocol from "@ideaspaces/protocol";
import { describe, expect, it } from "vitest";
import { plainReason } from "../local/plain.js";
import { SAID_FORBIDDEN_WORDS } from "../said-words.js";

const PAGES = ["words.md", "lists-and-access.md", "share-and-sync.md"];
const page = (name: string) => readFileSync(join("contract", name), "utf8").replace(/\r\n/g, "\n");

/** Two sentences of `sync push` that hold a word on the list today: contract/words.md, Gap W2. */
const NAMED_EXCEPTIONS = [
  "{n} commits you'd send carry conversation numbers",
  "This folder is on IdeaSpaces as {space}, but doesn't say so itself.",
];

/** Every sentence in a table's `said` column, without the italic label that says when it is used. */
function sentences(text: string): string[] {
  const found: string[] = [];
  let column = -1;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) { column = -1; continue; }
    const cells = line.slice(1).replace(/\|\s*$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
    if (cells.includes("`said`")) { column = cells.indexOf("`said`"); continue; }
    if (column < 0 || /^:?-+:?$/.test(cells[0]!)) continue;
    const said = cells[column]!.replace(/\*[^*]+\*/g, "").trim();
    if (said) found.push(said);
  }
  return found;
}

const wordsIn = (said: string) =>
  SAID_FORBIDDEN_WORDS.filter((word) => new RegExp(`(?<![\\w-])${word}(?![\\w-])`, "i").test(said));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : entry.name.endsWith(".ts") ? [join(dir, entry.name)] : []);
}

describe("the words a sentence never contains", () => {
  it("are the same on the contract's page and in the code", () => {
    const block = /## Words `said` never contains[\s\S]*?```text\n([\s\S]*?)```/.exec(page("words.md"))?.[1];
    expect(block?.trim().split(/\s+/)).toEqual([...SAID_FORBIDDEN_WORDS]);
  });

  // The protocol drops its list in a later version; until then the two are one list.
  const theirs = (protocol as Record<string, unknown>).SAID_FORBIDDEN_WORDS;
  it.skipIf(theirs === undefined)("are the protocol's, while it has a list", () => {
    expect([...SAID_FORBIDDEN_WORDS]).toEqual(theirs);
  });

  it("are never taken from the protocol, so it can drop them", () => {
    const from = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"@ideaspaces\/protocol"/g;
    const files = sources("src");
    const imports = files.flatMap((file) => [...readFileSync(file, "utf8").matchAll(from)].map((match) => ({ file, names: match[1]! })));
    expect(imports.length).toBeGreaterThan(50);
    expect(imports.filter(({ names }) => /\bSAID_FORBIDDEN_WORDS\b/.test(names)).map(({ file }) => file)).toEqual([]);
  });

  it.each(PAGES)("are in no sentence of contract/%s", (name) => {
    const said = sentences(page(name));
    expect(said.length).toBeGreaterThanOrEqual(5);
    const wrong = said.filter((sentence) => !NAMED_EXCEPTIONS.some((start) => sentence.startsWith(start)))
      .flatMap((sentence) => wordsIn(sentence).map((word) => `${word}: ${sentence}`));
    expect(wrong).toEqual([]);
  });

  it("replace a failure's own text, and leave a plain one alone", () => {
    for (const word of SAID_FORBIDDEN_WORDS) expect(plainReason(`It said ${word} here`, "Not saved.")).toBe("Not saved.");
    expect(plainReason("The folder is full", "Not saved.")).toBe("The folder is full");
    expect(plainReason("This repo is full", "Not saved.")).toBe("This repo is full");
  });
});
