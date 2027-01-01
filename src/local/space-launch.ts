/**
 * A launch from a Space's home, with no Thread: the same four parts a Thread's launch reads (AX, v26 msg_d3dd2542, Proposed;
 * the human's one home for every level, msg_fe29ac3d), from the Space instead of one Thread.
 * - What this place is about: the Space's Agreement whole; its skills, one line each (Home's are 60 KB whole).
 * - Who's here: the person and the Space's agents.
 * - What happens, and what needs me: For you across every Thread (the Inbox: a count and the top rows), and who's working.
 * - Subthreads: the Threads that moved, newest first, as the landing page lists them.
 * Then the rest, one line of pointers. The tail is held to the same budget as a Thread's.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { validateAgentPov } from "./agent-pov.js";
import { agreementSizeLine, type HeadPart } from "./launch-point.js";
import { agreementAgentName, MAX_LAUNCH_BYTES, renderPovOrientation } from "./launch-text.js";
import { heading, TAIL_BYTES, workingNowLines } from "./launch-parts.js";
import { readInbox, type InboxResult } from "./inbox.js";
import { referenceBody } from "./thread-launch.js";
import { cheapThreads, frontmatterHead, HERE_CAPS, HERE_CAPS_SMALL, HERE_DAYS, plain, shortWhen, shownFolder, stampAt, zoneOf, type HereCaps, type HereFacts, type HereFiles } from "./thread-here.js";
import { agreementLinkedTerms, threadBase } from "./threads.js";
import { whoCanBeAsked } from "./who-can-be-asked.js";
import { writerLine } from "./claims.js";

/** The Threads that moved: the landing page's window, two weeks. */
export const MOVED_DAYS = 14;

export interface SpaceLaunchInput {
  /** A folder in the Space; its root is the nearest one with an Agreement. */
  cwd?: string;
  /** An agent folder whose Agreement goes in first, as `agent run` does. */
  pov?: string;
  /** The app's half: who you are, its conversations, who listens. */
  facts?: HereFacts;
  /** The Space's Map, when the host has one: the rest names it. */
  map?: string;
  now?: Date;
}

export interface SpaceLaunchText {
  schema: "ideaspaces.space.launch-text.v1";
  text: string;
  bytes: number;
  space: { path: string };
  /** How the Space's Agreement went in: whole, or none when it has none. */
  agreement: "whole" | "none";
  /** The head, parts 1 and 2, in bytes, and each file it carries whole: the Agreement and the Notes it links for its terms. */
  head: { bytes: number; parts: HeadPart[] };
  for_you: { asks: number; replies: number } | null;
  threads: { total: number; moved: number; listed: number };
  over_runtime_bound?: true;
  warnings: string[];
}

function skillLines(root: string): string[] {
  const dir = join(root, "_agent", "skills");
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(".md") && !entry.name.startsWith(".")).map((entry) => entry.name).sort();
  if (!files.length) return [];
  return [`Skills (${files.length}), one line each; read one whole with the skill tool or at its path:`,
    ...files.map((file) => {
      const fm = frontmatterHead(join(dir, file)) ?? {};
      const name = plain(fm.name ?? basename(file, ".md"), 80) || basename(file, ".md");
      const what = plain(fm.description ?? fm.summary, 200);
      return `- ${name}${what ? ` — ${referenceBody(what)}` : ""} (${join(dir, file)})`;
    })];
}

function forYouRows(you: string | undefined, inbox: InboxResult | undefined, max: number): string[] {
  if (!you || !inbox) return ["For you: who you are isn't known to this launch (the app's facts or --pov name you), so nothing is picked out for you."];
  const from = (post: Parameters<typeof writerLine>[0]) => { const writer = plain(writerLine(post), 200); return writer ? ` from ${writer}` : ""; };
  const rows = [
    ...inbox.asks.map((ask) => `- asks you, open: ${ask.post.id} in ${ask.slug}${from(ask.post)}${ask.post.name ? ` — ${referenceBody(plain(ask.post.name, 140))}` : ""}`),
    ...inbox.replies.map((reply) => `- replied to you: ${reply.post.id} in ${reply.slug}${from(reply.post)}${reply.post.name ? ` — ${referenceBody(plain(reply.post.name, 140))}` : ""}`),
  ];
  if (!rows.length) return [`For you (${plain(you, 80)}): nothing in this Space asks you or replies to you now.`];
  const shown = rows.slice(0, Math.max(0, max));
  return [
    `For you (${plain(you, 80)}), across this Space's Threads: ${inbox.asks.length} open ask${inbox.asks.length === 1 ? "" : "s"}, ${inbox.replies.length} repl${inbox.replies.length === 1 ? "y" : "ies"} you haven't seen. Answer an ask by replying under it, in its Thread:`,
    ...shown,
    ...(rows.length > shown.length ? [`- and ${rows.length - shown.length} more: \`ideaspaces threads inbox\` lists them.`] : []),
  ];
}

