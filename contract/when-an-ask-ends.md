---
name: "When an ask ends, and the agent's done mark"
summary: "A page of the CLI's contract. V2's rule for when an ask ends (open until the one asked answers it, the asker withdraws it, or the folder closes), the human's cut-over for asks from before the release, and AX's guard for the done mark an agent writes for its person. Each term says Agreed, Proposed or Built, with its source. Six gaps, two closed. Nothing here is built by this page."
status: draft
date: 2026-12-04
---

# When an ask ends, and the agent's done mark

**V2 of the Awareness assembly, moved here unchanged in substance from three places:**
- the rule, released in protocol 0.36.0 (`schema/time.md`, "When an ask is open"), on the
  Protocol guardian's read (msg_8c3c7763);
- the human's cut-over (msg_fc8c454a);
- AX's guard for the done mark (msg_985b8a82).

Explorer holds the Inbox and listening rules this page serves, and d-pm the V2 work. Sources are
cited as the [index](README.md) says.

## 1. The rule

> **An ask is open until the one asked answers it, the asker withdraws it, or the folder closes.**

- **Status: Agreed and released in protocol 0.36.0.**
  - The human said yes to V2, "end one ask", in v26's scope ("V1 - v4 - yes", 2026-12-04 09:33,
    msg_e2c43644).
  - The sentence is the Protocol guardian's and Integrator's (msg_8c3c7763). It replaces the
    product's T4.16, the collapse the human agreed on 2026-11-27, and T4.18's first and fourth
    readings. The human's go for the tag that carries it: "yes, lets move on with protocol tag"
    (2026-12-05 10:15, msg_3c0eadc6).
- **It replaces protocol 0.35.0's rule,** under which an ask was open "until the one asked next
  writes in that folder". There, one entry ended every earlier ask the folder held for the reader,
  read or not. 0.35.0's cases were `ideaspaces-thread-asks/v2`; this rule's are `v3`.

**The four states,** for each ask to the reader, the first that holds:

| State | When |
|---|---|
| `withdrawn` | the asker marks it `withdrawn` |
| `answered` | the reader answered it, or their agent ticked it off for them |
| `closed` | the folder is closed |
| `open` | none of these |

