/**
 * The four parts a launch reads, in the order a home shows them (AX, v26 msg_d3dd2542, Proposed; the human's four parts,
 * msg_fe29ac3d): what this place is about and who's here in the head, which changes little; what happens and what needs
 * you, then the subthreads, in the tail, which changes every turn and has a budget; then the rest, one line of pointers.
 * The words are AX's until Copy gives the parts theirs: one constant here.
 */
import { basename } from "node:path";
import type { InboxReply } from "./inbox.js";
import { referenceBody } from "./thread-launch.js";
import { HERE_CAPS, plain, shortWhen, shownFolder, type HereCaps, type HereConversation, type HereFacts, type HereFiles } from "./thread-here.js";

export const LAUNCH_PARTS = {
  about: "What this place is about",
  who: "Who's here",
  happens: "What happens, and what needs me",
  subthreads: "Subthreads",
} as const;

const ORDER = ["about", "who", "happens", "subthreads"] as const;
/**
 * A part's heading line. Not a Markdown heading: an Agreement and a skill carry their own `##`, and a reader (or AX's check)
 * must find the four parts without mistaking a clause for one.
 */
export const heading = (part: keyof typeof LAUNCH_PARTS) => `[Part ${ORDER.indexOf(part) + 1} of 4: ${LAUNCH_PARTS[part]}]`;

/**
 * The tail's budget at launch, in bytes: what happens and what needs you, the subthreads and the rest, past the card, which
 * never gives way. 8 KB is AX's lean on the head-and-tail card (msg_e1cbcb97), Proposed until the human answers. The
 * posts-since lines give way first, then the lists.
 */
export const TAIL_BYTES = 8 * 1024;

/**
 * Who's here, as the head carries it: one line per actor and what they are to this place (the person, you, who holds it,
 * who listens). Nothing that changes from turn to turn: when they were last here, their asks and who's working are the
 * tail's. Ordered so the same people read the same: the person, you, the holder, then by name.
 */
export function whoIsHereLines(files: HereFiles, facts: HereFacts = {}, caps: HereCaps = HERE_CAPS): string[] {
  const people = new Set(["human", ...(facts.person ?? [])]);
  const from = Date.parse(files.window.from), to = Date.parse(files.window.to);
  const recent = (facts.conversations ?? []).filter((row) => row.working || (row.at !== undefined && Date.parse(row.at) >= from && Date.parse(row.at) <= to));
  const listening = new Set(facts.listening ?? []);
  const rows = new Map<string, { name: string; person: boolean; you: boolean; holds: boolean; listens: boolean }>();
  const row = (name: string) => {
    let found = rows.get(name);
    if (!found) { found = { name, person: people.has(name), you: name === facts.you, holds: false, listens: false }; rows.set(name, found); }
    return found;
  };
  for (const who of files.who) if (who.holds || who.asked.length || who.wrote) row(who.name).holds ||= who.holds;
  for (const conv of recent) row(conv.agent);
  for (const name of listening) row(name).listens = true;
  if (facts.you) row(facts.you).you = true;
  const ordered = [...rows.values()].sort((a, b) => (Number(b.person) - Number(a.person)) || (Number(b.you) - Number(a.you))
    || (Number(b.holds) - Number(a.holds)) || a.name.localeCompare(b.name));
  // The holder is right after you, so at most third, and the smallest list holds 4: it is never cut (AX msg_3edd23d5).
  const shown = ordered.slice(0, Math.max(caps.who, 3));
  const lines = [`${ordered.length} in the last ${files.window.days} days. A name is what \`to\` takes; who wrote a post is a claim:`];
  for (const r of shown) {
    const what = [r.person ? "the person, claimed" : "", r.you ? "you" : "", r.holds ? "holds it" : "", r.listens ? "listening here" : ""].filter(Boolean).join("; ");
    lines.push(`- ${plain(r.name, 80)}${what ? `: ${what}` : ""}`);
  }
  if (ordered.length > shown.length) lines.push(`- and ${ordered.length - shown.length} more: look at this folder lists every post with its author.`);
  return lines;
}

export interface ForYou {
  /** Open asks to you here, oldest first, by the inbox's rule. */
  asks: Array<{ id: string; from: string | null; name?: string }>;
  /** Replies to your posts since the snapshot, oldest first. */
  replies: InboxReply[];
}

