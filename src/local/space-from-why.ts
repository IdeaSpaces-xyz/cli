/**
 * A Space made from the person's own sentence (`create --why "<sentence>"`): the first run's Space (Onboarding in the new UI;
 * the human, 2026-12-17 12:56, msg_1550112f). The same rule makes the same Space from a terminal and from the app.
 *
 * - **Its why** is the sentence, verbatim, under "What this place is", quoted so no line of it can become a heading or
 *   frontmatter. The other two sections are prompts.
 * - **Its name** is the sentence's first words as typed, up to the first clause mark, at most 40 characters cut at a word. It
 *   lives in the Space's Agreement (its `name`), nowhere else: `home.map.md` is being retired (Rams, 2026-12-17).
 * - **Its folder** is those words in kebab case, safe on every file system, with `-2`, `-3`, … when taken. No model is needed.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AGREEMENT_TAIL, KIND_PAGES, KIND_REFERENCES } from "../templates/default.js";

/** The longest sentence a Space takes as its why. */
export const WHY_MAX = 2000;
/** The longest name and folder the first words make. */
export const NAME_MAX = 40;

/** Why this sentence can't be a Space's why, or undefined when it can. */
export function whyProblem(why: string): string | undefined {
  if (!why.trim()) return "--why needs the sentence that says what this Space is for.";
  if (why.length > WHY_MAX) return `--why takes at most ${WHY_MAX} characters; this one has ${why.length}.`;
  // Tabs and line breaks are the person's; any other control or format character is not.
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(why)) {
    return "--why holds a control or invisible formatting character. Type the sentence as plain text.";
  }
  return undefined;
}

/** The sentence's first words as typed: up to the first clause mark or line break, at most 40 characters cut at a word. */
export function nameFromWhy(why: string): string {
  // A full stop ends a clause only before a space or the end, so "v2.0", "e.g." and "../" stay whole.
  const first = why.trim().split(/[\n:;!?…—–(\[{]|\.(?=\s|$)/u)[0]!.replace(/\s+/g, " ").trim();
  const words = first || why.trim().replace(/\s+/g, " ");
  if ([...words].length <= NAME_MAX) return words || "Space";
  const cut = [...words].slice(0, NAME_MAX).join("");
  const atWord = cut.replace(/\s+\S*$/u, "");
  return (atWord.trim() || cut).trim();
}

/** The folder for a name: lower-case kebab, letters and digits only, at most 40 characters cut at a hyphen. Never empty, never hidden. */
export function folderFromName(name: string): string {
  const kebab = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const cut = kebab.length <= NAME_MAX ? kebab : kebab.slice(0, NAME_MAX).replace(/-[^-]*$/, "") || kebab.slice(0, NAME_MAX);
  const folder = cut.replace(/-+$/g, "") || "space";
  // A Space syncs to every file system: on Windows these are devices, not folders, so they get a word after them.
  return WINDOWS_DEVICES.test(folder) ? `${folder}-space` : folder;
}

/** Windows' reserved device names, which no file or folder there may take. */
const WINDOWS_DEVICES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/** The first of `folder`, `folder-2`, `folder-3`, … not taken in `parent`. Undefined after 99. */
export function freeFolder(parent: string, folder: string): string | undefined {
  for (let n = 1; n < 100; n++) {
    const candidate = n === 1 ? folder : `${folder}-${n}`;
    if (!existsSync(join(parent, candidate))) return candidate;
  }
  return undefined;
}

/** A YAML scalar that reads back as exactly this text: JSON's quoting, which YAML reads as a double-quoted string. */
const yamlText = (text: string) => JSON.stringify(text);

/** The Space's Agreement: named by the person's first words, its why their sentence, verbatim. */
export function knowledgeWhyAgreementMd(name: string, why: string): string {
  const quoted = why.trim().split(/\r?\n/).map((line) => (line ? `> ${line}` : ">")).join("\n");
  const summary = why.trim().replace(/\s+/g, " ");
  return `---
name: ${yamlText(`Agreement — ${name}`)}
summary: ${yamlText(summary.length > 300 ? `${summary.slice(0, 299)}…` : summary)}
agreement: ${KIND_REFERENCES.knowledge}
---

# Agreement — ${name.replace(/^#+\s*/, "")}

## What this place is

In the owner's own words, as they started it:

${quoted}

## What we want to accomplish

_A prompt. What this place should make possible, and how you would know it worked. Asked in the first conversation, in the
owner's own words; thin is honest, invented is not._

## How work goes here

_A prompt. Three to six lines: what lands where, what a good result looks like. The agent proposes; the owner confirms._

${AGREEMENT_TAIL(KIND_PAGES.knowledge)}`;
}
