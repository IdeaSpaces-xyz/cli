/**
 * Where an ask stands, by the protocol's one rule (`asksTo`, protocol 0.36.0; Inbox and listening, rule 2): open until the
 * one asked answers it (their reply or mark whose `in_reply_to` names it, or names the asker's correction of it), the asker
 * withdraws it with a `withdrawn` mark, or the Thread closes; an ask written before {@link ASK_RULE_CUTOVER} reads by 0.35.0's; a person's agent ticks one of their
 * asks off with a `done` mark on it, unless the host says only the reader ends asks there. Every reader in the CLI runs
 * this: `threads inbox` and `threads here`. It reads one Thread's files as `loadThread` gives them, never the index.
 *
 * The reader's names are the caller's, compared exactly. None is worked out from a post: a post's `written_by` is a claim,
 * and one post claiming a name with another agent's address would merge the two (Security's AR-A, v24 msg_3630df5c). An
 * agent's address comes from the host (`--as`, `--readers`), or, for `threads here`, from the Space's Agreements.
 */
import { asksTo, type Ask } from "@ideaspaces/protocol";
import type { LocalThread } from "./threads.js";

/**
 * When the CLI changed rules (the human, 2026-12-04, v26 msg_fc8c454a, item 1, option b): an ask written before this instant,
 * by its file name, is read by protocol 0.35.0's rule, under which any later post of the reader's ended it. So the asks a reader
 * had ended by writing elsewhere stay ended, and only asks written since read by 0.36.0's rule. It is the day protocol 0.36.0
 * was released, 2026-12-05; a host whose CLI took the rule later passes its own instant with `--cutover`.
 */
export const ASK_RULE_CUTOVER = "2026-12-05T00:00:00.000Z";

/** What the host knows beside a Thread's posts when it reads its asks. */
export interface AskOptions {
  /** Only the reader ends asks in this Thread: an agent's tick ends nothing (the protocol's `onlyReaderEnds`). */
  onlyReaderEnds?: boolean;
  /** The instant asks before it read by the earlier rule (the protocol's `anyEntryAnswersBefore`); `null` for none. Default {@link ASK_RULE_CUTOVER}. */
  cutover?: string | null;
}

/** Where each ask to these names stands in one Thread, by the protocol's one rule (`asksTo`), in the Thread's order. */
export function askStates(thread: LocalThread, names: Iterable<string>, options: AskOptions = {}): Ask[] {
  const cutover = options.cutover === undefined ? ASK_RULE_CUTOVER : options.cutover;
  return asksTo(thread.allPosts, [...new Set(names)], {
    unreadable: thread.unreadablePosts, ...(options.onlyReaderEnds ? { onlyReaderEnds: true } : {}),
    ...(cutover !== null ? { anyEntryAnswersBefore: cutover } : {}),
  });
}
