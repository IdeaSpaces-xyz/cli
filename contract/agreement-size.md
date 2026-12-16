---
name: "An Agreement's size: whole, 10 KB, and the line"
summary: "A page of the CLI's contract. V3 of the Awareness assembly: an Agreement always comes whole and is never cut; past 10,240 bytes of its file it carries one line saying so, worded by who may edit it; a holder closes what is settled by reference. Each term says Agreed, Proposed or Built. Built (cli#363). Two gaps."
status: draft
date: 2026-12-04
---

# An Agreement's size: whole, 10 KB, and the line

**V3 of the Awareness assembly, moved here unchanged in substance:**
- the human's yes to 10 KB and its three companions (msg_56312bf0);
- AX's shape of the line (msg_47c0d917, sections 1 to 3);
- what `cli#363` builds.

d-pm holds it. Sources are cited as the [index](README.md) says.

## 1. The rules

| # | Rule | Status | Source |
|---|---|---|---|
| 1 | **An Agreement always comes whole.** No launch cuts an Agreement, a Thread's or an agent's own: "Agreements should be whole but agent should be aware that we are exceeding the size and thus revisit blaoting" | Agreed, 2026-12-04 09:33 | msg_e2c43644 |
| 2 | **The figure is 10 KB: 10,240 bytes of the file as it is on disk, frontmatter included.** Bytes, not tokens, so both routes and `wc -c` count the same | Agreed, 2026-12-04 09:40 ("1. Yes"); the measure is AX's | msg_56312bf0; msg_47c0d917 §1 |
| 3 | **Past 10,240 bytes, one line says so,** on the Agreement's own header, right after its name and before its text. At or under it, nothing is shown | Proposed (AX) | msg_47c0d917 §2 |
| 4 | **A holder closes what is settled by reference, without the human's yes.** No term may change, the human's words stay verbatim in the linked post, and each closing is one row in the record of changes: "closed by reference, no term changed" | Agreed, 2026-12-04 09:40 ("2. Yes"): the human's standing yes for closing by reference only | msg_56312bf0 |
| 5 | **The skill `close-by-reference` is Home's.** d-pm writes it, with AX's test and the one-line shape; the line names it | Agreed, 09:40 ("3. Ok") | msg_56312bf0 |
| 6 | **The record of changes keeps all its rows,** for now | Agreed, 09:40 ("4. hold it") | msg_56312bf0 |
| 7 | **The cap gives way, never the core.** When both Agreements and the Note alone pass the launch's 16 KiB, the cap gives way (`core_over_cap`), and the session's Map gets 4 KiB past them | Proposed (Integrator, from rule 1); Built on cli#363 | msg_038b94e3 |
| 8 | **Size alone never refuses a launch.** `agent run` refuses only past the runtime's own bound: 120 KiB, or 28 KiB on Windows | Proposed (d-pm, from rule 1, msg_e569f21c item 3); Built on cli#363 | cli#363, `f6c19fc` |
| 9 | **A launch from a post has no size limit.** Nothing is lowered, dropped or cut for size: the Map at its authored depths, every post since the snapshot, the lists on their own counts; `--budget` is an agent's own choice. Past what one command-line argument takes, `agent run` hands the runtime the text as a file (`--append-system-prompt-file` on Claude Code, a file path on Pi). Replaces rules 7 and 8's cap and bound for a launch from a post | Agreed, 2026-12-16 13:46 and 13:49, the human: "We shouls allow for context closing and reload to have no limit"; d-pm's four answers | v27 msg_730006c3 |
| 10 | **One builder for every way an agent comes into a Thread.** The post whole, plus its own Map at the author's depth when it has one; the Thread's frame; the history as lines (the newest ten, the rest counted with how to page; every post is one switch, held until the human chooses), the newest whole; the commit at launch as the pin; a line saying what the launch gave. The Map is optional. Opening a conversation in a Thread, launching from a post and continuing from a package are the same builder; `--package` only insists on a Map | Agreed, 2026-12-16 14:29, the human: "A" | v27 msg_e7f1aa9a |

## 2. The line

As built on `cli#363` (`src/local/launch-point.ts`, `agreementSizeLine`). `{n}` is the file's bytes, with thousands marked:

| Who may edit it | The line |
|---|---|
| The agent holds it | `(This Agreement is {n} bytes, past the 10,240 (10 KB) an Agreement aims for. Loaded whole. You hold it: when you next edit it, close what is settled to one line and a link (skill close-by-reference).)` |
| Someone else holds it | `(This Agreement is {n} bytes, past the 10,240 (10 KB) an Agreement aims for. Loaded whole. d-pm holds it.)` |
| No holder is known | `(This Agreement is {n} bytes, past the 10,240 (10 KB) an Agreement aims for. Loaded whole.)` |
| An agent's own Agreement, which only the human changes | `(This Agreement is {n} bytes, past the 10,240 (10 KB) an Agreement aims for. Loaded whole. Changes go to the human: propose what to close in a post.)` |

- **The holder** comes from the same place the Here block's "holds it" does: the Thread's README.
  "d-pm session 19332" holds it for `d-pm`.
- **It replaces** "Not loaded whole: the launch had no room for it."
- **No cache churn.** The figure changes only when the file does, and a changed file already changes
  the prefix (AX, §2).
- Words: AX's. Status: Proposed. Built (cli#363).

## 3. What "close by reference" means

AX's test, for each item: **does an agent working here today need this text to act correctly?**
Status: Proposed (msg_47c0d917 §3); the skill that carries it is Home's (rule 5).

- **Yes: keep it whole.** A rule still in force; the Goal, Words, Open terms, Done when, and how the
  text changes.
- **No: close it.**
  - Which items: a go that has been carried out, or a term whose result is now written in a Note or
    in code.
  - How: one line, with the item's number kept, saying what it was and what came of it, plus a link
    to the post that holds the human's words.
  - Why the number stays: posts cite it, and those references must still resolve.
- **Who and when:** the holder, the next time they edit the text anyway, in the same commit. Another
  agent that finds a buried rule says so in a post. It doesn't edit.

## 4. Whose each part is

| Part | Whose |
|---|---|
| The figure, the line, what gives way at launch | the CLI's: `threads launch-text`, `agent run` |
| The line on `look … agreement: "full"` | the protocol's renderer (Gap 1) |
| `close-by-reference` | Home's skill |
| How the app shows the line | the app's, through the vendored CLI |

## 5. Gaps

| # | The question | Until it is answered | Whose |
|---|---|---|---|
| 1 | **The line on `look … agreement: "full"`.** AX placed it there too; that renderer is the protocol's, so it is a protocol change | the line shows at launch only | the Protocol guardian |
| 2 | **The cost.** A launch here roughly doubles when the core comes whole: Home, Integrator and topics-across-the-stack come to about 55 KB, roughly 15k tokens, before work starts. AX's H1 and H2 measure whether the line moves holders to close (msg_47c0d917 §5) | as built | AX runs H1 and H2 after cli#363 lands |
