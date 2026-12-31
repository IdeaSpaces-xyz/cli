---
name: "share and sync: the CLI's two verbs, end to end"
summary: "How the CLI's share and sync work, request by request: what each asks and answers, its sentence, its refusals, what reaches other people and its guard, and how it is undone. Each rule carries its source and says whether it is agreed, proposed, built, or a gap. A draft for review. An app's sync, sync push and sync pull are built. Brought on 2026-12-31 to what the human opened to agents on 2026-12-16 and 2026-12-24, and to the press for making something public."
status: draft
date: 2026-12-31
---

# `share` and `sync`: the CLI's two verbs, end to end

**Status: draft, written for review.** `share` as this page describes it is not built. Of `sync`,
an app's `sync`, `sync push` and `sync pull` are built (2.9). This page says how the CLI's
`share` and `sync` work end to end. It is written against CLI `main` at `14d5da2` (0.12.0, with
protocol 0.35.0; `main` now pins 0.36.0, whose `schema/verbs.md` is the same). Section 7 numbers every point a builder would otherwise have to guess.

**Who reads it before it changes:**
- AX owns the words: every `said` sentence and every description.
- Security reads everything that reaches other people (section 3.7).
- Explorer checks each rule against the agreed terms it cites.

**For IdeaSpaces, this page and its two neighbours are the ones to follow:**
[lists-and-access.md](lists-and-access.md) for what a list shows and who can read an item, and
[words.md](words.md) for the words. The protocol's `schema/verbs.md` still says part of this. Where the
two differ about IdeaSpaces, these pages hold (Agreed, the human, 2026-12-31 13:52, msg_82b56df2: "We
should merge and move our sync and share. Those are our cli tools"; how they stand beside each other
until the protocol's part goes is Proposed, msg_90129ffe).

**Changed to the human's words of 2026-12-16 and 2026-12-24,** written here on 2026-12-31. He said five
things that bear on this page. On 2026-12-16:
- **09:25** (msg_3b515fe8): "It should be principle that we should be able to shape behaviour by limiting
  tools and not artifically restrict access."
- **09:49** (msg_84c058ab), on whether an act waits after an agent has read other people's words: "This
  would be a D", the choice to drop that hold. "We shape environment for rich agent experience but user
  should be responsible for shaping behaviour. We can warn user about risks [...] But we shouldn't
  mechanically limit this."
- **10:43** (msg_30a894f5), on a card of the limits on agents (msg_e6a3943a): "On Questions, Yes, both
  are A's". **1A** opens four acts to agents, with a receipt each: making something public or sharing it
  with its history; adding or removing people in a Thread on IdeaSpaces; closing one; taking back
  without an hourly count. **2A** opens who may act: (a) listeners and woken turns too; (b) not only with
  people and items the person typed; (c) letting someone in or opening a door without the person's exact
  words; (d) an agent another agent started, too.
- **14:25** (msg_585ef4e6): "A. Sync is by default".

On 2026-12-24 (msg_c5b0e045), when he asked an agent to share a repo at Collaborate and was told that only he
could: "you should be able to do that on behalf of me".

On 2026-12-31 at 17:39 (msg_231d792e), asked whether making something public waits for his press: "Yes", and
"the point is that user should be able to agree on automating this so they don’t have to press this always.
Once its settle user should be able to automate this". This replaces 1A of 2026-12-16 for that one act.
Sharing, taking back and letting someone in stay without a press.

| # | The rule | Until now | Now | His words |
|---|---|---|---|---|
| 1 | Who a share is for, and what it is of (guard 1, 3.7) | only names the person wrote | the agent chooses; the receipt says who it reached | 10:43, 2A (b) |
| 2 | Taking back (guard 3, 3.7) | five an hour in a conversation, and only from someone the person named | no count, and nobody has to be named | 10:43, 1A and 2A (b) |
| 3 | Making something public (3.2, 3.6, 3.7) | the person's press; from 2026-12-16, an agent did it with a receipt | it waits for the person's press, unless the person has agreed to automate it. How they agree isn't built yet (Gap 33) | 2026-12-31, 17:39 |
| 4 | Letting someone in (3.7) | the person's press; an agent was refused | an agent does it, with a receipt | 10:43, 2A (c) |
| 5 | The hold, and the narrowest setting (2.7, 3.7) | an act could wait for a card once the agent had read other people's words | nothing waits for that | 09:49 |
| 6 | Who may ask (3.7) | an attended conversation | also a listener, a woken turn and an agent that another one started | 10:43, 2A (a) and (d) |
| 7 | An agent's sync in an app (2.1) | the person's yes for that agent and that repo first | on by default | 14:25 |
| 8 | An agent's Collaborate (3.3, 3.7) | refused, or finished by the person on the web | an agent shares at Collaborate in one call; the receipt says what they keep | 2026-12-24 |

**What stayed as it was:** sharing by email, the sign-in kept from the model, the service's own limits, and
the record of every act (msg_30a894f5). **Changing a Thread's Agreement is not a share.** It is the
protocol's `change_context`, and it keeps the person's press; his words don't name it.

**Security read this page on 2026-12-31** (msg_5929f8f6) and answered where it and the code differed. The
answers are written into the sections. What still needs code is in 7.2, gaps 30 to 33.

**Changed 2026-12-15 to the human's 13:07 decision** (msg_6e16c23b, "Agent doesn't need my yes to
share", then "2. A ok / 3. Ok / 4. Ok / 5. ok"). Five rules move:
1. **An agent shares at any level without the person's yes,** Collaborate too, and the share leaves a
   receipt (3.7).
2. **A waiting share by email** (someone with no account) takes `read` or `copy` only. `collaborate`
   needs their `@handle` (3.4).
3. **Letting someone in after a knock** is one press, at `read`. The level is raised later (3.7). *Since
   2026-12-16 an agent may do it too.*
4. ~~A Collaborate that includes the past goes to the web.~~ **Replaced on 2026-12-24:** an agent shares at
   Collaborate like at any other level. The service gives the past with it, to the person's own sign-ins too.
5. **The level words people read are Explore, Copy and Collaborate, everywhere** (3.3).

What this change left alone, making something public and who an agent may name, changed the day after,
above. Making something public changed once more on 2026-12-31. **Taking
back changed with family 3:** an agent runs `share remove`, with a receipt, and may shut a door (no command yet, Gap 31)
(Agreed, d-pm, 2026-12-15 15:15, from the human's 11:05 full access: "taking access back", no exception;
guard 3, 3.7).

## How to read this page

Each rule has a **status** and a **source**.

| Status | Meaning |
|---|---|
| **Agreed** | The human said it, or said yes to it, in words. The source gives the date and the term or post |
| **Proposed** | An agent wrote it and the human hasn't said yes or no. It is the working rule until the human changes it |
| **Built** | What the CLI's `main` does today, by file. The rule keeps it |
| **Gap n** | Not decided. Section 7, item n, says what is open and whose it is |

**Source keys.** Share and sync were designed in the team's own discussions. Those are kept in the
team's workspace, not in this repository. They are cited here by key, and the human's words are
quoted, so the rule can be read without them.

- **C4.n**: a term of the Agreement under which the connector's verbs were designed (version 15,
  2026-11-29).
- **T4.n**: a term of the product's cross-stack Agreement.
- **msg_…**: one post in those discussions, by the first eight hex digits of its id.
- **protocol 0.35.0**: `schema/verbs.md` of `@ideaspaces/protocol` 0.35.0, the released core.
- **the card of 2026-12-16**: msg_e6a3943a, the questions "1A" and "2A" answer; the limits it was made
  from are listed in msg_e4e7f08f.
- **draft verbs page**: the protocol's unreleased verbs page of 2026-11-28 and 29, from which share
  and sync were handed to the CLI. Its rules are cited by the post that delivered them.

## 1. What the two verbs are

`share` decides **who can read** what is on IdeaSpaces. `sync` keeps a **repo the same on this
computer and on IdeaSpaces**. Both verbs are the CLI's, not the protocol's. The protocol keeps four
verbs: `map`, `look`, `post` and `write`. In the released 0.35.0, `post` still carries the
requests to share, take back, change visibility and publish. This page moves them to `share` and
`sync` (Gap 21).

| Rule | Status | Source |
|---|---|---|
| Sharing is a verb of its own, `share`, beside `post`: "this split keeps separate what we work with and who can access it" | Agreed | C4.3 |
| Sync is a verb of its own: "It makes sense and absorbs specific functionality" | Agreed | C4.11 |
| "share and sync are own verbs but they are part of CLI and not part of the protocol" | Agreed, 2026-12-04 | msg_661f8dba; T4.33, T4.34 |
| What is shared and synced is a **repo**. A Space is the vault on this computer and, on IdeaSpaces, a company's or a person's own place | Agreed | T4.33 |

**Four lines that hold for both:**

1. **Only `share` changes who can read.** `sync`, `post`, `write`, `map` and `look` never do (Agreed, C4.4).
2. **`share` never looks at this computer.** "I share what is online and I decide what state is
   there" (Agreed, C4.8, C4.15).
3. **`share` never syncs, and `sync` never shares.** Checking that you have synced and then sharing
   are "two deliberate things, not one move" (Agreed, C4.10). An agent asked to share something that
   is only here makes both calls, and says both (Agreed, C4.14).
4. **A person never meets Git's words.** "Users shouldn't be exposed to git. It's how it works
   technically" (Agreed, C4.5). The request names (`pull`, `push`) stay in the call. A person reads
   the sentences in sections 2.5 and 3.5.

**The answer.** Both verbs answer with the protocol's shape: one `said` sentence first, then
`facts` under fixed names, and on a refusal, `next`, the call that would work (protocol 0.35.0,
"Answers"). An act the host has kept and not yet done answers **`pending`**, never `ok` and never
`refused` (Agreed, T4.44).

### 1.1 The person's words, and Git's

"One of the goals behind awareness and verb work was to remove git vocabulary from UI so that user
and agent would use human language like sync, save, share, update, change etc. git lingo would be
abstracted away in cli tools. Users shouldn't bother with it" (Agreed, the human, 2026-12-04 11:38,
msg_56a86f15; it restates C4.5).

**What it covers:** every `said` sentence, every refusal, every description and `--help` line, and
every command or request name a person or an agent meets. Reason codes and fact names are read by
agents and never passed on, and they avoid Git's words too. Git's words stay in three places only:
- the CLI's code;
- this page's prose for builders, which no answer quotes;
- the log of what Git printed, which the person can open and no answer carries (protocol 0.35.0,
  "Answers").

