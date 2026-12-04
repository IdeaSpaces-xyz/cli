/**
 * Where an ask stands, by the protocol's one rule (`asksTo`, protocol 0.36.0; Inbox and listening, rule 2): open until the
 * one asked answers it (their reply or mark whose `in_reply_to` names it), the asker withdraws it, or the Thread closes; a person's agent ticks one of their
 * asks off with a `done` mark on it, unless the host says only the reader ends asks there. Every reader in the CLI runs
 * this: `threads inbox` and `threads here`. It reads one Thread's files as `loadThread` gives them, never the index.
 *
 * The reader's names are the caller's, compared exactly. None is worked out from a post: a post's `written_by` is a claim,
 * and one post claiming a name with another agent's address would merge the two (Security's AR-A, v24 msg_3630df5c). An
 * agent's address comes from the host (`--as`, `--readers`), or, for `threads here`, from the Space's Agreements.
 */
import { asksTo, type Ask } from "@ideaspaces/protocol";
import type { LocalThread } from "./threads.js";

/** What the host knows beside a Thread's posts when it reads its asks. */
export interface AskOptions {
  /** Only the reader ends asks in this Thread: an agent's tick ends nothing (the protocol's `onlyReaderEnds`). */
  onlyReaderEnds?: boolean;
}

/** Where each ask to these names stands in one Thread, by the protocol's one rule (`asksTo`), in the Thread's order. */
export function askStates(thread: LocalThread, names: Iterable<string>, options: AskOptions = {}): Ask[] {
  return asksTo(thread.allPosts, [...new Set(names)], {
    unreadable: thread.unreadablePosts, ...(options.onlyReaderEnds ? { onlyReaderEnds: true } : {}),
  });
}