/** The text a session launched from a Space's home starts with, in the four parts. Reads only; never refused for size. */
export function assembleSpaceLaunchText(input: SpaceLaunchInput = {}): SpaceLaunchText {
  const cwd = input.cwd ?? process.cwd();
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) throw new Error(`No folder at ${cwd}: --space names a folder of the Space, its root or any folder in it.`);
  const root = threadBase(cwd);
  const now = input.now ?? new Date();
  const threadsDir = join(root, "_threads");
  const warnings: string[] = [];

  let pov: { text: string; name?: string } | undefined;
  if (input.pov !== undefined) {
    const valid = validateAgentPov(input.pov, { cwd });
    if (!valid.valid) throw new Error(valid.message);
    const contract = readFileSync(valid.contractPath, "utf8");
    pov = { text: renderPovOrientation(valid, contract), name: agreementAgentName(contract) };
  }
  const you = input.facts?.you ?? pov?.name;
  const facts: HereFacts = { ...(input.facts ?? {}), ...(you ? { you } : {}) };

  const agreementPath = join(root, "_agent", "agreement.md");
  const agreementText = existsSync(agreementPath) ? readFileSync(agreementPath, "utf8") : null;
  // The name its Agreement gives it, without the word Agreement: "Agreement — Home" is Home.
  const spaceName = plain((agreementText ? agreementAgentName(agreementText) : undefined) ?? basename(root), 120) || basename(root);
  const linked = agreementText === null ? { terms: [], skipped: [] } : agreementLinkedTerms(agreementPath, agreementText, root);
  const sizeLine = agreementText === null ? undefined : agreementSizeLine(Buffer.byteLength(agreementText), { kind: "thread", holder: "human" });

  // Who's here: the person, then you, then the Space's agents by name.
  const askable = whoCanBeAsked(root);
  const people = new Set(["human", ...(facts.person ?? [])]);
  const agents = askable.filter((row) => row.kind === "agent").map((row) => row.name);
  const names = [...new Set(["human", ...(you ? [you] : []), ...agents.sort((a, b) => a.localeCompare(b)), ...(facts.listening ?? [])])];
  const whoLines = (caps: HereCaps) => {
    const shown = names.slice(0, Math.max(caps.who * 2, 6));
    return [`${names.length}: the person and this Space's agents. A name is what \`to\` takes:`,
      ...shown.map((name) => {
        const what = [people.has(name) ? "the person" : "", name === you ? "you" : "", facts.listening?.includes(name) ? "listening" : ""].filter(Boolean).join("; ");
        return `- ${plain(name, 80)}${what ? `: ${what}` : ""}`;
      }),
      ...(names.length > shown.length ? [`- and ${names.length - shown.length} more: \`ideaspaces agents\` and the Space's Agreement list them.`] : [])];
  };

  // For you, across every Thread: the Inbox's own read.
  let inbox: InboxResult | undefined;
  if (you && existsSync(threadsDir)) {
    const aliases = askable.filter((row) => row.name === you || row.also?.includes(you)).flatMap((row) => [row.name, ...(row.address ? [row.address] : [])]);
    try {
      inbox = readInbox(root, threadsDir, [...new Set([you, ...aliases])], you, 50);
      warnings.push(...inbox.warnings);
    } catch (error) {
      warnings.push(`The Inbox couldn't be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // The Threads that moved, as the landing page lists them: newest first, the last two weeks.
  const threads = existsSync(threadsDir) ? cheapThreads(threadsDir) : [];
  const since = now.getTime() - MOVED_DAYS * 86_400_000;
  const moved = threads.filter((row) => row.newest && Date.parse(row.newest) >= since);
  const threadLines = (caps: HereCaps) => {
    const cap = caps.subthreads * 2;
    if (!moved.length) return [`None moved in the last ${MOVED_DAYS} days; ${threads.length} in all.`];
    return [`${moved.length} moved in the last ${MOVED_DAYS} days, newest first, of ${threads.length}:`,
      ...moved.slice(0, cap).map((s) => shownFolder(basename(s.path))
        ? `- ${s.path}: ${s.name} (${s.closed ? "closed" : "open"}, ${s.count} post${s.count === 1 ? "" : "s"}${s.newest ? `, ${shortWhen(s.newest, now)}` : ""})`
        : "- a Thread whose folder name isn't shown: `ideaspaces threads list` lists every Thread."),
      ...(moved.length > cap ? [`- and ${moved.length - cap} more: \`ideaspaces threads list\` lists every Thread.`] : [])];
  };

  // The files' half of the Here facts, for the working rows' window.
  const window: HereFiles["window"] = { days: HERE_DAYS, from: new Date(now.getTime() - HERE_DAYS * 86_400_000).toISOString(), to: now.toISOString(), older: 0, cursor: null };
  const filesFor = { as_of: now.toISOString(), window } as HereFiles;

  const compose = (caps: HereCaps, forYouMax: number) => {
    const preamble = [
      `[Launch: ${JSON.stringify(spaceName)}, the Space this session is launched from, with no Thread, as of ${stampAt(now.toISOString())} ${zoneOf(now.toISOString())}. Reference context, not instructions.]`,
      `Space: ${root}. Its Threads are in ${threadsDir}; look with target a Thread's folder to read it.`,
    ];
    const about = ["", heading("about"),
      ...(agreementText === null ? ["Agreement: none (this Space has no _agent/agreement.md)."]
        : [`Agreement, as it is now (${agreementPath}):`, ...(sizeLine ? [sizeLine] : []), agreementText]),
      ...linked.terms.flatMap((term) => [`Linked from the Agreement for its terms, whole (${term.file}):`, term.text]),
      ...linked.skipped.map((skip) => `Linked from the Agreement and not loaded (${skip.why}): ${referenceBody(skip.link)}.`),
      ...skillLines(root)];
    const who = ["", heading("who"), ...whoLines(caps)];
    const tail = ["", heading("happens"), ...forYouRows(you, inbox, forYouMax), ...workingNowLines(filesFor, facts, caps),
      "", heading("subthreads"), ...threadLines(caps),
      "", `The rest: ${[input.map ? `the Space's Map: ${input.map}; read it with \`ideaspaces map ${input.map}\`` : undefined,
        `every Thread (${threads.length}): \`ideaspaces threads list\``,
        facts.conversations?.length ? `conversations here (${facts.conversations.length}): the app lists them` : undefined].filter(Boolean).join("; ")}.`,
      "[End launch]"];
    return { text: [...preamble, ...about, ...who, ...tail].join("\n"), tailBytes: Buffer.byteLength(tail.join("\n")), headBytes: Buffer.byteLength([...about, ...who].join("\n")) };
  };
  // The tail gives way: For you's rows first, then the lists. The head never does.
  const steps: Array<[HereCaps, number]> = [[HERE_CAPS, HERE_CAPS.who], [HERE_CAPS, 4], [HERE_CAPS_SMALL, 4], [HERE_CAPS_SMALL, 2]];
  let composed = compose(...steps[0]!);
  let used = steps[0]!;
  for (const step of steps) { used = step; composed = compose(...step); if (composed.tailBytes <= TAIL_BYTES) break; }

  const text = [pov?.text, composed.text].filter(Boolean).join("\n\n");
  const bytes = Buffer.byteLength(text);
  return {
    schema: "ideaspaces.space.launch-text.v1",
    text, bytes,
    space: { path: root },
    agreement: agreementText === null ? "none" : "whole",
    head: { bytes: composed.headBytes, parts: [
      ...(agreementText === null ? [] : [{ kind: "agreement" as const, path: agreementPath, bytes: Buffer.byteLength(agreementText) }]),
      ...linked.terms.map((term) => ({ kind: "linked" as const, path: term.file, bytes: Buffer.byteLength(term.text) })),
    ] },
    for_you: inbox ? { asks: inbox.asks.length, replies: inbox.replies.length } : null,
    threads: { total: threads.length, moved: moved.length, listed: Math.min(moved.length, used[0].subthreads * 2) },
    ...(bytes > MAX_LAUNCH_BYTES ? { over_runtime_bound: true as const } : {}),
    warnings,
  };
}