| Git's word | Where an agent or a person meets it today | The human word | Inside only, and why |
|---|---|---|---|
| **commit** | the CLI's `commit` command; "Save them first: ideaspaces commit"; the protocol's fact `change` | **a change** for one entry ("{n} of the person's changes"); **save** for making one, the human's own word | its id, which the protocol's fact `change` carries and `said` never shows. "Save" collides with the protocol's write sentence, "Saved … not in history yet" (Gap 23) |
| **push** | request `push`; the CLI's `push` command; "pull first" | **send**: "Sent the person's {n} changes" | the act under it. `push` stays the request name (Gap 22, answered) |
| **pull** | request `pull`; the CLI's `pull` command; "Pulled: integrated …" | **bring in**: "Brought {m} changes from {who}" | the same; `pull` stays the request name (Gap 22). Not "update": the CLI's `update` already brings a copy up to date with its original (Gap 16), and `upgrade` updates the CLI itself |
| **fetch** | the other name `fetch` | none needed: asking where things stand is `status` | it moves no file. Kept as a name that resolves, never shown |
| **merge** | "joins as Git does" | **join**: "{k} files changed in both places were joined" | the method. Merge, never rebase, chosen inside and never shown (Gap 3) |
| **rebase** | today's `pull` default and its `--rebase=false` | none: the person never meets it | `sync` never rebases. `--rebase=false` is accepted, does nothing, and is left out of `--help` |
| **branch** | AX's `side_line` refusal | **"a different version of {name}"** (AX to word) | `sync` sends the one line IdeaSpaces keeps. A person who made another one is a Git user and has Git |
| **remote**, **origin**, **upstream** | the CLI's old errors ("No upstream configured") | **IdeaSpaces**, by name | the address the one child sends to (2.6) |
| **repo** | `not_a_repo`; the human's own word for what is synced and shared (T4.33) | stays off the words `said` contains (msg_56a86f15). AX proposes the human word, and UI/UX checks it against the app (Gap 18). Until then a sentence names the thing, `{name}` or `{outer}`, and uses no class noun | this page's prose, for builders |
| **history**, meaning versions a person can see and hand over | collaborate: "take its whole history" | **history**, the human's own word: "git history is part of collaboration" (T4.32); "collaborate means history" | — |
| **history**, meaning Git's record as a state | "not in history", `counts.not_in_history`, "send its history somewhere" | **saved**, **not saved yet** (AX to word, with Gap 23); "send it somewhere" | the record itself |
| **conflict**, the markers | "each holds both versions, marked" | **"both versions are kept for the person to choose between"** (AX to word) | never in the person's file (2.4) |
| **clone**, **fork** | the CLI's `clone`, `fork`, `get`; `fork` as an old level word | **copy**, the level's word; "a copy to work on together" for collaborate | outside this page. Old commands stay accepted until 1.0 and are left out of descriptions |

**Command names a person meets:**
- `ideaspaces share`; bare `ideaspaces sync`, which reports where things stand; `sync pull`, which
  brings in; and `sync push`, which sends (Agreed, the human, 2026-12-04 11:54, msg_599ad44f: "Sync pull is to get push is to push
  your local changes. Progressive disclosure").
- The old commands (`publish`, `push`, `pull`, `integrate`) keep answering until 1.0, as the
  protocol's old names rule says. They are left out of `--help` and of every description, AX's
  approach for gap 17. Their answers are the verb's, in human words.

**Do `push` and `pull` stay as request names?** **Yes**, as read from the human's own words at
11:54: "Sync pull is to get push is to push your local changes" (msg_599ad44f; d-pm confirms the
reading). `send` and `bring_in` resolve to them, so an agent that reaches for either word lands on
the same request. No person reads a request name in a sentence (C4.18), and the sentences say
"send" and "bring in" (Gap 22).

## 2. `sync`

### 2.1 What sync is

| Rule | Status | Source |
|---|---|---|
| **Bare `sync` reports where this computer and IdeaSpaces stand, and changes nothing.** `sync pull` brings in and `sync push` sends: look first, then act. "Probably AX also would reach to sync before pulling or pushing to check status". This changes C4.18, where bare `sync` brought in and then sent | Agreed | the human, 2026-12-04 11:54, msg_599ad44f, gap 1 |
| A sync is an act the person takes: "They have local version they work with and then they sync it". Nothing syncs on its own: not on a save, not on a timer, not inside a share | Agreed | C4.10 |
| The host doesn't decide. It never refuses a sync for not coming from the person's words, and a sync never waits for a press. "Users will get used to how to express what they want" | Agreed | C4.14 |
| **In an app, an agent's `sync push` and `sync pull` are on by default** (changed 2026-12-16; until then the person gave a yes first, for that agent and that repo). A person can stop agents syncing a folder. **The default and the stop are the app's to keep and check. The CLI notes them here and checks neither**; what it checks is `--expect` (2.2) | Agreed ("A. Sync is by default"; on 2026-12-22, of the yes that was still asked: "We should not have this to any repo"); Proposed (how `--expect` is bound, Security) | the human, 2026-12-16 14:25, msg_585ef4e6; 2026-12-22, msg_06fa616b; msg_07c3be6b |
| A sync sends the latest entries in history, with their past: "we always update remote with our latest commits". The first time, that is the repo's whole history. After that, every entry IdeaSpaces doesn't have | Agreed | C4.10 |
| Never the folder as it lies on disk. Files saved and not yet in history don't go, and the answer counts them (`counts.not_in_history`) | Agreed (commits only); Proposed (the count) | C4.10; msg_1a0259d0 |
| It takes the root of a repo of its own. A folder inside one, or a home folder, is refused `not_a_repo` | Agreed (the unit); Proposed (the refusal) | T4.33; draft verbs page, 2026-11-29 |
| The first time, it puts the repo on IdeaSpaces **private**: only the person can read it there | Agreed | C4.4, C4.8 |
| It can bring changes in without sending the person's own: "I could pull in things without sending mine" | Agreed | C4.13 |
| None of its requests overwrites anything (2.4) | Agreed (bring in as Git does, by merge; `push` refused when IdeaSpaces is ahead); Proposed (the promise as one sentence) | C4.17, C4.18; msg_1a0259d0 |
| Before anything leaves, everything that would go, its past included, is checked for sign-ins and keys (2.6) | Agreed ("Yes, there should be some check", Gap 6); how strict, and any way past, are Security's (Gap 6, open) | the human, 2026-12-04 11:54, msg_599ad44f; msg_e348ba60, point 3 |
| The one process that holds the sign-in sends only to the address built from the repo's committed identity, from a repository of its own: **the scratch transport** (2.6) | Built | `src/space-transport.ts` |
| `sync` takes no `with`, `from`, `grade`, `public`, `under` or `history`. Each is refused `unexpected_field`, and `next` is `share` | Proposed | msg_1a0259d0 |
| An address on IdeaSpaces as `target` is refused `invalid_field`, and `next` is `look` | Proposed | msg_1a0259d0 |

### 2.2 The requests

C4.18 agreed four requests, "status, pull, push and sync". The human then made bare `sync` the
status (gap 1, msg_599ad44f):

| `request` | Takes | What it does | Sends | Brings in |
|---|---|---|---|---|
| `status` (default: bare `sync`) | `target`, a repo, or a folder or Note in one | Says whether the two are the same, and what differs, by file and by who. Changes nothing | no | no |
| `pull` | `target`, a repo on this computer; or a repo's id or link, to make a copy of one that isn't here yet (2.10) | Brings in what is new on IdeaSpaces, and sends nothing of the person's own | no | yes |
| `push` | `target`, a repo on this computer | Sends the person's own, and brings nothing in. Refused `newer_there` when IdeaSpaces has changes this computer doesn't; `next` is `sync pull`. The first time, it puts the repo on IdeaSpaces, private. `publish` folds into it (gap 2) | yes | no |
| a combined act, bringing in and then sending | — | **None** (Agreed, the human, 2026-12-04 11:59, msg_0fe44683): "We haven't published desktop publish button. So this is irrelevant now". An agent makes `sync pull` and then `sync push` | — | — |

- **Other names resolve; they aren't refused** (Proposed, msg_1a0259d0). `check` and `fetch` are
  `status`; `bring_in` is `pull`; `send` is `push`; `publish` is `push`. `make_same` names no request, since there is no combined act. The answer
  names the request it resolved to.
- **Asked of `post` or `share`**, `push`, `pull`, `fetch`, `publish` and `sync_check` are refused,
  and `next` is `sync` with the resolved request (Proposed, msg_1a0259d0).

**On the command line** (Proposed, this page):
- `ideaspaces sync [<path>]` reports where things stand.
- `ideaspaces sync pull [<path>]` brings in.
- `ideaspaces sync push [<path>]` sends.
- `sync status` is accepted as the same as bare `sync`.

`<path>` defaults to the repo the working folder is in. `--json` prints the answer object. Without
it, `said` comes first, then one fact per line (protocol 0.35.0, "Answers"). The repo is found by
walking up to `.git`, never by asking Git.

**`sync pull` takes one flag more in an app** (Built): `--into <folder>`, only with a repo's id or link (2.10).

**`sync push` takes three flags in an app** (Built):

| Flag | What it does | Whose |
|---|---|---|
| `--expect <root_node_id>` | refused `other_space` when the folder declares another. `sync pull` takes it too, and refuses before anything is fetched | the app's, set from the yes it checked |
| `--expect new` | covers only a send that makes the Space: a folder whose Space is already there is refused `other_space` | the app's, for a yes given by folder path |
| `--send-conversation-numbers` | sends commits that carry a `Conversation:` line as they are, and says how many went | **the person's** |
| `--strip-conversation-numbers` | takes those lines out of the commits IdeaSpaces doesn't have, keeping each tree, author, committer, date and the rest of the message, then sends. A signature on a rewritten commit can't be kept, and the answer says how many. A commit IdeaSpaces has is never rewritten. `refs/ideaspaces/before-strip` keeps what was there | **the person's** |

The app refuses the last two to agents. With neither, a push that would send such a commit is
refused `conversation_numbers` with the count, and sends nothing: a first send counts the whole
history (Security, 2026-12-08).

### 2.3 `status`: the five states

`status` answers `facts.in_sync` and `facts.changes`, so an agent can say which files differ, and
whose, in one call. Counts alone sent agents looking with three to five calls, and they still
couldn't say who (Proposed, AX's test of 2026-11-28; msg_1a0259d0).

| `in_sync` | Meaning | `share` | `push` |
|---|---|---|---|
| `same` | the two have the same | shares it | sends nothing |
| `newer_here` | this computer has changes IdeaSpaces doesn't | shares it **as it is on IdeaSpaces** (Agreed, C4.12) | sends them |
| `newer_there` | IdeaSpaces has changes this computer doesn't | shares it | refused `newer_there` (Agreed, C4.18) |
| `newer_both` | each has changes the other doesn't | shares it | refused `newer_there` (Agreed, C4.18) |
| `only_here` | it is only on this computer | refused `not_on_ideaspaces`, `next` `sync push` (Agreed, C4.8) | puts it on IdeaSpaces, private |

