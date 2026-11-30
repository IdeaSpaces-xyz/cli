/**
 * Where an ask stands, by the protocol's one rule (`asksTo`, protocol 0.35.0; Inbox and listening, rule 2): open until the
 * one asked next writes in that Thread, the asker withdraws it, or the Thread closes; a person's agent ticks one of their
 * asks off with a `done` mark on it, unless the host says only the reader ends asks there. Every reader in the CLI runs
 * this: `threads inbox` and `threads here`. It reads one Thread's files as `loadThread` gives them, never the index.
 */
import { asksTo, type Ask } from "@ideaspaces/protocol";
import type { LocalThread } from "./threads.js";
import { isPersonName, nameKey, ROLE_NAMES } from "./writer-identity.js";

/** What the host knows beside a Thread's posts when it reads its asks. */
export interface AskOptions {
  /** Only the reader ends asks in this Thread: an agent's tick ends nothing (the protocol's `onlyReaderEnds`). */
  onlyReaderEnds?: boolean;
}

/**
 * Every name a reader goes by in this Thread: the names given, and the address of each agent that wrote here under one
 * of them (`written_by`), so an agent asked by its name ends its ask by writing beside its person, as before 0.35.0.
 * Never a role or the person's name: an agent that calls itself that adds nothing.
 */
export function readerNames(thread: LocalThread, names: Iterable<string>, person?: string): string[] {
  const given = new Set(names);
  const all = new Set(given);
  for (const post of thread.allPosts) {
    const by = post.writtenBy; // the protocol's own reading of `written_by`, the one asksTo reads
    if (!by || !given.has(by.name) || ROLE_NAMES.has(nameKey(by.name))) continue;
    if (isPersonName(by.name, person, typeof post.frontmatter.author === "string" ? post.frontmatter.author : undefined)) continue;
    all.add(by.agent);
  }
  return [...all];
}

/** Where each ask to these names stands in one Thread, by the protocol's one rule (`asksTo`), in the Thread's order. */
export function askStates(thread: LocalThread, names: Iterable<string>, person?: string, options: AskOptions = {}): Ask[] {
  return asksTo(thread.allPosts, readerNames(thread, names, person), {
    unreadable: thread.unreadablePosts, ...(options.onlyReaderEnds ? { onlyReaderEnds: true } : {}),
  });
}