/** For you: the asks to you and the replies to you, here, one line each. Who "you" is comes from the app or `--pov`. */
export function forYouLines(you: string | undefined, forYou: ForYou | undefined, max: number): string[] {
  if (!you || !forYou) return ["For you: who you are isn't known to this launch (the app's facts or --pov name you), so nothing is picked out for you."];
  const rows = [
    ...forYou.asks.map((ask) => `- asks you, open: ${ask.id}${ask.from ? ` from ${plain(ask.from, 80)}` : ""}${ask.name ? ` — ${referenceBody(plain(ask.name, 140))}` : ""}`),
    ...forYou.replies.map((reply) => `- replied to you: ${reply.post.id}${reply.writer ? ` from ${plain(reply.writer, 80)}` : ""}, to your ${reply.replying_to}${reply.post.name ? ` — ${referenceBody(plain(reply.post.name, 140))}` : ""}`),
  ];
  if (!rows.length) return [`For you (${plain(you, 80)}): nothing here asks you or replies to you now.`];
  const shown = rows.slice(0, Math.max(0, max));
  return [
    `For you (${plain(you, 80)}): ${forYou.asks.length} open ask${forYou.asks.length === 1 ? "" : "s"}, ${forYou.replies.length} repl${forYou.replies.length === 1 ? "y" : "ies"} since the snapshot. Answer an ask by replying under it:`,
    ...shown,
    ...(rows.length > shown.length ? [`- and ${rows.length - shown.length} more: \`ideaspaces threads inbox\` lists them.`] : []),
  ];
}

/**
 * Who's working now, and lately: the app's conversations here, the running ones first, then the newest, each with its agent
 * and the person's title for it, never its words. A conversation's title is how an agent finds whom to ask about a piece
 * of work without a look (the engine's "ask the right agent" check).
 */
export function workingNowLines(files: HereFiles, facts: HereFacts, caps: HereCaps): string[] {
  if (!facts.conversations) return ["Working now: the app knows, and this launch wasn't given its facts."];
  const now = new Date(files.as_of);
  const from = Date.parse(files.window.from), to = Date.parse(files.window.to);
  const rows = [...facts.conversations]
    .filter((row) => row.working || (row.at !== undefined && Date.parse(row.at) >= from && Date.parse(row.at) <= to))
    .sort((a, b) => (Number(!!b.working) - Number(!!a.working)) || (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0));
  const working = rows.filter((row) => row.working).length;
  if (!rows.length) return ["Working now: no conversation here."];
  const line = (c: HereConversation) => {
    const withWhom = c.launchedBy ? `launched by ${c.launchedBy.id}${c.launchedBy.agent ? ` (${plain(c.launchedBy.agent, 80)})` : ""}` : "with the person";
    const title = c.title ? `, ${JSON.stringify(plain(c.title, 40))}` : "";
    const how = c.how === "started" ? "started here" : c.how === "moved" ? "moved here" : c.how === "launched" && c.from ? `launched from ${c.from}` : c.how === "launched" ? "launched here" : "";
    const wrote = c.wrote?.length ? `wrote ${c.wrote.length}, last ${c.wrote.at(-1)}` : "";
    const at = c.working ? "working now" : c.at ? shortWhen(c.at, now) : "";
    return `- ${c.id} ${plain(c.agent, 80)}, ${withWhom}${title}: ${[how, wrote, at].filter(Boolean).join("; ")}`;
  };
  return [`Working now (${working}), and lately: the app's conversations here, newest first. A row's agent is whom to ask about its work:`,
    ...rows.slice(0, caps.conversations).map(line),
    ...(rows.length > caps.conversations ? [`- and ${rows.length - caps.conversations} more: the Thread's page in the app lists them.`] : [])];
}

/** The subthreads, one row each: path, name, open or closed, how many posts, when the newest was. */
export function subthreadLines(files: HereFiles, caps: HereCaps): string[] {
  if (!files.subthreads.length) return ["None."];
  const now = new Date(files.as_of);
  // A folder name outside <date>-<slug> reaches no line: any writer can make one (Security msg_c48da077, Low 2).
  const lines = files.subthreads.slice(0, caps.subthreads).map((s) => shownFolder(basename(s.path))
    ? `- ${s.path}: ${s.name} (${s.closed ? "closed" : "open"}, ${s.count} post${s.count === 1 ? "" : "s"}${s.newest ? `, ${shortWhen(s.newest, now)}` : ""})`
    : "- a subthread whose folder name isn't shown: `ideaspaces threads list` shows each Thread's parent.");
  if (files.subthreads.length > caps.subthreads) lines.push(`- and ${files.subthreads.length - caps.subthreads} more: \`ideaspaces threads list\` shows each Thread's parent.`);
  return lines;
}

/** The rest, as one line of pointers: the Map, the older posts, the conversations. Materials load on demand, never by default. */
export function restLine(parts: { map?: string; files?: HereFiles; facts?: HereFacts }): string {
  const pieces = [
    parts.map,
    parts.files?.window.older && parts.files.window.cursor ? `older posts (${parts.files.window.older}) before ${parts.files.window.cursor}: look at this folder with since that id, order newer` : undefined,
    parts.facts?.conversations?.length ? `conversations here (${parts.facts.conversations.length}): the Thread's page in the app lists them` : undefined,
  ].filter(Boolean);
  return `The rest: ${pieces.join("; ")}.`;
}