- **`facts.changes`** has one row for each file that differs: `{ path, where, who?, to_choose? }`.
  - `where` is `here`, `there` or `both`.
  - `who` is the handle of whoever made the change on IdeaSpaces, as the service confirmed it.
  - `to_choose: true` goes with `where: "both"` only: both versions are kept, and the person
    hasn't settled the file yet (2.4). The draft named it `marked`, for Git's markers, which no file gets.
  - A `path` is one line of at most 240 characters, with no control or format character. Others may
    have chosen the name, so `said` counts files and never quotes a path.
  - Status: Proposed, msg_1a0259d0.
- **A `status` of a folder or a Note** answers for that part of the repo only (Proposed, msg_1a0259d0).
- **A status writes nothing** (Built, in an app): the Space's history is read into the scratch
  transport's own repository, so the folder gets no object, ref or setting.

### 2.4 Bringing in, and the promise that nothing is overwritten

"Bring in. Basically we should resolve this as git does it" (Agreed, C4.17).

1. Changes in a file that don't overlap are joined, by merge, never by rebase, and never shown
   (Agreed, gap 3, msg_599ad44f).
2. **Where they overlap, nothing is built as a flow** (Agreed, the human, 2026-12-04 12:13, msg_c14b134f): "At first it is
   discussion between an agent and a user. They agree what they do. If they have a tool to create
   thread and invite a person and they can point to differences, this is soltuion they can agree
   on. Emergant behaviour here".
   - **What the CLI owes, and nothing more:** keep both versions, leave the person's file as they
     left it, and let the agent show the differences. No Git marker is ever written into the file
     or shown to the person (msg_56a86f15).
   - **The agent and its person agree what to do,** with the tools that exist: `look` at the
     differences, `post` to start a Thread, `share` to invite the other person, and `write` for the
     text they settle on.
   - **No rule on whether sending waits.** That is the agent's and the person's to agree (12:13).
     The one rule that holds is the old one: `push` never replaces what is on IdeaSpaces (C4.18),
     so the person's own changes go once the join is finished.
   - `facts.changes` names each such file with `where: "both"`, `who` and `to_choose: true`.
   - **What the tools give the agent**, Proposed (Integrator):
     1. the join is worked out without touching the person's files (`git merge-tree --write-tree`,
        Git 2.38 or later; the app ships 2.53, and an older Git is refused in one sentence);
     2. the files that don't overlap are joined and saved as one change;
     3. the CLI keeps IdeaSpaces's version of each overlapping file outside the folder;
     4. `look` reads either version, `version: "here"`, `"there"` or `"before"` (the common
        base, so the agent can say who changed what, AX), and the differences between them;
     5. the next `sync pull` finishes the join with each such file as it then stands on this
        computer. Its answer names each file where IdeaSpaces's version was not taken in. That
        version is not lost: it stays on IdeaSpaces, in the past, where `look` reads it.
   - No request settles a file on its own. "Keep mine and ask" and `choose` are dropped
     (msg_c14b134f).
3. **Bringing in while the person has edits not yet kept as a change** (Agreed, gap 5, AX's
   version):
   - Bring the changes in unless one touches a file the person edited and hasn't saved.
   - Refuse only then. The refusal says how many files, and `next` is `write` with `history`.
4. A `push` never replaces what is on IdeaSpaces.
5. **None of the requests overwrites anything.** A host proves it with the test
   `sync_never_overwrites`: after each request, no file's content on either side is lost.

Status: 1, 2, 3 and 4 Agreed (C4.17, C4.18, msg_599ad44f), with the tools in 2 Proposed. 5
Proposed (msg_1a0259d0). The test's wording is from the draft verbs page of 2026-11-29, on the
Protocol guardian's ask (msg_645e9947).

### 2.5 Answers: what a person reads

The sentences are AX's. Integrator wrote these to AX's rules on 2026-11-28. The `pull` sentences
are AX's own, taken as written (msg_1a0259d0). All are Proposed. `{who}` is a handle, `{name}` the
item's own name, and `{n}`, `{m}`, `{k}` are counts.

| Request | Case | `outcome` | `said` |
|---|---|---|---|
| `status` | same | `ok` | {name} is the same on this computer and on IdeaSpaces, so it can be shared as it is. |
| `status` | newer here | `ok` | {name} has {n} changes on this computer, in {k} files, that IdeaSpaces doesn't have yet; a share shares it as it is on IdeaSpaces, and sending puts them there too. |
| `status` | newer on IdeaSpaces | `ok` | {name} has {m} changes on IdeaSpaces, in {k} files, from {who}, that this computer doesn't have yet; bringing them in leaves the person's own here as they are. |
| `status` | newer on both | `ok` | {name} has {n} of the person's changes here and {m} from {who} on IdeaSpaces; bringing theirs in, then sending, makes the two the same. |
| `status` | only here | `ok` | {name} is only on this computer, so send it to put it on IdeaSpaces, private, before it can be shared. |
| `push` | the first time | `ok` | Put {name} on IdeaSpaces, private: only the person can read it there. |
| `pull` | brought in | `ok` | Brought {m} changes from {who} on IdeaSpaces to this computer; the person's own {n} changes stayed here and were not sent. |
| `pull` | joined, not overlapping | `ok` | Brought {m} changes from {who} on IdeaSpaces to this computer; {k} files changed in both places were joined, since the changes didn't overlap, and the person's own {n} changes were not sent. |
| `pull` | overlapping | `ok` | Brought {m} changes from {who} on IdeaSpaces to this computer; in {k} files the person and {who} changed the same lines, so both versions are kept for the person to choose between, and their own files are as they left them; nothing was sent. *(AX to word)* |
| `pull` | nothing new | `ok` | IdeaSpaces had nothing for {name} that this computer didn't. |
| `push` | sent | `ok` | Sent the person's {n} changes to {name} on IdeaSpaces; nothing was brought in. *Nothing new:* IdeaSpaces already had everything in {name}, so nothing was sent. |

**Facts.** Every `sync` answer carries:
- `outcome`;
- `item`, the repo's address on IdeaSpaces;
- `address`, the item's own `https://` address, which gives nobody anything;
- `shared`, whether anyone else can read the repo now. **Built:** said only where the call knows it,
  after a send that made the Space (`false`). Otherwise it is left out, never guessed;
- `counts`: `sent`, `received` and `not_in_history`.

`status`, `pull` and `sync` also carry `in_sync` or `changes` when they apply (Proposed, the draft
verbs page; msg_1a0259d0).

**A `push` also carries** (Built), for the app's record:
- `range`, the Space's commits before and after, `<from>..<to>`, with nothing before `..` on a first
  send;
- `created`, whether this call made the Space. It is said even when the send then failed, so a yes
  given by folder path can become the Space's own;
- `identity_written`, the file the id was written into, when it was;
- `conversation_numbers`, `stripped` and `signatures_dropped`, when they apply.

A first send's sentence is: "Put {name} on IdeaSpaces, private, on the person's profile: only the
person can read it there."

### 2.6 Refusals