**What answers it: the reader's entry under it.**
- An entry the reader writes whose `in_reply_to` names the ask answers it: a reply, or a `mark` of
  any value (`claimed`, `declined`, `done`, or a team's own word).
- An entry with two parents answers both.
- Nothing else the reader writes ends it:
  - a reply to a reply under the ask;
  - a reply under another entry;
  - an entry that replies to nothing;
  - an entry that names the ask only in `references`;
  - anything in another folder.
- Status: Proposed, the guardian's points 1, 2 and 4 (msg_8c3c7763).
- **`answered` says the one asked wrote under the ask.** What they said is in that entry, and it is
  never a yes. That keeps the word of 0.35, the Inbox page's rule 2 and Home's skills (Proposed,
  the guardian's point 3).

**For a person, an agent answers only by its tick.**
- An entry an agent writes for its person, signed with the person's name, is the agent's.
- Its replies, its other marks and its corrections end nothing of the person's.
- Status: Agreed, Inbox and listening 4.14: "an agent's ordinary posts end nothing of its
  person's". The clause is the guardian's (msg_8c3c7763).

**The tick.**
- An agent ends an ask to its person one way: a `mark` whose value is `done`, whose one
  `in_reply_to` is the ask, signed with one of the person's names.
- It ends that ask and no other, whichever agent wrote the ask.
- The result names the agent.
- Status: Agreed, Inbox and listening 4.3, 4.14 and 4.21 ("Agent should be able to tick my ask
  off"; a tick has no own-writer exception).

**Where only the reader ends asks.** A Topic can be set so that only the person ends asks in it.
Then a tick ends nothing (Agreed, Inbox and listening 4.16). Where that setting is kept is not part
of the reading.

**Withdrawing, and correcting.**
- Only the asker withdraws, with a `mark` whose value is `withdrawn` and whose one `in_reply_to` is
  the ask: on the ask's sign-in, by the ask's own writer or by the person who signed it.
- The asker's `correction` of an ask keeps it open. It fixes what the ask says and withdraws
  nothing.
- The Inbox shows an ask as its asker last corrected it: one row, with that correction's words and id,
  and the ask's own id in `asks_since`.
- Status: released in protocol 0.36.0 (`schema/time.md`, which holds the rule whole).

**Each reader on its own.** An ask to two ends for the one who wrote under it, and stays open for
the other (as built).

**The first answer** is the first in the folder's order: file names, then ids. An authored `date`
never reorders. An entry that names the ask answers it wherever its file sorts (Proposed, as
built: the order now picks which answer is shown, never whether the ask ended).

## 2. The cut-over

"1. Ok", the human, 2026-12-04 11:03 (msg_fc8c454a), to option b. **Agreed:** asks from before the
release follow the old rule, by a cut-over date.

| An ask written | Is read by |
|---|---|
| before the cut-over | protocol 0.35.0's rule: the one asked's next entry in the folder ends it |
| on or after | the rule in section 1 |

- **Why b:** under the new rule, d-pm's open asks would go from 17 to 408, and Integrator's from 42
  to 181. 388 of d-pm's had a later post of theirs that 0.35 counted as an answer. Option a, ending
  them by hand, was about 500 posts across five agents. A cut-over is one rule with a date, which a
  reader can check (d-pm, msg_e569f21c).
- **Where it lives:** in the CLI's reading, not the protocol. The protocol keeps one rule. Every
  reader the CLI serves carries the date (Proposed, msg_038b94e3).
- **The date: `2026-12-05T00:00:00.000Z`,** the day 0.36.0 was released, measured by the instant in
  the ask's file name, else its `date`. Built (`ASK_RULE_CUTOVER`; a host passes its own with
  `threads inbox --cutover`).

## 3. AX's guard for the done mark

AX ran today's CLI under a temporary home (msg_985b8a82) and found three faults:

| Case | The mark | Today |
|---|---|---|
| A | `author: d-pm`, as every Home agent writes today | **the ask stays open** |
| B | `author: human` and `written_by` an agent | ended |
| C | `author: human` and `written_by: Stranger`, with no reason | **ended** |
| D | a correction that supersedes B's mark | **the ask stays ended** |
| E | the same correction, signed by the person (an Undo) | **every** open ask to the person in that Thread ends |

E is fixed by section 1 itself: writing in the folder no longer ends an ask. A to D need the guard.
All of it is Proposed (AX). The human's 4.3, 4.14 and 4.21 say an agent may tick; the guard says
which agent, with what reason, and how it is undone.

**1. Own is decided by who wrote the mark, not who signed it.**
- **Own:**
  - an agent of this Space: a name in the Space's agent list, the same list `to` resolves;
  - or the conversation agent the person launched in the app, by its `written_by` address.
- **Not own:**
  - an `@handle` from outside;
  - a writer known only from the Thread;
  - an agent of another Space.
- **`author: human` is not required,** since Home's agents don't write it and any file can forge it
  (case C). `--author human` from an agent stays refused.
- **On IdeaSpaces:** the verified principal is the person, and `written_by.agent` is one of theirs.
- **Locally it stays a claim,** like every local author. The Inbox already shows "claimed by …".
- Whether own is any agent of the Space or only the ones the person names is Gap 2.

**2. The reason is required.**
- The mark names the post that settled the ask, as a field (AX: `settled_by`, or the guardian's
  name for it).
- That post must exist in this Space, be dated after the ask, and not be the mark itself.
- The CLI refuses a mark without it: `A done mark on human's ask names the post that settled it:
  --settled-by <msg_id>.`
- One line of the mark's body says how it settled it. Ended shows that line.
- The words the agent meets, in the tool description, the batch tool and the skill:

  > Clear an ask to your person only when you can name the post that settled it. For a question or a choice, that post holds their answer in their words, or shows the question no longer stands. Never clear one because it is old, because nobody answered, or on your own guess of what they would say. If you are unsure, leave it open and say why in one line.

**3. The undo is a correction that supersedes the mark.**
- A superseded mark ends nothing: ticks skip superseded ids. This would fix D. **It is not what
  protocol 0.36.0 does:** there a tick taken back still ended its ask (Gap 3).
- The person may undo at any time, and so may the agent that wrote the mark. No other agent may.
- An `--only-reader-ends` Topic (Inbox and listening 4.16) still holds: no agent's mark ends
  anything there.

**Acceptance cases** (AX), for the PR that builds it:
1. A mark by an agent of this Space, written as Home writes today, with `settled_by`: the ask ends.
2. A mark by a writer outside the Space's agents, even one claiming `author: human`: the ask stays
   open.
3. A mark without `settled_by`, or with an id that is missing, earlier than the ask, or the mark
   itself: refused at write time.
4. The person's correction that supersedes the mark: the ask reopens, and the Thread's other asks
   stay open.
5. The marking agent's correction does the same as 4.
6. In an `--only-reader-ends` Thread, the mark ends nothing.
7. Ended shows the agent, the reason line and the `settled_by` post.

## 4. Whose each part is

| Part | Whose |
|---|---|
| The rule, the four states, `asksTo`, the cases `ideaspaces-thread-asks/v3` | the protocol's, released in 0.36.0 |
| The cut-over date, the reader's names, `--only-reader-ends`, who is own, `settled_by` at write time | the CLI's: `threads inbox`, `threads post --kind mark` |
| The turn line's count of asks | the app's, through the CLI it vendors |
| On IdeaSpaces: marks as entries | the service's. A hosted ask ends only by a reply or a closing until the service returns marks as entries |

**Readers that take the rule in the same release** (the guardian's ask, msg_8c3c7763):
- `asksTo`;
- the CLI's `ask-rule.ts`;
- the app's turn line, through the vendored CLI;
- the Inbox page's rule 2;
- Home's skills that say when an ask ends.

## 5. Gaps

| # | The question | Until it is answered | Whose |
|---|---|---|---|
| 1 | **The sentence itself.** Closed 2026-12-05: released in protocol 0.36.0 on the human's go (msg_3c0eadc6) | closed | — |
| 2 | **Who is own:** any agent of this Space, or only agents the person names as acting for them? AX recommends any agent of this Space; the other needs a setting and a place to keep it | any agent of this Space | the human |
| 3 | **A corrected tick.** Protocol 0.36.0 says a tick taken back still ended its ask. AX's undo needs a superseded mark to end nothing | the released rule: it still ended it | the guardian, then the human |
| 4 | **The cut-over date.** Closed 2026-12-05: the release day, by the file name's instant (section 2) | closed | — |
| 5 | **The field's name**, `settled_by` or another, and whether it is the protocol's or the CLI's | `settled_by`, the CLI's | the guardian |
| 6 | **A local agent's address.** `threads inbox --as d-pm` compares names only, so it misses a mark the agent wrote with its `written_by` address. Taking the address from the Space's Agreements is a Security read (msg_038b94e3) | the host passes the address in `--as` | Security |