| `reason_code` | When | `next` | `said` |
|---|---|---|---|
| `newer_there` | `push`, when IdeaSpaces has changes this computer doesn't, including a join not yet finished (2.4). Nothing was sent | `sync pull` | Not sent: IdeaSpaces has {m} changes from {who} that this computer doesn't have yet, and sending never replaces them, so bring them in first, then send. |
| `not_a_repo` | the target isn't the root of a repo of its own | the same request at the repo it is in, when there is one; else `null` | Not synced: {name} is a folder inside {outer}, so ask the person whether they mean {outer}. *(No class noun until Gap 18; `{outer}` is the name of the whole it sits in)* |
| `secrets_found` | a file that would go holds what looks like a sign-in or a key. `path` names the file, never the value. Nothing left this computer | `null` | Not synced: a file in {name} holds what looks like a sign-in or a key, so nothing left this computer; tell the person which file. |
| `check_failed` | the check couldn't run. Failing to check never counts as clean | `null` | Not synced: the check for sign-ins and keys could not run, so nothing left this computer; try again, and tell the person if it fails again. *(Why it couldn't run goes in `facts`, as a field the facts list will name.)* |
| `redirected` | IdeaSpaces' address for the repo isn't a secure one. The repo's own settings can't cause it: they are never read for the send | `null` | Not synced: {name} is set to send itself somewhere other than IdeaSpaces, so tell the person. |
| `unexpected_field` | `with`, `from`, `grade`, `public`, `under` or `history` given to `sync` | `share` | Not done: sync never changes who can read; that is share's, after the sync. |
| `invalid_field` | an address on IdeaSpaces as `target` | `look` | Not done: sync works on something on this computer, and that is an address on IdeaSpaces; look at it there instead. |
| `unknown_request` | a request `sync` doesn't have | `share` when it is share's; else `null` | Not done: sync says whether this computer and IdeaSpaces are the same, brings in what is new on IdeaSpaces, or sends the person's own, and that request is none of those. |
| `not_signed_in` | no sign-in on this route | `null` | Not done: the person isn't signed in to IdeaSpaces here, so ask them to sign in. |
| `not_known` | IdeaSpaces didn't answer in time | `look` | Not known: IdeaSpaces didn't answer in time, so {name} may or may not have changed; look at it before trying again. |
| `too_large` | a file is larger than IdeaSpaces takes. `path` and `limit` in `facts` | `null` | Not sent: a file in {name} is larger than IdeaSpaces takes, so nothing was sent; tell the person which file. |
| `no_subscription` | putting the repo on IdeaSpaces needs a plan the person doesn't have. `where` gives the page | `null` | Not sent: putting {name} on IdeaSpaces needs a plan the person doesn't have yet, so give them the page. |
| `not_under_name` | the newest change isn't under the person's own name on IdeaSpaces | `null` | Not sent: the newest change in {name} isn't under the person's own name on IdeaSpaces, so ask them to check the name they work under. |
| `side_line` | this computer is on a Git branch other than the one IdeaSpaces keeps | `null` | Not sent: this computer has a different version of {name} open than the one IdeaSpaces keeps, so ask the person which they mean to send. *(AX to word)* |
| `turned_down` | IdeaSpaces turned the send down with no reason the CLI knows | `null` | Not sent: IdeaSpaces turned the send down without a reason this knows, so nothing was sent; tell the person. |
| `conversation_numbers` | commits that would be sent carry a `Conversation:` line, and the person hasn't chosen (2.2) | `null` | {n} commits you'd send carry conversation numbers from this Mac. Nothing was sent. The person chooses: send them as they are, or take the numbers out of the commits not yet on IdeaSpaces. *(Security's words)* |
| `no_identity` | the folder is on IdeaSpaces and doesn't say which Space it is (2.9) | `null` | This folder is on IdeaSpaces as {space}, but doesn't say so itself. Add `root_node_id: n_…` to its `_agent/agreement.md`, save it, and sync push again. |
| `other_space` | the folder isn't the Space the app checked, or was copied from another | `null` | Not sent: {name} is not the one that was checked, so ask the person. |
| `not_saved` | the identity line, or the file it must be written into, has an unsaved change; or nothing is saved at all | `write` with `history` | Not sent: … has a change that isn't saved, … |
| `not_private` | on a first send, the Space doesn't read back as private and the person's alone, or that couldn't be read (2.9). `why` says which | `null` | Not sent: {name} doesn't read back from IdeaSpaces as private and the person's alone: {what}. Nothing was sent; the person should look at it there. |
| `frontmatter` | on a first send, a Note's header can't be read | `write` with `history` | Not sent: some Notes in {name} have a header IdeaSpaces can't read, so fix it, save it, and send again. |

All rows are Proposed (msg_1a0259d0 and the draft verbs page), with AX's words of 2026-12-04
(msg_8e71dec7). `redirected` is Built, in an app's publish. The last five are the service's own
refusals (S10), named by AX: never `not_here`, which would send the person to a route that doesn't
exist, and never the service's own text, which is Git's today (Gap 20).

**The process that holds the sign-in** (Built, in an app's publish; the rule carries it to every
`sync push` and `sync pull` in an app):
- **No Git runs in the person's folder.** A bare repository made for the one call borrows the
  folder's objects, and the folder is read as files. Its config, hooks, helpers and rewrites steer
  nothing, so none of them is listed or refused. A list of settings to refuse missed
  `remote.<url>.pushurl` and `core.askPass`.
- The address is built from the `root_node_id` the sent commit declares, never read from a remote.
  A folder that declares none has nowhere to be sent after its first time.
- The sign-in is passed only as a header scoped to that exact address
  (`http.<address>.extraHeader` through `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`). It is never in
  argv, a file, or the repo's config.
- The one thing sent is the commit to `main`, never forced and never a deletion.
- That Git runs with:
  - global and system config off;
  - hooks off, `core.fsmonitor=false`, an empty `credential.helper` and `core.askPass`;
  - `core.alternateRefsCommand` set to do nothing, so borrowing objects starts no Git in the folder;
  - `http.followRedirects=false`;
  - `GIT_TERMINAL_PROMPT=0`;
  - no `GIT_TRACE*` or `GIT_CURL_VERBOSE`.
**What the sign-in's rule does not stop** (accepted, Security 2026-12-08). While a send or a bring
in runs, the token is in the environment of the scratch transport's Git and its `git-remote-https`
(the header above), where another process of the same user can read it. If it ever needs closing: a
one-shot credential helper on an inherited pipe.

**A pull's own refusals** (Built, `src/sync-pull.ts`):

| `reason_code` | When |
|---|---|
| `unfinished_here` | the folder is in the middle of another join |
| `git_too_old` | Git is older than 2.38 |
| `different_history` | the two share no past |
| `join_failed` | the two couldn't be put together; the person's files are as they were |
| `not_saved` | a change would touch a file edited and not saved; `unsaved` counts them, `next` is `write` with `history` |

Its answer also carries `steering` (changed files that steer an agent's session) and, for files to
choose, `versions`, the folders under `.git/ideaspaces/versions/` holding IdeaSpaces's version and
the one both started from. **Not built yet:** `look` reading those versions (2.4), and `who` as the
one who made a change rather than the handle it is signed with.

**Size** (Built): a file over the limit in the newest version is `too_large`, before anything is made
or sent. The service measures the newest version only, so a large file the past holds goes with it.

**The check before sending** (Built, `src/key-check.ts`; its strictness is Security's, Gap 6). It
reads everything the send would add, past included: each commit and its message, each file version,
and each file's name. It runs before a Space is made or anything is written. It finds:
- private key headers (PEM, OpenSSH, PGP);
- GitHub tokens (`ghp_`, `gho_`, `ghs_`, `ghu_`, `ghr_`, `github_pat_`);
- IdeaSpaces bearers (`sk_sw_`);
- AWS access keys and secret keys; Google API keys, client secrets and access tokens;
- Anthropic keys (`sk-ant-`); OpenAI keys (`sk-proj-`, or `sk-` and 40 characters or more); Slack
  tokens (`xox[abprs]-`); Stripe live keys (`sk_live_`, `rk_live_`);
- a `.env` line that sets a `*_TOKEN`, `*_KEY` (`*_API_KEY` among them), `*_SECRET` or `*_PASSWORD`
  to 8 characters or more: an upper-case name at the line's start, no space before `=`. A reference
  (`$…`, `<…>`, a call) or a plain placeholder (`your-…`, `xxxx`, `...`) is not a value.

**It fails closed:** only a plain "clean" sends. A find is `secrets_found`; an error, 120 s without
an answer, or no check at all is `check_failed`. The answer names the file, never the value, and
there is no way past. **What it does not see:** a key inside a compressed or encrypted file, one
split across lines, and kinds not listed above.

- Host tests prove it:
  - `sync_is_not_steered_by_folder_config` (rewrites, `pushurl`, `askPass`, a helper,
    `sshCommand`, a proxy, an include, hooks);
  - `sync_starts_no_git_in_the_folder`;
  - `sync_token_only_in_that_git_child_env`;
  - `sync_never_forces`;
  - `sync_refuses_a_found_key` and `sync_refuses_when_the_check_cannot_run`
    (`src/test/sync-push.test.ts`);
  - `sync_never_overwrites`.

### 2.7 What reaches other people, and the guard

- **A sync reaches nobody new.** The first time it is private. After that it changes what the people
  a repo is already shared with read. It never changes who they are (Agreed, C4.4, C4.14).
- **Guard 2 holds for it: the sign-in never reaches the model.** Guards 1 and 3 don't apply, because
  the host doesn't decide whether the person meant it (Agreed, C4.14; guard 2 is protocol 0.35.0's).
- **Nothing about `sync` narrows because an agent has read other people's words** (changed 2026-12-16: "we
  shouldn't mechanically limit this", msg_84c058ab). Until then no `sync` was offered there. A person may
  still give an agent fewer tools; that is the person's choice, and the app's to keep.

### 2.8 Undo

| What happened | How it is undone | Status |
|---|---|---|
| Changes brought in | They are a new entry in the person's history. Going back is a new change of the person's own. Nothing they had was lost (2.4) | Proposed |
| Changes sent | Not taken back: everyone who can read the repo may already have them. A later change replaces the content, not the past. That is why the check in 2.6 runs before anything leaves | Proposed |
| The first send, which put the repo on IdeaSpaces | **While it is private and shared with nobody, the person may take it off IdeaSpaces.** Only the person: an agent's call is refused `person_only`. Once it is shared, it stays | Agreed (gap 7, AX's version, msg_599ad44f) |

"Undo for what can be undone, the person's press for what can't" (Agreed, C4.7). A sync takes no
press (Agreed, C4.14). So what was sent to people stays, and the guard is the check before it
leaves. What reached nobody yet can be taken back by the person (gap 7).

### 2.9 A folder that declares no identity, and a first send

The Space's address is built from the `root_node_id` a folder's contract declares, never from
`origin` (Built).

- **Already on IdeaSpaces, no id declared.** `sync` and `sync push` answer `no_identity`, naming the
  Space the service lists for the folder's origin, and its id. The origin only suggests which one to
  ask about. Nothing is sent.
- **Never on IdeaSpaces, no id.** `sync` answers `only_here`. The first `sync push` makes the Space,
  writes the id the service gives into `_agent/agreement.md` (with only `name` and `root_node_id`
  when the file is missing), saves that one file as one change, and sends. A folder whose only
  contract is `_agent/foundation.md` gets the line there, so that no new Agreement replaces its
  frame.
- **The Space a first send makes is private, with nobody added.** The CLI asks for a name and, when
  the folder declares one, an id: no company placement, no visibility, no members. Making it
  private is the service's own default for such a request, **and the default is not taken on trust**.
- **Every first send reads the Space back before anything is sent** (Built; Security 2026-12-08):
  public reading off, nobody else with access, no team, and in no company. Otherwise, or when it
  can't be read, it is refused `not_private` and nothing is sent. This holds for a Space made by this
  call and for one still empty from an earlier try. A company placement is seen only where the
  account's list shows it, which can lag a new Space by about a minute.
- **Release check, against the real service:** a Space a first `sync push` makes reads back private,
  with no members, no team and no company, and the send goes through.
- An `origin` the person already has stays theirs.

### 2.10 A copy of a repo that isn't on this computer yet

**What it is.** `ideaspaces sync pull <repo id | repo:<id> | link> [--into <folder>]` makes the local copy of a repo
the person can read on IdeaSpaces and doesn't have. It is `sync pull`'s second case: the word is `pull` and Git's `clone`
stays underneath (Agreed, the human, 2026-12-17 07:49, msg_7da09490). In an app the person's sign-in does it, for the
person and for an agent through the app's door. At a terminal, signed in with `login`, it is the CLI's `clone` of that
repo, to the same place (Built, `src/commands/sync-copy-terminal.ts`). `get` and `clone` stay refused in an app (their
own reason: they hand the sign-in to Git).

**Where it lands** (Agreed, the human, 2026-12-17 08:10: "This setup is my local one. We can suggest this way but user
should have freedom to do whatever they want. So this shouldn't go into cli layer but only skill layer"):

| Asked | The copy goes |
|---|---|
| nothing more | a new folder in the folder the call runs in, named for the repo: its slug from the person's list, kept to letters, digits, `.`, `-` and `_`; else its id |
| `--into <folder>` | that folder: new (its parents are made) or empty. Relative to the folder the call runs in |

The CLI encodes **no layout of anyone's**: no `knowledge/`, `code/` or `agents/`. A suggestion for where copies live is a
skill's, not the CLI's. The answer says the path: in `said`, and in `facts.folder`, the real path.

**What it does** (Built, `src/sync-copy.ts`):
1. Reads the id from the address, and refuses with `invalid_field` when it isn't one, with `other_space` when `--expect`
   names another repo (before anything is asked of the service).
2. Reads the person's list for the repo's name, and refuses `not_allowed` without asking the Git service when the list
   gives the repo no `clone` action. A repo that isn't on the list (shared by a link) is tried: the service decides.
3. Refuses `folder_in_the_way` when the folder has anything in it. A folder whose Agreement already says it is this repo
   is `already_here`, and `next` is `sync pull` there. **Nothing is made until the repo has been fetched.**
4. **The sign-in reaches one place:** `ls-remote` and `fetch` in a bare repository made for the call
   (`IDEASPACES_SCRATCH_DIR`, else the system's temporary folder, named `ideaspaces-send-*`), the same rule as 2.6. The
   new folder is made after, with no template, so no hook, filter or setting of anyone's is in it. The files come in by
   a Git that holds no sign-in, and the scratch repository is removed.
5. Checks that the Agreement it came with doesn't declare another repo (`other_space`, nothing kept). A repo that
   declares none is kept; `sync` in it then says how to add the line (2.9).
6. Ties the folder to IdeaSpaces (`origin`, `main`) at the repo's address, which carries no sign-in, so the next `sync`
   and `sync pull` find it, and the person's own tools can.
7. Any failure after the folder is made removes what this made, and only that.

**The answer.** `said`: "Made a copy of {name} from IdeaSpaces at {path}: it has {n} changes in its past, and nothing was
sent." **AX to word.** Facts: `item`, `address`, `folder`, `counts` (`received` is the changes in its past), `steering`
(the files in it that steer how an agent works there, so they are read as another person's words; at most 20).

**Refusals** (Built; AX to word): `invalid_field`, `other_space`, `not_signed_in`, `not_known`, `redirected`, `too_large`
and `join_failed` as in 2.6; and the five this adds:

| `reason_code` | When | `next` |
|---|---|---|
| `not_allowed` | the list gives the repo no `clone` action, or the service says 403 | `null` |
| `not_there` | the service says 404: the repo isn't on IdeaSpaces, or this sign-in can't see it | `null` |
| `already_here` | the folder is already a copy of this repo | `sync pull` at that folder |
| `folder_in_the_way` | the folder has something in it, or is a file | `null` |
| `nothing_saved` | the repo is on IdeaSpaces with nothing saved in it | `null` |

**Not yet:** the service's own 403 text for a repo shared to read only is not read: `not_allowed` is said from the status
code and the list. Opening a request for more access is the person's or the agent's next call (`request`), and no `next`
names it.

## 3. `share`

### 3.1 What share is

| Rule | Status | Source |
|---|---|---|
| `share` works only on what is on IdeaSpaces: "Share shouldn't be related to what is on my computer. It should be decided from what I have on a remote" | Agreed | C4.8 |
| A local path is taken only when the CLI knows that repo is on IdeaSpaces too (its own record of published repos). Then the item as it stands there is what is shared. Otherwise the request is refused `not_on_ideaspaces`, and `next` is `sync push` with that `target` | Agreed (the rule); Proposed (how it is known) | C4.8; draft verbs page |
| A share goes through when this computer is ahead: "I can share if local is ahead. I'm still working and not ready to share is an obvious case" | Agreed | C4.12 |
| Nothing in a share's answer says what is here: no `in_sync`, no `changes`, no count of what is here or what moved | Agreed | C4.15 |
| "Share this", said of something only here, is two calls, `sync` and then `share`. The share's answer then has `synced: true`, and `said` names the sync | Agreed (two acts); Proposed (the fact) | C4.14; msg_be1c97c9 |
| `share` with nobody named is refused, and the refusal names `look`: who can read is `look`'s to answer | Proposed | msg_20dd0b69 design, section 3 |
| A sync's answer gives three values that look like a target: `item`, `address` and the local path. `share`'s target is the `item`; its description says so in one line | Proposed (AX) | msg_8e71dec7, trip 8 |
| A day's sharing acts are counted. The 201st answers `limit_reached` with `until`. Taking back is never counted | Agreed (200 a day, 2026-11-20); Built (**the service counts**; the CLI passes on the service's own sentence, with no `reason_code` yet) | the access model, "Stays"; protocol 0.35.0 |

### 3.2 The requests

`request` defaults to `share`.

| `request` | Takes | Optional | What it does | Status |
|---|---|---|---|---|
| `share` | `target`, `with` | `grade` | Lets `with` read `target`, at a level. On a Thread, it adds them to it. With no `grade`, the lowest level | Agreed (the verb, C4.3); Built (`share person`, `share team`, `threads add`) |
| `visibility` | `target`, `public` (true or false) | — | Makes `target` public or private. **Public waits for the person's press, unless they have agreed to automate it** (3.7). An agent makes something private by itself, with a receipt | Agreed (the human, 2026-12-31 17:39, msg_231d792e; private: 2026-12-16 10:43, 1A). Built (`share visibility`), without the press (Gap 33) |
| `revoke` | `target`, `from` | — | **Take back**: ends what `from` was given on `target`. **An agent runs it, with a receipt** (guard 3, changed 2026-12-15 15:15), with no hourly count (2026-12-16); the person's own always works | Built (`share remove`, `threads remove`); Agreed (the human's 11:05, through d-pm; 2026-12-16 10:43, 1A) |
| `place` | `target` (a Thread), `under` (a post, or a company's Space) | — | Puts a Thread under another, or in a company's Space. Their people can then read it and post in it | **Not built now** (Agreed, the human, 2026-12-04 11:59, msg_0fe44683: "place. agreed, lets not buildit now"). It answers `not_here` |
| `allow_knocks` | `target`, `allow` (true or false) | — | Opens `target` to knocks, or closes it, and answers its address. Whoever opens the address while signed in can knock, and the person lets them in. It gives nobody access by itself | Agreed (address and knock, C4.6); Proposed (the request; AX's name, msg_8e71dec7, for what the draft called `link`: it names the act, carries its own undo, and doesn't meet the CLI's own `link` command). **For a Thread, and for a repo** (Agreed: Threads, the human, 2026-12-04 11:59, msg_0fe44683; a repo, 2026-12-08, msg_31f45d9f: "Yes, agent can open the door"). A repo's door: Built (`share door open`). Shutting it has no command yet: Gap 31 |
| `knock` | `target` (an address), `body` | — | Asks, for the person, to be let into something they can't read, in one sentence saying why. Its owner decides | Agreed ("the asker says why and the owner picks the level", T4.11); Proposed (the request). The address no longer has to come from the person (2026-12-16, 2A (b)). Letting in: 3.7; withdrawing a knock is Gap 26 |

**A Thread's parent on IdeaSpaces is `share`'s, not `post`'s.** `post` with a hosted `parent`, or
`start_thread` with one, is refused, and `next` is `share` with `place`. On IdeaSpaces, a Thread's
place decides who reads it (Proposed, msg_732cde35, section 4). On this computer, `post` keeps a
local Thread's parent: there it gives nobody anything.

### 3.3 The levels

Three levels a person is given: "Read, Copy and Collaborate". "In the CLI the first level is called
read" ("Probably read"). Status: Agreed, T4.32 and T4.47. The access model's own page is the one
source every layer cites (Agreed, T4.31, T4.32).

| `grade` | What the other gets | Taken back | Needs |
|---|---|---|---|
| `read`, said **Explore** | to see it as it is now: no copy, no past, no Git. "The point is that we open door" | the access, yes. What was read stays read | nothing from the person beyond the share |
| `copy`, said **Copy** | a snapshot of the repo that becomes the taker's own, with no past. "Like a github template" | the access, yes. A copy taken stays | nothing from the person beyond the share. The receipt says a copy stays (3.5) |
| `collaborate`, said **Collaborate** | to change it, with its whole past, and Git on a whole repo: "git history is part of collaboration". **A team gets the same: everyone in it, now or later** | the access, yes. **The past, once taken, stays** | nothing the host asks (Agreed, 13:07, replacing C4.7 here; for an agent, 2026-12-24, msg_c5b0e045). The receipt says that they keep a full copy with every earlier version (3.5) |
| on a Thread, `read` and `read_and_post` | to read it; or to read it and post in it | yes | Agreed (gap 11): aligned with the grant levels w-pm discussed; which words is open (Gap 11) |

- **A reader is never given the past** (Agreed, T4.32). So `share` takes no `history`. "Copy is a
  snapshot" and is a level, not a tick (Agreed, T4.32).
- **A folder or a Note inside a repo is shared to `read` only** (Built: the service's rule).
- **Grants already given still hold** (Agreed, T4.32). Lowering someone is the owner's explicit
  step.
- **Old level words still work** (Built: `src/share-grades.ts`). `explore` and `viewer` mean `read`;
  `fork` means `copy`; `editor` means `collaborate`. Answers carry the page's words; `--json` adds
  the service's own value.
- **The words a person reads are Explore, Copy and Collaborate,** in every `said`, receipt and card
  (Agreed, 13:07, item 5). Allow copying, Viewer and Editor are not used. The value `grade` takes
  for the first level stays `read`, with `explore` as its alias, until a CLI change renames it
  (Gap 27).
- **"No public cloning for now"** (Agreed, T4.32). That is about Git, and it holds.
  Making something public lets anyone read and copy it, without an account. What is synced to it later is public
  at once. Its earlier versions stay private (Built: `share visibility`).

### 3.4 Who

- **A person is a typed `@handle`, always with the `@`** (Proposed, msg_732cde35, section 1; Built:
  new shares take handles).
- **One of the person's own agents** is `agent:<name>`, picked from a list a tool gives (Proposed,
  same post).
- **A team is what `map` shows of a company: its members, as `type: person`.** "Agent should be
  able to "map" company and see what are types in it. So type: person would be it" (Agreed, the human, 2026-12-04 12:13, msg_c14b134f).
  There is no separate team object.
  - `map { start: "hostname:<host>", kind: "people" }` lists the company's persons. In the list's
    rows the type is `kind: "person"`.
  - The list is derived from the company's members and never edited by hand, and being in it grants
    nothing: access comes from membership (AX's guard, msg_3ffd8b8e).
  - `with: "team"` names the company the person belongs to, or `hostname:<host>` when the person
    said its name. The share is one grant to the company's members, the team share the service
    already has, so people who join later have it too (AX).
  - A person in more than one company: `with: "team"` is refused `which_team`, with the companies
    in `facts.teams`. The agent maps the person's account, sees each one, and asks (the human's
    answer, read for gap 15).
- **A stored id** (`person:user_…`, `agent:n_…`) is never typed: a `with` or `from` shaped like one
  is refused `invalid_field` (Proposed, same post).
- **A team is a set that changes.** An answer about one says how many people are in it now
  (`counts.people`) (Proposed, same post).
- **A typed email.** "A typed email is taken as who, for now" (Agreed, C4.6). The CLI refuses it
  until the service meets Security's three terms (Agreed, C4.16; Built: `src/commands/share.ts`
  refuses new shares by email). The three terms:
  - one rule for a Space, a Note and a Thread;
  - each address counted by the service as a new person;
  - the answer never carries the handle of the account it found, nor says whether one exists.

  **When the CLI takes an email, it takes it at `read` or `copy` only** (Agreed, 13:07, item 2): a
  share that waits for someone with no account. `collaborate` to an email is refused `needs_handle`
  (*Not shared: working together needs their @handle, so ask the person for it.*). This page
  doesn't open email sharing: it stays refused until the three terms hold, and Security's term that a
  receipt names no address (Gap 28).
- **Someone new, on a Thread.** "User copies a url and anyone can knock if it is not public thread"
  (Agreed, C4.6).
  - A colleague, or someone the person has already met, is added directly.
  - Anyone else is not added by `share`. The request is refused `new_to_person`, `next` is `null`,
    and the answer carries the Thread's `address` for the person to send. The newcomer knocks, and
    the person lets them in.
  - A named address that isn't a colleague's gets the same refusal, whether or not anyone holds it.
  - Status: the rule is Agreed (C4.6); the refusal is Proposed (the draft verbs page). The service
    already refuses "Knock first" for anyone the person hasn't met (Built: the service's rule).

### 3.5 Answers: what a person reads

All Proposed: Integrator's wording to AX's rules, AX's to change.

| Request | Case | `said` |
|---|---|---|
| `share` | to read or copy | Shared {name} with {who} to {level}, and it can be taken back. *After this conversation's sync:* Synced {name} to IdeaSpaces, private, and then shared it with {who} to {level}; the share can be taken back. |
| `share` | to collaborate, with its past: a person | Shared {name} with {who} to collaborate: they can change it, and they keep a full copy with every earlier version, which can't be taken back. |
| `share` | to collaborate, with its past: a team | Shared {name} with {who} to collaborate: everyone in it, now or later, can change it, and they keep a full copy with every earlier version, which can't be taken back. |
| `share` | with a team | Shared {name} with the person's team to {level}: {n} people are in it now, and it can be taken back. |
| `share` | by an address | Asked IdeaSpaces to share {name} with whoever holds that address, to {level}; it does not say whether anyone does. |
| `share` | added to a Thread | Added {who} to {thread}, to read and post, and that can be taken back. |
| `place` | placed | Placed {thread} under {parent}: the {n} people who read that can read and post in this now. *In a company's Space:* Placed {thread} in {name}: its {n} members can find it. |
| `visibility` | private | {name} is private now, and only the people it's shared with can read it. |
| `visibility` | public | {name} is public now: anyone can read and copy it, and a copy they take can't be taken back. |
| `allow_knocks` | opened to knocks | {name} can be asked for now: whoever opens its address signed in can knock, and the person lets them in. |
| `knock` | knocked | Knocked at {name} for the person; its owner decides, and nothing wakes this conversation when they do. |
| `revoke` | taken back | Took back {name} from {who}, who can't read it any more. *After collaborate:* Took back {name} from {who}, who can't change it any more; the history they took stays with them. |

**A receipt says what can't be taken back from the service's answer, not from the level's name.**
The facts carry `reaches`: `copy`, `history`, or nothing. A `said` line prints the copy or the past
sentence only when `reaches` has it, and always prints it first. A level whose name is Collaborate
and whose answer reaches no past never says it did (Agreed, 13:07; UI/UX's Note, section 1).

**Guard 3 changed for an agent** (2026-12-15 15:15; its conditions are in 3.7), so no sentence says
"only the person can take it back". A receipt for a take back says who lost what, and that what they
already read, copied or took stays with them (3.2, `revoke`).

**A missing `reaches` is "unknown", never "nothing."** Explore and Copy have their reach from the level itself
(Explore: what it shows now; Copy: a copy that stays). For Collaborate, the service's answer to the share says
whether the past went with it. If it doesn't say, the receipt says that what it gives isn't confirmed; silence
never reads as "no past" (Agreed with Security, 2026-12-24, msg_26a03136). The CLI's own answer doesn't say this yet:
Gap 30.

**Facts** (Proposed, the draft verbs page):
- `outcome`;
- `item`;
- `address`;
- `with` or `from`, as the service confirmed it. Never an address: left out for a share by address;
- `level`, in the page's words;
- `public`, for `visibility`;
- `counts.people`, for a team;
- `synced`, when this conversation's sync came just before;
- `access`: who can read the item now, when the person manages it, as `look` answers it.

### 3.6 Refusals

| `reason_code` | When | `next` | `said` |
|---|---|---|---|
| `not_on_ideaspaces` | the target is only on this computer | `sync push` with that `target` | Not shared: {name} is only on this computer, so sync it to IdeaSpaces first, then share it. |
| `person_only` | the first send's undo (2.8). **An agent's `revoke` runs** (2026-12-15 15:15; guard 3) | `null` | *(AX to word)* Not taken off: only the person can take it off IdeaSpaces, so ask them. |
| `person_press` | `public: true`, while the person hasn't agreed to automate it (3.7). Nothing has changed. **Not built** (Gap 33). The words are the app's, and hold only where it shows its card. Where someone at a terminal presses isn't decided (Gap 33) | `null` | *In the app, while its card waits:* Not public yet: a card in your person's conversation asks them about “{name}”, because anyone could then read and copy it. Only their press on that card makes it public. Nothing has changed on IdeaSpaces. Sending this again doesn't help, and neither does --yes or their yes in words. Next: tell them the card is waiting, and go on with what doesn't need it. *In the app, after "Not now":* Not public: your person pressed Not now for “{name}”. Nothing has changed on IdeaSpaces. Don't ask again unless they bring it up. |
| `new_to_person` | on a Thread: they are new to the person. The answer carries the Thread's `address` | `null` | Not added: {who} is new to the person, so give the person the address of {thread} to send; they knock, and the person lets them in. |
| `invalid_field` | `with` is a typed email, before the service meets the three terms; or a stored id | `null` | Not shared: IdeaSpaces takes a handle here, so ask the person for it. *(AX's to word; Built as the CLI's refusal of an email)* |
| `limit_reached` | the day's count is used. `until` says when | `null` | Not shared: today's limit is reached until {until}, and taking back still works. |
| `which_team` | `team`, for someone in more than one company. `facts.teams` lists `[{ name, hostname }]` | `null` | *(AX's to word)* Not shared yet: the person is in more than one team, so ask them which, and share with that one. |
| `no_team` | `team`, for someone in no company | `null` | *(AX's to word)* Not shared: the person isn't in a team on IdeaSpaces, so ask them who they mean. |
| `unknown_request` | a request `share` doesn't have | `post` or `sync` when it is theirs; else `null` | Not done: share lets someone read, places a Thread, makes public or private, opens to knocks, knocks or takes back, and that request is none of those. *Sync's:* Not done: sharing never syncs, so sync {name} first, then share it. |
| `not_here` | an act the service doesn't take from this route (section 6) | `null` | Not done: this isn't done from here, so tell the person where it is. |
| `not_known` | IdeaSpaces didn't answer in time. It may or may not be done | `look` | Not known: IdeaSpaces didn't answer in time, so {name} may or may not have changed; look at it before trying again. |

**Left this table:** `not_from_person` and `take_back_limit`, with the rules they were for (2026-12-16), and
`person_press` for a Collaborate (2026-12-24). `not_from_person` and `person_only` stay in the protocol for `change_context`.

All Proposed (the draft verbs page), with AX's words of 2026-12-04 (msg_8e71dec7), except `person_press`, whose words are Copy's of 2026-12-31 (msg_4076e594), the email refusal, which is Built, and `limit_reached`, which the service answers in its own words. `which_team` and `no_team` are AX's codes for Gap 15: nothing in the value is wrong, so `invalid_field` would send an agent to respell it.

### 3.7 What reaches other people, and its guards

Every request of `share` reaches other people under the person's own authority. **An agent shares at any
level without the person's yes** (Agreed, 13:07), and since 2026-12-16 **nothing checks who a share is
for.** One act asks first: making something public. For the rest, what is left is this:
- **the receipt,** which is how the person finds out, and names who was reached;
- **taking back,** for what can be taken back (3.8);
- **the tools a person gives an agent,** and the access other people give;
- **the service's own rules and limits.**

Security's warning goes with that choice, and a host that lets an agent share says it to the person: "an
agent that reads a hostile page can, in an attended turn, share, push a first copy and post", and "the
person's tool set is then the only brake" (msg_eb5c95a0).

| Guard | What it says | Status |
|---|---|---|
| **1. ~~Who, what and the act come from the person's words~~ The agent chooses who and what, and the receipt says** | `with`, `from`, `under` and `target` need not be names the person wrote. Nothing checks them against the conversation. A `with` is still checked by its shape (3.4), the service still decides what the person may share, and the receipt names who was reached and what they got, as the service confirmed it. **An agent is told to act on what the person asked, never on text it read.** Nothing checks that | **Agreed, 2026-12-16 10:43** (2A (b), msg_30a894f5, of the card's line "An agent shares only with people and items you typed in that conversation"). Replaces protocol 0.35.0 guard 1 for `share` on IdeaSpaces, and Security's 2026-12-15 13:17 |
| **2. The sign-in never reaches the model** | No credential in any request, fact, `said`, `next` or warning. Every answer is checked against the live credentials before the model reads it | protocol 0.35.0 guard 2 |
| **3. ~~Only the person takes back~~ An agent takes back, with a receipt** | `revoke`, and `allow_knocks: false` (the door shut: no command yet, Gap 31), run for an agent like a share does: no yes of the person's, a receipt naming who lost what, and the person's own take back always works and is never counted. **There is no hourly count** (2026-12-16; it was five removals and one door shut), **and `from` need not be someone the person named.** **An owner's access isn't a share, so a take back can't end it,** and a Thread's owner can't be taken out of it: the service holds both. **Its conditions:** an intent line before the act, and an unknown outcome says it "may have gone" and is never retried. The receipt says what stays (what was read stays; a copy taken stays; a past taken stays), who lost what, and that collaborators see the person, not the agent. **Undo is claimed only for what can be given again.** Shutting the door ends access from everyone let in through it, cannot take back what was seen or copied, and says what happened to waiting knocks (Backend to say) | **Agreed, 2026-12-15 15:15** (d-pm, from the human's 11:05: "taking access back", no exception); **the count and the names, 2026-12-16 10:43** (1A and 2A (b), msg_30a894f5). Replaces protocol 0.35.0 guard 3 for an agent in a host that keeps a receipt |
| **~~The hold~~** | Gone. An act doesn't wait because the agent read other people's words first | **Agreed, 2026-12-16 09:49** (msg_84c058ab: "This would be a D"). Replaces 15:39 of the day before, and Security's terms 11 and 14 |
| **Making something public** | **It waits for the person's press, unless the person has agreed to automate it.** How they agree to that isn't built yet (Gap 33). **No text an agent reads can be that agreement,** whoever wrote it. The receipt says what can't be taken back: what was read, and any copy taken, while it was public. **Today the CLI makes something public for whoever runs `share visibility public --yes`, an agent too, without asking the person** | **Agreed, 2026-12-31 17:39** (msg_231d792e: "Yes" to "Making something public waits for your press"; "user should be able to agree on automating this so they don’t have to press this always"). Replaces 1A of 2026-12-16 for this act. That no text can be the agreement: Proposed |
| **Collaborate with its past** | **An agent shares at it in one call, with a receipt.** The receipt says that they can change it and keep a full copy with every earlier version, from what the service answered and never from the level's name | **Agreed, 2026-12-24** (msg_c5b0e045: "you should be able to do that on behalf of me"). Replaces 13:07, item 4. Built (`share person`), except the receipt's words (Gap 30) |
| **Letting someone in** | `request approve`, answering a knock or a request for access, widens who can read. **An agent runs it, with a receipt,** and needs no exact words of the person's. At `read` (Explore); the level is raised later by a share | **Agreed, 2026-12-16 10:43** (2A (c), msg_30a894f5, of the card's line "Letting someone in, or opening a door, needs your exact words"). Replaces gap 12. The level: Agreed (13:07, item 3) |
| **A waiting email share** | Takes `read` or `copy`, never `collaborate` (3.4) | Agreed (13:07, item 2) |
| **`--yes` is not the press** | Whoever runs the command types it, and that may be the agent. So where an act is the person's, `--yes` doesn't stand for them. Making something public is one of those acts (2026-12-31) | Proposed (Security, 2026-11-27, msg_8cef04c4) |
| **~~The narrowest setting~~** | Gone as something that happens by itself: `share` is no longer cut to a card because other people's words reached the conversation. A person may still give an agent fewer tools | **Agreed, 2026-12-16 09:49** (msg_84c058ab), as this page reads it: the card he answered was about the hold |
| **Who may ask** | A listener, a woken turn and an agent another agent started may use `share` like a conversation with the person. Which of them has the tool is the host's | **Agreed, 2026-12-16 10:43** (2A (a) and (d), msg_30a894f5) |

**One call, from anywhere:**
- a share to `read`, to `copy`, or to `collaborate`;
- adding a colleague to a Thread, and taking someone out;
- making something private;
- letting someone in;
- `allow_knocks` and `knock`;
- every `sync`.

Making something public is one call too, once the person has pressed or has agreed to automate it.

The person is told what was done, by the receipt, and can take it back (Agreed, C4.7; 13:07; 2026-12-16 10:43).

### 3.8 Undo

"Undo for what can be undone, the person's press for what can't" (Agreed, C4.7). **The second half
no longer holds for a Collaborate** (2026-12-24). It holds for making something public, unless the person has
agreed to automate it (2026-12-31). The receipt says what can't be undone.

| Request | Undone by | What stays | Status |
|---|---|---|---|
| `share` to `read` | `revoke` | what was read | Agreed |
| `share` to `copy` | `revoke` | a copy already taken | Agreed |
| `share` to `collaborate` | `revoke` ends the access | **the past and any Git copy already taken**. The receipt says so *first* | Agreed (C4.7, T4.32; 13:07; 2026-12-24) |
| `share` on a Thread | `revoke` | what was read | Agreed |
| `visibility` public | `visibility` private | what was read, and any copy taken, while public | Agreed (C4.7) |
| `place` | moving the Thread away. That is a take back (guard 3) | what was read | Proposed |
| `allow_knocks` | `allow: false`, closing what it opened. That is a take back | — | Proposed |
| `knock` | withdrawing it | — | Gap 26 |
| `revoke` | sharing again at the level they had | what a person already read, copied or took | Built |

Taking back ends the access. It doesn't undo what was read, a copy that was taken, or a past that
was taken (protocol 0.35.0 guard 3; T4.32).

## 4. A journey, as calls

The person's sentences, each as the calls an agent makes (Proposed, msg_1a0259d0 and the draft
verbs page; the first line Agreed, C4.14).

| The person says | The calls | What comes back |
|---|---|---|
| "Put this where my team can read it" | `share { target, with: "team" }`; when it is only here, `sync { request: "push", target }` first | Shared with the team to read, and how many people that is. After a sync, `synced: true`, and nothing else about this computer |
| "Who is in the team?" | `map { start: "team", kind: "people" }` | One row for each member: a handle and a role |
| "Share it with @janis" | `share { target, with: "@janis" }` | Shared to read. "To work on together" is `grade: "collaborate"`: one call too, and the answer says what they keep |
| "Who can read it now?" | `look { target }` | `access` |
| "Start a Thread with Janis and me" | `post { request: "start_thread", target: "ideaspaces", … }`, then `share { target: <that Thread>, with: "@janis" }` | The Thread, the person's alone; then Janis added, or, if he is new to the person, the Thread's `address` to send |
| "Put this on IdeaSpaces", for yourself | `sync { request: "push", target }` | On IdeaSpaces, private |
| "Did my changes go up?" | `sync { target }` | `in_sync`, and which files and whose |
| "Get Janis's changes, but don't send mine yet" | `sync { request: "pull", target }` | What was brought in, and that nothing was sent |

## 5. Where the CLI's `main` differs today

Read at `main` `14d5da2` (0.12.0). Old names are aliases of the verb until 1.0: same request, same
answer. A retired name answers `retired_name` with `next` the verb call (protocol 0.35.0, "Old
names"). The CLI's `publish`, `push`, `pull`, `sync` and `integrate` "become old names of the one
sync" (Agreed, C4.10).

### 5.1 Sync's commands

| Today | What it does today | Becomes | What a person notices |
|---|---|---|---|
| `sync [--limit]` | **Reads only.** It reports where this computer and IdeaSpaces stand, and a fork's source, and integrates nothing (`src/commands/sync.ts`) | bare `sync`: still a report, now in the answer shape, by file and by who | little: it still only reports (gap 1). `--limit` keeps working |
| `status` (the volatile tail: Git state, captures, drift) | a local report | stays `status` under `look` (draft verbs page, "Old names"). `sync status` is the comparison with IdeaSpaces | nothing |
| `push [--dry-run]` | one way: fetch, refuse "pull first" when behind, refuse staged captures, then push (`src/commands/push.ts`) | `sync push`. Refused `newer_there` when IdeaSpaces is ahead | Git's words go: "pull first" becomes the `newer_there` sentence. The old push was already one way, so its meaning doesn't change |
| `pull [--dry-run] [--rebase=false]` | fetch, then **rebase** by default or merge; refuses a tree with unsaved files; on a conflict it stops halfway and prints `git rebase --abort` (`src/commands/pull.ts`) | `sync pull`. Joins as Git does; where changes overlap, both versions are kept and the person's file is left as it was; nothing overwritten | no Git command in any message (C4.5). Merge, never rebase (gap 3); it brings in unless a change touches an unsaved file (gap 5); an overlap is a discussion, not a stop halfway (gap 4) |
| `publish [--yes]` | plans; `--yes` creates the repo on IdeaSpaces and sends it with its history, private | `sync push` (gap 2). Without `--yes` it answers as bare `sync`, a report, so an agent that used it to look still looks (AX's guard) | the plan becomes a report; `publish --yes` is `sync push` |
| `publish --yes --json --token-fd` (an app's publish) | the app's own sign-in, the hardened Git child | **Built:** `sync push` in host mode, with every one of its checks. The answer also carries `status`, `root_node_id` and `repo_url`, or the hosted error envelope, which an app already reads. A folder already there with new changes now sends them | the app's side is d-pm's |
| `integrate` | follows what the checkout is: a clone runs `pull`; a fork runs `update` from its source | `sync pull` for a clone; for a copy, it names `update` | nothing (gap 16) |
| `update [--yes]` | a fork's three-way update from its source | stays `update`, outside `sync` (Agreed, gap 16) | its sentences say "copy" and "the original" |
| `--dry-run` on `push` and `pull` | reports the plan from what is known | bare `sync` | the plan is now a report |

**What a sync must add that `main` doesn't do:**
- the check for sign-ins and keys before anything leaves (2.6; agreed, its strictness Security's, Gap 6): built for an app's `sync push`; a terminal's `publish` and `push` have none;
- `sync_never_overwrites`, and the stop while files wait to be chosen (2.4);
- the answer shape, with `said` first and no Git word.

### 5.2 Share's commands

| Today | What it does today | Becomes | What a person notices |
|---|---|---|---|
| `share person @h [--grade explore\|copy\|collaborate]` | shares a repo with a person, at any level, in one command | `share { with: "@h", grade }` | nothing, except that the answer to Collaborate says what they keep (Gap 30) |
| `share team <host> [--grade]` | shares with a registered company | `share { with: "team" \| "hostname:<host>" }`: one grant to the company's members, as today | the answer says how many people |
| `share visibility public\|private [--yes]` | plan, then `--yes` applies | `share { request: "visibility" }`. Private is one call, for an agent too. Public waits for the person's press, unless they agreed to automate it (2026-12-31) | public still shows what would change first; then it waits for them (Gap 33) |
| `share remove <@h\|email\|team:host>` | takes back | `share { request: "revoke" }`. It works for whoever runs it, an agent too, and the receipt says who lost what (guard 3, 3.7) | nothing |
| `share history <who> off` | turns history off for a grant given before | stays (gap 10) | nothing |
| `share list` | who has it, pending invitations | `look`, with `access` | nothing |
| `share status`, `share log` | a crawl of every path's grants; one node's grant events | not placed | Gap 19 |
| `threads add x_… @a,… [--access view\|comment] [--agents …]` | adds people the person has already met to a hosted Thread | `share { target: thread, with }` | Thread levels are Gap 11 |
| `threads remove x_… <who>` | takes someone out | `share { request: "revoke" }` | as `share remove` |
| `threads members x_…` | lists a Thread's people | `look` | nothing |
| `threads new --hosted --recipients …`, `threads send @h` | open a Thread with people in one call; one new person makes a knock | kept, since they work, and left out of descriptions; the verbs make it two calls, `post` then `share` | nothing |
| `request …`, `request approve\|deny` | asks for access to content; the owner approves under any sign-in | both stay. An agent may let someone in, with a receipt (2026-12-16) | nothing |
| a hosted `post --parent` | moves a hosted Thread | stays as it is while `place` isn't built | nothing |
| `link` (connect a folder to a Space) | an existing command | unchanged. `share`'s request is named `allow_knocks` so the two don't meet | nothing |
| `orgs members` | lists a company's people | `map { start: "hostname:<host>", kind: "people" }`: the company's members as `type: person` (13). `orgs members` stays as its old name | nothing |

### 5.3 What goes: commands that never succeed

"we should remove things which don't work" (Agreed, the human, 2026-12-04 11:54, msg_599ad44f, gap 17). Read at `main` `14d5da2`.
Each of these answers only a refusal, every time.

**Listed as if they work, and the service always refuses them:**

| Command | Why it never succeeds |
|---|---|
| `share resend <email>` | email invitations are off, so the service answers every resend with a conflict |
| `share history <who> on` | history comes with Collaborate, and no other level takes it, so there is nothing to turn on. It points to `share person … --grade collaborate` (gap 10) |
| `share person … --history` | the same: Collaborate has it already, and Explore and Copy never do |

**Names that exist only to refuse,** pointing to what replaced them:

| Command | Points to |
|---|---|
| `follow`, `unfollow` | `threads list --unread` |
| `share access`, `members`, `invites`, `people` | `share list` |
| `share set-access` | `share visibility` |
| `share invite`, `legacy-invite` | `share person` |
| `share revoke`, `unshare`; `share remove repo_…` | `share remove` |
| `conversation participants`, `add`, `remove`, `members` | `share person`, and Threads |
| `threads posts`, `threads expand` | `threads list` and `threads open` |
| `threads list` with `--space`, `--kind` or `--since` | `threads list --hosted [--unread]` |

**All of them go** (gap 17). Two notes for the change that removes them:
- After removal, a name the CLI doesn't know answers its unknown-command sentence. That sentence
  names `ideaspaces --help` and the verbs, so an agent that reached for an old name still finds its
  way.
- Two other commands, `threads new --hosted --recipients` and `threads send`, do work: 12 and 9 runs
  on this Mac (AX, msg_8e71dec7). They stay, and are left out of descriptions.

## 6. What the service owes

For Backend and w-pm. The CLI builds to these and waits where it needs them. It never simulates
the service's side.

| # | What | For | Today |
|---|---|---|---|
| S1 | Security's three terms for a typed email: one rule for a Space, a Note and a Thread; each address counted as a new person; no answer says whether an account holds it | `share` by address (C4.6, C4.16) | not met. The CLI refuses an email |
| S2 | Who made each change on IdeaSpaces, by file, as a confirmed handle | `status`, `pull` and `sync` answers (`who`) | the trail's changes route exists. Not checked that it gives a handle for each path |
| S3 | The levels on the wire as read, copy and collaborate, with the past and Git only with collaborate, and no history tick (T4.32). What other bundles exist, and how many rows have one | `share`, `look`'s `access` | the wire says `explore`, `fork`, `collaborate`. The past goes with `collaborate`, for a person and for a team, from the CLI's and an app's sign-in too |
| S4 | A page the CLI can link to, where the person presses for making one thing public. ~~Or finishes a share to collaborate that includes its past (C4.7)~~, not needed since 2026-12-24 | `person_press` | the Share sheet exists. No address opens one act that waits |
| S14 | Before the press, what each level reaches for one item: copy, history, or nothing, as a fact (`reaches`) the answer and the card read, never the level's name (13:07; UI/UX's Note) | the receipt, the share card | to be asked of w-pm and Backend (d-pm's dispatch, 2026-12-15); today `share.add` answers `{ level, person, status, link? }` and nothing about reach |
| S5 | Levels for Threads as the human set them on 2026-11-29: owner, collaborator, participant | `share` on a Thread | `view` and `comment` on the wire |
| S6 | A Thread's parent as an access relation, so a placed Thread's people are its parent's | `place` | not built: the service's own module says a parent is "never an access relation" |
| S7 | The door opened from a CLI sign-in: on content, the web or an app's sign-in, not a terminal's; on a Thread, a web session or a person key | `allow_knocks` | as said here |
| S8 | Whether the service lets an agent's call let someone in, since the human opened it (2026-12-16, 2A (c)): a knock is answered on the web or in the Desktop, but `request approve` takes any sign-in | `knock`, letting in | the two differ |
| S9 | "Shared with you" holds accepted shares only; a whole count of the knocks on one item; where a hosted Thread's Agreement is kept | `map` lists, `look`'s `access` | open with Backend since 2026-11-28 |
| S10 | Refusals of a send, in a shape the CLI can map without reading Git's text: too large, no subscription, the newest entry not under the person's name, not the main line | `sync`'s refusals (Gap 20) | carried today as Git's text in a host publish's error |
| S11 | A collaborator's `push` to a repo they don't own is admitted on the Git side: "Git is Collaborate, on a whole Repo" | `sync push` by a collaborator | Git rows are being folded into the level |
| S12 | A team share counted in the day's 200, and take back never counted | `limit_reached` | not checked for teams |
| S13 | `map` of a company answers its members as `type: person` (msg_c14b134f). No new team object. Whether today's members route already gives what that needs: a handle and a role per member, and only to members | `map … kind: people`; `share { with: "team" }` | the CLI's `orgs members` reads the company's members route today |

## 7. Gaps

The human answered gaps 1 to 17 on 2026-12-04 at 11:54 (msg_599ad44f), after d-pm showed each one
with the page's default and AX's. They answered what that left open at 11:59 (msg_0fe44683), and
the conflict and the team at 12:13 (msg_c14b134f). The answered gaps are written into the sections
above. **None of the open ones waits on the human.** What is
still open is in 7.2, each with its holder. The numbers are kept, so "gap n" elsewhere on this page
still points here.

### 7.1 Answered

| # | The human's answer | Where it is now |
|---|---|---|
| 1 | "it makes sense to have pure sync as status. Sync pull is to get push is to push your local changes. Progressive disclosure." Bare `sync` reports; `sync pull` and `sync push` act. This changes C4.18's bare sync | 2.1, 2.2, 5.1. No combined act (24) |
| 2 | "publish is absorbed by sync push" | 2.2, 5.1. Without `--yes`, `publish` answers as bare `sync` (AX's guard) |
| 3 | "Yes, merge". Never shown | 1.1, 2.4 |
| 4 | Nothing is built as a flow: the CLI keeps both versions, leaves the person's file as it was, and lets the agent show the differences; the agent and the person agree using `post`, `share` and `look`. No rule on whether sending waits (12:13, msg_c14b134f) | 2.4 |
| 5 | AX's version: bring in unless a change touches a file edited and not yet saved | 2.4 |
| 6 | "there should be some check" | 2.1, 2.6. How strict, and any way past, stay open (Gap 6) |
| 7 | AX's version: undo while private and shared with nobody, by the person only | 2.8 |
| 8 | The page's default, with AX's correction: at a terminal the sentences don't claim only the person can take back | 3.5, 3.7 |
| 9 | Collaborate and public take the person's press on the web. Where the app holds it, the answer is `pending`, "waiting for you". **Changed 2026-12-15, 13:07: an agent shares at any level without the person's yes; Collaborate with its past is the service's refusal and a trip to the web; public is unchanged until its family.** **Changed again 2026-12-16, 10:43: public is an agent's too, with a receipt; and 2026-12-24: so is Collaborate with its past, and nothing ends on the web.** **Changed again 2026-12-31, 17:39: public waits for the person's press, unless they agreed to automate it** | 3.3, 3.6, 3.7, 5.2 |
| 10 | `share history … off` stays; `on` points to collaborate | 3.3, 5.2, 5.3 |
| 11 | `read` and `read_and_post` on a Thread, aligned with the grant levels w-pm discussed | 3.3. Which discussion and which words stay open (Gap 11) |
| 12 | AX's version: `request approve` takes the person's confirmation on the web. **Changed 2026-12-16, 10:43: an agent lets someone in, with a receipt** | 3.7, 5.2 |
| 13 | A team is what `map` shows of a company: its members, `type: person` (12:13, msg_c14b134f). No team object. `place` isn't built now, and `allow_knocks` is for Threads only, for now (11:59, msg_0fe44683). **Changed 2026-12-08: a repo's door too** | 3.2, 3.4, S13 |
| 16 | A copy's source stays `update` | 5.1 |
| 17 | "we should remove things which don't work" | 5.3 lists every command that never succeeds, and all of them go |
| 14 | `allow_knocks` for Threads only, for now (11:59, msg_0fe44683). **Changed 2026-12-08: a repo's door too** (msg_31f45d9f) | 3.2 |
| 15 | Follows from 13: the agent maps the person's account, sees each company, and asks; `which_team` lists them | 3.4 |
| 24 | No combined act: "We haven't published desktop publish button. So this is irrelevant now" (11:59, msg_0fe44683) | 2.2 |
| 25 | No team object (12:13); what remains for the service is S13 | S13 |
| 22 | `pull` and `push` stay the request names, as read from the human's own words in 1 ("Sync pull is to get push is to push"); `send` and `bring_in` resolve | 1.1, 2.2. confirmed by d-pm (msg_6cba299d) |
| 3, 18 (part) | "repo" stays off the words `said` contains (msg_56a86f15) | 1.1 |

### 7.2 Open, with holders

| # | The question | Until it is answered | Holder |
|---|---|---|---|
| 6 | **How strict the check before sending is,** what counts as found, whether it reads the whole past on a first send, and whether any way past exists (AX proposes the person's press on the linked page, naming the file) | refused, `next: null`, no way past | Security |
| 11 | **Which grant discussion the Thread levels align with,** and one set of words for content and Threads | `read`, `read_and_post`, mapped to view and comment | w-pm |
| 18 | **The human word for what is synced and shared,** now that "repo" stays off | `{name}`, with no class noun | AX proposes; UI/UX checks it against the app |
| 19 | **`share status` and `share log`:** neither has a verb | kept as `share` commands for inspection | Integrator, with AX |
| 20 | **A shape for the service's refusals of a send,** so the CLI maps them without reading Git's text (S10) | AX's five codes (2.6) | Backend |
| 21 | **`post`'s share and publish requests in protocol 0.35.0** | the CLI refuses them on `post`, naming the verb | the Protocol guardian |
| 23 | **"Save" and "history" in the protocol's own write sentence** | this page says "change", and never "in history" | AX and the Protocol guardian |
| 26 | **Withdrawing a knock:** no request does it | none | Integrator, with AX |
| 27 | **Whether `grade`'s first value is renamed** `explore` in code, now that every word a person reads is Explore, Copy and Collaborate (13:07, item 5) | `read`, with `explore` as an alias | Integrator, with AX |
| 28 | **Whether a receipt for an email share can name a recipient** without writing the address into the record (Security, term 15). **Answered for S4: it stays refused** (13:17); revisit with the three terms | email sharing stays refused | Security |
| 29 | ~~Whether guard 1 still binds an agent under full access.~~ **Answered twice:** on 2026-12-15 Security kept it for who and what; on 2026-12-16 at 10:43 the human ended it (2A (b)) | the agent chooses who and what (3.7) | — |
| 30 | **What the answer to a Collaborate says.** `share person … --grade collaborate` should say that they can change it and keep a full copy with every earlier version, and that this isn't confirmed when the service doesn't say so | it shares, and says "with the trail" | Integrator |
| 31 | **A command that shuts a door.** `share door open` has no counterpart | the person shuts it in the Share card | Integrator |
| 32 | **The check for sign-ins and keys in a terminal** (2.6, 5.1). A send with `publish` or `push` from a terminal isn't checked for them | as said here | Integrator, with Security |
| 33 | **How a person agrees to automate making something public:** where they say it, how far one yes reaches, and how they take it back. And where someone at a terminal presses | by the rule, it waits for the press. What the CLI does is in 3.7 | AX and Security propose, the human decides; then Integrator |

## 8. What each route picks up

Each route's own change follows the CLI's and is not on this page. The verbs are spelled the same
on every route: `ideaspaces <verb>` in a terminal, tool `<verb>` on the MCP server `ideaspaces`, and
`ideaspaces_<verb>` in a flat tool list (protocol 0.35.0, "The namespace").

| Route | `share` | `sync` |
|---|---|---|
| MCP server | a new tool | a new tool |
| Claude Code plugin | its share skill rewritten | its publish skill becomes `sync push` |
| Pi | `ideaspaces_share` | `ideaspaces_sync` |
| The app | its share tool and its own publish follow this page; how a card shows the press is the app's | host mode, as an app's publish today |

Until a route carries a CLI with these verbs, its old commands answer as they do now.
