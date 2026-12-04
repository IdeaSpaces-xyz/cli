---
name: "share and sync: the CLI's two verbs, end to end"
summary: "How the CLI's share and sync work, request by request: what each asks and answers, its sentence, its refusals, what reaches other people and its guard, and how it is undone. Each rule carries its source and says whether it is agreed, proposed, built, or a gap. A draft for review. Nothing here is built yet."
status: draft
date: 2026-12-04
---

# `share` and `sync`: the CLI's two verbs, end to end

**Status: draft, written for review. None of it is built yet.** This page says how the CLI's
`share` and `sync` work end to end. It is written against CLI `main` at `14d5da2` (0.12.0, with
protocol 0.35.0). Section 7 numbers every point a builder would otherwise have to guess.

**Who reads it before it changes:**
- AX owns the words: every `said` sentence and every description.
- Security reads everything that reaches other people (section 3.7).
- Explorer checks each rule against the agreed terms it cites.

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
| **push** | request `push`; the CLI's `push` command; "pull first" | **send**: "Sent the person's {n} changes" | the act under it. Whether `push` stays a request name is Gap 22 |
| **pull** | request `pull`; the CLI's `pull` command; "Pulled: integrated …" | **bring in**: "Brought {m} changes from {who}" | the same, Gap 22. Not "update": the CLI's `update` already brings a copy up to date with its original (Gap 16), and `upgrade` updates the CLI itself |
| **fetch** | the other name `fetch` | none needed: asking where things stand is `status` | it moves no file. Kept as a name that resolves, never shown |
| **merge** | "joins as Git does" | **join**: "{k} files changed in both places were joined" | the method. Merge, never rebase, chosen inside and never shown (Gap 3) |
| **rebase** | today's `pull` default and its `--rebase=false` | none: the person never meets it | `sync` never rebases. `--rebase=false` is accepted, does nothing, and is left out of `--help` |
| **branch** | AX's `side_line` refusal | **"a different version of {name}"** (AX to word) | `sync` sends the one line IdeaSpaces keeps. A person who made another one is a Git user and has Git |
| **remote**, **origin**, **upstream** | the CLI's old errors ("No upstream configured") | **IdeaSpaces**, by name | the address the one child sends to (2.6) |
| **repo** | `not_a_repo`; the human's own word for what is synced and shared (T4.33) | stays off the words `said` contains (msg_56a86f15). AX proposes the human word, and UI/UX checks it against the app (Gap 18). Until then a sentence names the thing, `{name}` or `{outer}`, and uses no class noun | this page's prose, for builders |
| **history**, meaning versions a person can see and hand over | collaborate: "take its whole history" | **history**, the human's own word: "git history is part of collaboration" (T4.32); "collaborate means history" | — |
| **history**, meaning Git's record as a state | "not in history", `counts.not_in_history`, "send its history somewhere" | **saved**, **not saved yet** (AX to word, with Gap 23); "send it somewhere" | the record itself |
| **conflict**, the markers | "each holds both versions, marked" | **"both versions are kept for the person to choose between"** (AX to word) | never in the person's file (Gap 4) |
| **clone**, **fork** | the CLI's `clone`, `fork`, `get`; `fork` as an old level word | **copy**, the level's word; "a copy to work on together" for collaborate | outside this page. Old commands stay accepted until 1.0 and are left out of descriptions |

**Command names a person meets:**
- `ideaspaces share` and `ideaspaces sync`, with `sync status`.
- Sending and bringing in are `sync push` and `sync pull` while C4.18's names stand, or `sync send`
  and `sync bring-in` if the human takes Gap 22.
- The old commands (`publish`, `push`, `pull`, `integrate`) keep answering until 1.0, as the
  protocol's old names rule says. They are left out of `--help` and of every description, AX's
  approach for gap 17. Their answers are the verb's, in human words.

**Do `push` and `pull` stay as request names?**
- **Integrator's recommendation: no.** Name them `send` and `bring_in`. `push`, `pull` and `fetch`
  stay other names that resolve, so an agent that reaches for Git's word still lands on the right
  request.
  - AX measured on 2026-11-28 that agents reach for Git's words.
  - The human now asks that the agent speak human words as well.
  - `bring_in` is already an other name on this page, and AX's sentences already say "Brought" and
    "Sent".
- **Why it is the human's:** C4.18 agreed the four names "as Git names them" ("yes, lets move
  forward with verbs").
- **Until the human answers:** `pull` and `push` stay the names, and `send` and `bring_in` resolve
  to them. Either way, no person reads a request name (C4.18: "A person still reads plain
  sentences"). This is Gap 22.

## 2. `sync`

### 2.1 What sync is

| Rule | Status | Source |
|---|---|---|
| A sync is an act the person takes: "They have local version they work with and then they sync it". Nothing syncs on its own: not on a save, not on a timer, not inside a share | Agreed | C4.10 |
| The host doesn't decide. It never refuses a sync for not coming from the person's words, and a sync never waits for a press. "Users will get used to how to express what they want" | Agreed | C4.14 |
| A sync sends the latest entries in history, with their past: "we always update remote with our latest commits". The first time, that is the repo's whole history. After that, every entry IdeaSpaces doesn't have | Agreed | C4.10 |
| Never the folder as it lies on disk. Files saved and not yet in history don't go, and the answer counts them (`counts.not_in_history`) | Agreed (commits only); Proposed (the count) | C4.10; msg_1a0259d0 |
| It takes the root of a repo of its own. A folder inside one, or a home folder, is refused `not_a_repo` | Agreed (the unit); Proposed (the refusal) | T4.33; draft verbs page, 2026-11-29 |
| The first time, it puts the repo on IdeaSpaces **private**: only the person can read it there | Agreed | C4.4, C4.8 |
| It can bring changes in without sending the person's own: "I could pull in things without sending mine" | Agreed | C4.13 |
| None of the four requests overwrites anything (2.4) | Agreed (bring in as Git does; `push` refused when IdeaSpaces is ahead); Proposed (the promise as one sentence) | C4.17, C4.18; msg_1a0259d0 |
| Before anything leaves, everything that would go, its past included, is checked for sign-ins and keys (2.6) | Proposed (Security) | msg_e348ba60, point 3; Gap 6 |
| The one process that holds the sign-in sends only to the address IdeaSpaces gave for the repo, under a hardened Git (2.6) | Built (an app's publish) | `src/commands/publish-host.ts`; README, "An app's publish" |
| `sync` takes no `with`, `from`, `grade`, `public`, `under` or `history`. Each is refused `unexpected_field`, and `next` is `share` | Proposed | msg_1a0259d0 |
| An address on IdeaSpaces as `target` is refused `invalid_field`, and `next` is `look` | Proposed | msg_1a0259d0 |

### 2.2 The four requests

"Wouldn't we also need push there?", and to the four: "yes, lets move forward with verbs" (Agreed,
C4.18).

| `request` | Takes | What it does | Sends | Brings in |
|---|---|---|---|---|
| `sync` (default) | `target`, a repo on this computer | `pull`, then `push`. The first time, it puts the repo on IdeaSpaces, private | yes | yes |
| `status` | `target`, a repo, or a folder or Note in one | Says whether the two are the same, and what differs, by file and by who | no | no |
| `pull` | `target`, a repo on this computer | Brings in what is new on IdeaSpaces, and sends nothing of the person's own | no | yes |
| `push` | `target`, a repo on this computer | Sends the person's own, and brings nothing in. Refused `newer_there` when IdeaSpaces has changes this computer doesn't; `next` is `sync` or `pull`. The first time, it puts the repo on IdeaSpaces, private | yes | no |

- **Other names resolve; they aren't refused** (Proposed, msg_1a0259d0). `make_same` is `sync`;
  `check` and `fetch` are `status`; `bring_in` is `pull`; `send` is `push` (1.1, Gap 22). The answer names the request it resolved
  to.
- **Asked of `post` or `share`**, `push`, `pull`, `fetch`, `publish` and `sync_check` are refused,
  and `next` is `sync` with the resolved request (Proposed, msg_1a0259d0).

**On the command line** (Proposed, this page): `ideaspaces sync [<path>]`,
`ideaspaces sync status [<path>]`, `ideaspaces sync pull [<path>]`, `ideaspaces sync push [<path>]`.
`<path>` defaults to the repo the working folder is in. `--json` prints the answer object. Without
it, `said` comes first, then one fact per line (protocol 0.35.0, "Answers").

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
| `only_here` | it is only on this computer | refused `not_on_ideaspaces`, `next` `sync` (Agreed, C4.8) | puts it on IdeaSpaces, private |

- **`facts.changes`** has one row for each file that differs: `{ path, where, who?, to_choose? }`.
  - `where` is `here`, `there` or `both`.
  - `who` is the handle of whoever made the change on IdeaSpaces, as the service confirmed it.
  - `to_choose: true` goes with `where: "both"` only: both versions are kept, and the person
    hasn't chosen yet (Gap 4). The draft named it `marked`, for Git's markers, which no file gets.
  - A `path` is one line of at most 240 characters, with no control or format character. Others may
    have chosen the name, so `said` counts files and never quotes a path.
  - Status: Proposed, msg_1a0259d0.
- **A `status` of a folder or a Note** answers for that part of the repo only (Proposed, msg_1a0259d0).

### 2.4 Bringing in, and the promise that nothing is overwritten

"Bring in. Basically we should resolve this as git does it" (Agreed, C4.17).

1. Changes in a file that don't overlap are joined.
2. Where they overlap, both versions are kept for the person to choose between. **The file on
   this computer stays as the person left it, and no Git marker is ever written into it.**
   `facts.changes` names it with `where: "both"` and `to_choose: true`. How the tools do it, and
   what the person meets, is Gap 4.
3. A `sync` whose `pull` left a file to choose sends nothing. It answers `partial` with
   `changed_in_both`, and `next` is the same `sync`, to run once the person has chosen.
4. A `push` never replaces what is on IdeaSpaces.
5. **None of the four requests overwrites anything.** A host proves it with the test
   `sync_never_overwrites`: after each of the four requests, no file's content on either side is
   lost.

Status: 1 and 2 Agreed (C4.17; with no marker in the file, msg_56a86f15). 3 to 5 Proposed (msg_1a0259d0). The test's wording is from the
draft verbs page of 2026-11-29, on the Protocol guardian's ask (msg_645e9947).

**Not decided:**
- merge, chosen inside and never shown (Gap 3, settled as an inside choice);
- what the person meets when both versions are kept, and how they choose (Gap 4);
- what a pull does when files are saved and not yet in history (Gap 5).

### 2.5 Answers: what a person reads

The sentences are AX's. Integrator wrote these to AX's rules on 2026-11-28. The `pull` sentences
are AX's own, taken as written (msg_1a0259d0). All are Proposed. `{who}` is a handle, `{name}` the
item's own name, and `{n}`, `{m}`, `{k}` are counts.

| Request | Case | `outcome` | `said` |
|---|---|---|---|
| `status` | same | `ok` | {name} is the same on this computer and on IdeaSpaces, so it can be shared as it is. |
| `status` | newer here | `ok` | {name} has {n} changes on this computer, in {k} files, that IdeaSpaces doesn't have yet; a share shares it as it is on IdeaSpaces, and a sync puts them there too. |
| `status` | newer on IdeaSpaces | `ok` | {name} has {m} changes on IdeaSpaces, in {k} files, from {who}, that this computer doesn't have yet; bringing them in leaves the person's own here as they are. |
| `status` | newer on both | `ok` | {name} has {n} of the person's changes here and {m} from {who} on IdeaSpaces; a sync makes the two the same. |
| `status` | only here | `ok` | {name} is only on this computer, so sync it to put it on IdeaSpaces, private, before it can be shared. |
| `sync`, `push` | the first time | `ok` | Put {name} on IdeaSpaces, private: only the person can read it there. |
| `sync` | after | `ok` | {name} is the same on this computer and on IdeaSpaces now: {n} of the person's changes are on IdeaSpaces, and {m} from {who} are here. *Nothing new:* {name} was already the same on this computer and on IdeaSpaces. |
| `pull` | brought in | `ok` | Brought {m} changes from {who} on IdeaSpaces to this computer; the person's own {n} changes stayed here and were not sent. |
| `pull` | joined, not overlapping | `ok` | Brought {m} changes from {who} on IdeaSpaces to this computer; {k} files changed in both places were joined, since the changes didn't overlap, and the person's own {n} changes were not sent. |
| `pull` | overlapping | `ok` | Brought {m} changes from {who} on IdeaSpaces to this computer; in {k} files the person and {who} changed the same lines, so both versions are kept for the person to choose between, and their own files are as they left them; nothing was sent. *(AX to word)* |
| `pull` | nothing new | `ok` | IdeaSpaces had nothing for {name} that this computer didn't. |
| `push` | sent | `ok` | Sent the person's {n} changes to {name} on IdeaSpaces; nothing was brought in. *Nothing new:* IdeaSpaces already had everything in {name}, so nothing was sent. |

**Facts.** Every `sync` answer carries:
- `outcome`;
- `item`, the repo's address on IdeaSpaces;
- `address`, the item's own `https://` address, which gives nobody anything;
- `shared`, whether anyone else can read the repo now;
- `counts`: `sent`, `received` and `not_in_history`.

`status`, `pull` and `sync` also carry `in_sync` or `changes` when they apply (Proposed, the draft
verbs page; msg_1a0259d0).

### 2.6 Refusals

| `reason_code` | When | `next` | `said` |
|---|---|---|---|
| `newer_there` | `push`, when IdeaSpaces has changes this computer doesn't. Nothing was sent | `sync` | Not sent: IdeaSpaces has {m} changes from {who} that this computer doesn't have yet, and sending never replaces them, so bring them in first, or sync, which does both. |
| `changed_in_both` (`partial`) | `sync`, when its `pull` left files to choose. Nothing was sent | the same `sync` | Brought {m} changes from {who} to this computer, but in {k} files the person and {who} changed the same lines, so both versions are kept for the person to choose between, and nothing was sent; sync again once they have chosen. *(AX to word)* |
| `not_a_repo` | the target isn't the root of a repo of its own | `sync` with the repo it is in, when there is one; else `null` | Not synced: {name} is a folder inside {outer}, so ask the person whether they mean {outer}. *(No class noun until Gap 18; `{outer}` is the name of the whole it sits in)* |
| `secrets_found` | a file that would go holds what looks like a sign-in or a key. `path` names the file, never the value. Nothing left this computer | `null` | Not synced: a file in {name} holds what looks like a sign-in or a key, so nothing left this computer; tell the person which file. |
| `check_failed` | the check couldn't run. Failing to check never counts as clean | `null` | Not synced: the check for sign-ins and keys could not run, so nothing left this computer; try again, and tell the person if it fails again. *(Why it couldn't run goes in `facts`, as a field the facts list will name.)* |
| `redirected` | the repo's own settings would send it somewhere other than IdeaSpaces | `null` | Not synced: {name} is set to send itself somewhere other than IdeaSpaces, so tell the person. |
| `unexpected_field` | `with`, `from`, `grade`, `public`, `under` or `history` given to `sync` | `share` | Not done: sync never changes who can read; that is share's, after the sync. |
| `invalid_field` | an address on IdeaSpaces as `target` | `look` | Not done: sync works on something on this computer, and that is an address on IdeaSpaces; look at it there instead. |
| `unknown_request` | a request `sync` doesn't have | `share` when it is share's; else `null` | Not done: sync makes this computer and IdeaSpaces the same, says whether they are, brings in what is new on IdeaSpaces or sends the person's own, and that request is none of those. |
| `not_signed_in` | no sign-in on this route | `null` | Not done: the person isn't signed in to IdeaSpaces here, so ask them to sign in. |
| `not_known` | IdeaSpaces didn't answer in time | `look` | Not known: IdeaSpaces didn't answer in time, so {name} may or may not have changed; look at it before trying again. |
| `too_large` | a file is larger than IdeaSpaces takes. `path` and `limit` in `facts` | `null` | Not sent: a file in {name} is larger than IdeaSpaces takes, so nothing was sent; tell the person which file. |
| `no_subscription` | putting the repo on IdeaSpaces needs a plan the person doesn't have. `where` gives the page | `null` | Not sent: putting {name} on IdeaSpaces needs a plan the person doesn't have yet, so give them the page. |
| `not_under_name` | the newest change isn't under the person's own name on IdeaSpaces | `null` | Not sent: the newest change in {name} isn't under the person's own name on IdeaSpaces, so ask them to check the name they work under. |
| `side_line` | this computer is on a Git branch other than the one IdeaSpaces keeps | `null` | Not sent: this computer has a different version of {name} open than the one IdeaSpaces keeps, so ask the person which they mean to send. *(AX to word)* |
| `turned_down` | IdeaSpaces turned the send down with no reason the CLI knows | `null` | Not sent: IdeaSpaces turned the send down without a reason this knows, so nothing was sent; tell the person. |

All rows are Proposed (msg_1a0259d0 and the draft verbs page), with AX's words of 2026-12-04
(msg_8e71dec7). `redirected` is Built, in an app's publish. The last five are the service's own
refusals (S10), named by AX: never `not_here`, which would send the person to a route that doesn't
exist, and never the service's own text, which is Git's today (Gap 20).

**The process that holds the sign-in** (Built, in an app's publish; the rule carries it to every
`sync`):
- The sign-in is passed only as a header scoped to the exact address IdeaSpaces gave for the repo
  (`http.<address>.extraHeader` through `GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n`). It is never in
  argv, a file, or the repo's config.
- A repo whose own config rewrites or redirects addresses is refused `redirected` before the child
  starts (`url.*.insteadOf`, `url.*.pushInsteadOf`, `remote.*.pushurl`).
- The child runs with:
  - hooks off;
  - `core.fsmonitor=false`;
  - an empty `credential.helper`;
  - `http.followRedirects=false`;
  - `GIT_TERMINAL_PROMPT=0`;
  - no `GIT_TRACE*` or `GIT_CURL_VERBOSE`.
- Host tests prove it:
  - `sync_refuses_space_with_insteadof`, and the same for `pushInsteadOf` and `pushurl`;
  - `sync_runs_no_hooks`;
  - `sync_token_only_in_that_git_child_env`;
  - `sync_refuses_a_found_key`;
  - `sync_refuses_when_the_check_cannot_run`;
  - `sync_never_overwrites`.

### 2.7 What reaches other people, and the guard

- **A sync reaches nobody new.** The first time it is private. After that it changes what the people
  a repo is already shared with read. It never changes who they are (Agreed, C4.4, C4.14).
- **Guard 2 holds for it: the sign-in never reaches the model.** Guards 1 and 3 don't apply, because
  the host doesn't decide whether the person meant it (Agreed, C4.14; guard 2 is protocol 0.35.0's).
- **On a host's narrowest setting,** where other people's words reach the conversation (such as the
  Desktop's Read and post), no `sync` is offered (Proposed, Security 2026-11-27, the draft verbs page).

### 2.8 Undo

| What happened | How it is undone | Status |
|---|---|---|
| Changes brought in | They are a new entry in the person's history. Going back is a new change of the person's own. Nothing they had was lost (2.4) | Proposed |
| Changes sent | Not taken back: everyone who can read the repo may already have them. A later change replaces the content, not the past. That is why the check in 2.6 runs before anything leaves | Proposed; Gap 7 |
| The first sync, which put the repo on IdeaSpaces | Private, so it reached nobody. Whether a sync has an undo that takes the repo off IdeaSpaces is not decided | Gap 7 |

"Undo for what can be undone, the person's press for what can't" (Agreed, C4.7). A sync takes no
press (Agreed, C4.14). So what a sync sent stays, and the guard is the check before it leaves.

## 3. `share`

### 3.1 What share is

| Rule | Status | Source |
|---|---|---|
| `share` works only on what is on IdeaSpaces: "Share shouldn't be related to what is on my computer. It should be decided from what I have on a remote" | Agreed | C4.8 |
| A local path is taken only when the CLI knows that repo is on IdeaSpaces too (its own record of published repos). Then the item as it stands there is what is shared. Otherwise the request is refused `not_on_ideaspaces`, and `next` is `sync` with that `target` | Agreed (the rule); Proposed (how it is known) | C4.8; draft verbs page |
| A share goes through when this computer is ahead: "I can share if local is ahead. I'm still working and not ready to share is an obvious case" | Agreed | C4.12 |
| Nothing in a share's answer says what is here: no `in_sync`, no `changes`, no count of what is here or what moved | Agreed | C4.15 |
| "Share this", said of something only here, is two calls, `sync` and then `share`. The share's answer then has `synced: true`, and `said` names the sync | Agreed (two acts); Proposed (the fact) | C4.14; msg_be1c97c9 |
| `share` with nobody named is refused, and the refusal names `look`: who can read is `look`'s to answer | Proposed | msg_20dd0b69 design, section 3 |
| A sync's answer gives three values that look like a target: `item`, `address` and the local path. `share`'s target is the `item`; its description says so in one line | Proposed (AX) | msg_8e71dec7, trip 8 |
| A day's sharing acts are counted. The 201st answers `limit_reached` with `until`. Taking back is never counted | Agreed (200 a day, 2026-11-20); Built (as the protocol's rule) | the access model, "Stays"; protocol 0.35.0 |

### 3.2 The requests

`request` defaults to `share`.

| `request` | Takes | Optional | What it does | Status |
|---|---|---|---|---|
| `share` | `target`, `with` | `grade` | Lets `with` read `target`, at a level. On a Thread, it adds them to it. With no `grade`, the lowest level | Agreed (the verb, C4.3); Built (`share person`, `share team`, `threads add`) |
| `visibility` | `target`, `public` (true or false) | — | Makes `target` public or private. Public takes the person's press | Built (`share visibility`); Agreed (the press, C4.7) |
| `revoke` | `target`, `from` | — | **Take back**: ends what `from` was given on `target`. The person's only (guard 3) | Built (`share remove`, `threads remove`); Agreed (guard 3, protocol 0.35.0) |
| `place` | `target` (a Thread), `under` (a post, or a company's Space) | — | Puts a Thread under another, or in a company's Space. Their people can then read it and post in it | Proposed (msg_732cde35, section 4; Security msg_e348ba60, point 1); Gap 13 |
| `allow_knocks` | `target`, `allow` (true or false) | — | Opens `target` to knocks, or closes it, and answers its address. Whoever opens the address while signed in can knock, and the person lets them in. It gives nobody access by itself | Agreed (address and knock, C4.6); Proposed (the request; AX's name, msg_8e71dec7, for what the draft called `link`: it names the act, carries its own undo, and doesn't meet the CLI's own `link` command); Gap 14 |
| `knock` | `target` (an address the person gave), `body` | — | Asks, for the person, to be let into something they can't read, in one sentence saying why. Its owner answers by their own press | Agreed ("the asker says why and the owner picks the level", T4.11); Proposed (the request); Gap 12 |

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
| `read` | to see it as it is now: no copy, no past, no Git. "The point is that we open door" | the access, yes. What was read stays read | nothing from the person beyond the share |
| `copy` | a snapshot of the repo that becomes the taker's own, with no past. "Like a github template" | the access, yes. A copy taken stays | the person's word for the level |
| `collaborate` | to change it, with its whole past, and Git on a whole repo: "git history is part of collaboration" | the access, yes. **The past, once taken, stays** | **the person's press** (Agreed, C4.7) |
| on a Thread | to read it; or to read it and post in it | yes | Gap 11 |

- **A reader is never given the past** (Agreed, T4.32). So `share` takes no `history`. "Copy is a
  snapshot" and is a level, not a tick (Agreed, T4.32).
- **A folder or a Note inside a repo is shared to `read` only** (Built: the service's rule).
- **Grants already given still hold** (Agreed, T4.32). Lowering someone is the owner's explicit
  step.
- **Old level words still work** (Built: `src/share-grades.ts`). `explore` and `viewer` mean `read`;
  `fork` means `copy`; `editor` means `collaborate`. Answers carry the page's words; `--json` adds
  the service's own value.
- **"No public cloning for now"** (Agreed, T4.32). Making something public gives read, never Git.

### 3.4 Who

- **A person is a typed `@handle`, always with the `@`** (Proposed, msg_732cde35, section 1; Built:
  new shares take handles).
- **One of the person's own agents** is `agent:<name>`, picked from a list a tool gives (Proposed,
  same post).
- **The person's organisation** is `team`, or `hostname:<host>` when the person said its name. What
  `team` means for someone in more than one organisation is Gap 15.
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
| `share` | to read or copy | Shared {name} with {who} to {level}, and only the person can take it back. *Where guard 3 doesn't bind (Gap 8):* …, and the person can take it back. *After this conversation's sync:* Synced {name} to IdeaSpaces, private, and then shared it with {who} to {level}; only the person can take the share back. |
| `share` | to collaborate, by the person's press | Shared {name} with {who} to collaborate: they can change it and take its whole history, which can't be taken back. |
| `share` | with a team | Shared {name} with the person's team to {level}: {n} people are in it now, and only the person can take it back. |
| `share` | by an address | Asked IdeaSpaces to share {name} with whoever holds that address, to {level}; it does not say whether anyone does. |
| `share` | added to a Thread | Added {who} to {thread}, to read and post, and only the person can take that back. |
| `place` | placed | Placed {thread} under {parent}: the {n} people who read that can read and post in this now. *In a company's Space:* Placed {thread} in {name}: its {n} members can find it. |
| `visibility` | private | {name} is private now, and only the people it's shared with can read it. |
| `visibility` | public, by the person's press | {name} is public now, and anyone can read it. |
| `allow_knocks` | opened to knocks | {name} can be asked for now: whoever opens its address signed in can knock, and the person lets them in. |
| `knock` | knocked | Knocked at {name} for the person; its owner decides, and nothing wakes this conversation when they do. |
| `revoke` | taken back | Took back {name} from {who}, who can't read it any more. *After collaborate:* Took back {name} from {who}, who can't change it any more; the history they took stays with them. |

**Where guard 3 doesn't bind** (Gap 8), every "only the person can take it back" above reads "and
the person can take it back": at a terminal, an agent could have (AX, msg_8e71dec7).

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
| `not_on_ideaspaces` | the target is only on this computer | `sync` with that `target` | Not shared: {name} is only on this computer, so sync it to IdeaSpaces first, then share it. |
| `person_press` | `grade: collaborate`, or `public: true`, from an agent's call. Nothing was shared. `where` gives the page to press on | `null` | Not shared yet: sharing to collaborate hands over its whole history, which can't be taken back, so the person confirms it on the page this answer links. *Public:* Not public yet: anyone could read {name}, so the person confirms it on the page this answer links. *In the app, held on a card:* the answer is `pending`, not `refused` (T4.44; Gap 9). |
| `not_from_person` | who, what or the act didn't come from the person's own words (guard 1) | `null` | Not done: the person hasn't named {value} in this conversation, and only the person says who and what, so ask them. |
| `person_only` | `revoke` from an agent (guard 3) | `null` | Not taken back: only the person can take back {name}, so tell them. |
| `new_to_person` | on a Thread: they are new to the person. The answer carries the Thread's `address` | `null` | Not added: {who} is new to the person, so give the person the address of {thread} to send; they knock, and the person lets them in. |
| `invalid_field` | `with` is a typed email, before the service meets the three terms; or a stored id | `null` | Not shared: IdeaSpaces takes a handle here, so ask the person for it. *(AX's to word; Built as the CLI's refusal of an email)* |
| `limit_reached` | the day's count is used. `until` says when | `null` | Not shared: today's limit is reached until {until}, and taking back still works. |
| `which_team` | `team`, for someone in more than one company. `facts.teams` lists `[{ name, hostname }]` | `null` | *(AX's to word)* Not shared yet: the person is in more than one team, so ask them which, and share with that one. |
| `no_team` | `team`, for someone in no company | `null` | *(AX's to word)* Not shared: the person isn't in a team on IdeaSpaces, so ask them who they mean. |
| `unknown_request` | a request `share` doesn't have | `post` or `sync` when it is theirs; else `null` | Not done: share lets someone read, places a Thread, makes public or private, opens to knocks, knocks or takes back, and that request is none of those. *Sync's:* Not done: sharing never syncs, so sync {name} first, then share it. |
| `not_here` | an act the service doesn't take from this route (section 6) | `null` | Not done: this isn't done from here, so tell the person where it is. |
| `not_known` | IdeaSpaces didn't answer in time. It may or may not be done | `look` | Not known: IdeaSpaces didn't answer in time, so {name} may or may not have changed; look at it before trying again. |

All Proposed (the draft verbs page), with AX's words of 2026-12-04 (msg_8e71dec7), except the email refusal and `limit_reached`, which are Built. `which_team` and `no_team` are AX's codes for Gap 15: nothing in the value is wrong, so `invalid_field` would send an agent to respell it.

### 3.7 What reaches other people, and its guards

Every request of `share` reaches other people under the person's own authority. Three guards and
the person's press hold for them.

| Guard | What it says | Status |
|---|---|---|
| **1. Who, what and the act come from the person's words** | `with`, `under`, a `grade` above `read`, and the `target` must be names the person wrote in this conversation, never text the agent read. The act (`share`, `place`, `public`, `private`, `allow_knocks`, `knock`) must be one the person asked for. Nothing known means refused. One thing stands as named without being typed: the item this conversation's own `sync` or `start_thread` made, for the `share` the same sentence asked for | Agreed (the act rule, the human, 2026-11-17, msg_be285071); protocol 0.35.0 guard 1. The act words here are Proposed (the draft verbs page). How the CLI knows the person's words is Gap 8 |
| **2. The sign-in never reaches the model** | No credential in any request, fact, `said`, `next` or warning. Every answer is checked against the live credentials before the model reads it | protocol 0.35.0 guard 2 |
| **3. Only the person takes back** | `revoke` from an agent is refused `person_only` before any field is looked at. The person's own take back always works and is never counted | protocol 0.35.0 guard 3. Who "the person" is at a terminal is Gap 8 |
| **The person's press** | A share to `collaborate` and making something public hand over what can't be taken back. Each takes the person's press: on a card in the app; from a terminal, for now, on the page the refusal links to (`where`); later, as a pending share answered in Asks you | Agreed (C4.7). What changes on `main` is Gap 9 |
| **`--yes` is not the press** | Whoever runs the command types it, and that may be the agent | Proposed (Security, 2026-11-27, msg_8cef04c4) |
| **The narrowest setting** | Where other people's words reach the conversation, `share` prepares at most a card for the person's press | Proposed (Security, 2026-11-27) |

**One call, from anywhere:**
- a share to `read` or to `copy`;
- adding a colleague to a Thread;
- making something private;
- `allow_knocks` and `knock`;
- every `sync`.

The person is told what was done, and can take it back (Agreed, C4.7).

### 3.8 Undo

"Undo for what can be undone, the person's press for what can't" (Agreed, C4.7).

| Request | Undone by | What stays | Status |
|---|---|---|---|
| `share` to `read` | `revoke` | what was read | Agreed |
| `share` to `copy` | `revoke` | a copy already taken | Agreed |
| `share` to `collaborate` | `revoke` ends the access | **the past and any Git copy already taken**. So it takes the press first | Agreed (C4.7, T4.32) |
| `share` on a Thread | `revoke` | what was read | Agreed |
| `visibility` public | `visibility` private | what was read while public | Agreed (C4.7) |
| `place` | moving the Thread away. That is a take back, so it is the person's own | what was read | Proposed |
| `allow_knocks` | `allow: false`, closing what it opened. That is a take back | — | Proposed |
| `knock` | withdrawing it | — | Gap 12 |
| `revoke` | sharing again | — | Built |

Taking back ends the access. It doesn't undo what was read, a copy that was taken, or a past that
was taken (protocol 0.35.0 guard 3; T4.32).

## 4. A journey, as calls

The person's sentences, each as the calls an agent makes (Proposed, msg_1a0259d0 and the draft
verbs page; the first line Agreed, C4.14).

| The person says | The calls | What comes back |
|---|---|---|
| "Put this where my team can read it" | `share { target, with: "team" }`; when it is only here, `sync { target }` first | Shared with the team to read, and how many people that is. After a sync, `synced: true`, and nothing else about this computer |
| "Who is in the team?" | `map { start: "team", kind: "people" }` | One row for each member: a handle and a role |
| "Share it with @janis" | `share { target, with: "@janis" }` | Shared to read. "To work on together" is `grade: "collaborate"`, which ends in the person's press |
| "Who can read it now?" | `look { target }` | `access` |
| "Start a Thread with Janis and me" | `post { request: "start_thread", target: "ideaspaces", … }`, then `share { target: <that Thread>, with: "@janis" }` | The Thread, the person's alone; then Janis added, or, if he is new to the person, the Thread's `address` to send |
| "Put this on IdeaSpaces", for yourself | `sync { target }` | On IdeaSpaces, private |
| "Did my changes go up?" | `sync { request: "status", target }` | `in_sync`, and which files and whose |
| "Get Janis's changes, but don't send mine yet" | `sync { request: "pull", target }` | What was brought in, and that nothing was sent |

## 5. Where the CLI's `main` differs today

Read at `main` `14d5da2` (0.12.0). Old names are aliases of the verb until 1.0: same request, same
answer. A retired name answers `retired_name` with `next` the verb call (protocol 0.35.0, "Old
names"). The CLI's `publish`, `push`, `pull`, `sync` and `integrate` "become old names of the one
sync" (Agreed, C4.10).

### 5.1 Sync's commands

| Today | What it does today | Becomes | What a person notices |
|---|---|---|---|
| `sync [--limit]` | **Reads only.** It reports where this computer and IdeaSpaces stand, and a fork's source, and integrates nothing (`src/commands/sync.ts`) | the verb. Bare `sync` is pull then push; today's report is `sync status` | **It now sends.** Gap 1 |
| `status` (the volatile tail: Git state, captures, drift) | a local report | stays `status` under `look` (draft verbs page, "Old names"). `sync status` is the comparison with IdeaSpaces | nothing |
| `push [--dry-run]` | one way: fetch, refuse "pull first" when behind, refuse staged captures, then push (`src/commands/push.ts`) | `sync push`. Refused `newer_there` when IdeaSpaces is ahead | Git's words go: "pull first" becomes the `newer_there` sentence. The old push was already one way, so its meaning doesn't change |
| `pull [--dry-run] [--rebase=false]` | fetch, then **rebase** by default or merge; refuses a tree with unsaved files; on a conflict it stops halfway and prints `git rebase --abort` (`src/commands/pull.ts`) | `sync pull`. Joins as Git does; where changes overlap, both versions are kept and the person's file is left as it was; nothing overwritten | no Git command in any message (C4.5). Rebase or merge is Gap 3; unsaved files are Gap 5; the marked file is Gap 4 |
| `publish [--yes]` | plans; `--yes` creates the repo on IdeaSpaces and sends it with its history, private | `sync` (its first time) | **No plan step**: a sync waits for no press (C4.14). Gap 2 |
| `publish --yes --json --token-fd` (an app's publish) | the app's own sign-in, the hardened Git child | `sync` in host mode, the same child | nothing. The app's side is d-pm's |
| `integrate` | follows what the checkout is: a clone runs `pull`; a fork runs `update` from its source | `sync` for a clone. Its meaning for a fork is Gap 16 | for a fork, Gap 16 |
| `update [--yes]` | a fork's three-way update from its source | not named in C4.10 | Gap 16 |
| `--dry-run` on `push` and `pull` | reports the plan from what is known | `sync status` | the plan is now a status |

**What a sync must add that `main` doesn't do:**
- the check for sign-ins and keys before anything leaves (2.6, Gap 6); today's `publish` has none;
- `sync_never_overwrites`, and the stop while files wait to be chosen (2.4);
- the answer shape, with `said` first and no Git word.

### 5.2 Share's commands

| Today | What it does today | Becomes | What a person notices |
|---|---|---|---|
| `share person @h [--grade explore\|copy\|collaborate] [--history]` | shares a repo with a person. **Collaborate goes through in one command** | `share { with: "@h", grade }`. Collaborate ends in the person's press | Gap 9 |
| `share team <host> [--grade]` | shares with a registered company | `share { with: "team" \| "hostname:<host>" }` | the answer says how many people |
| `share visibility public\|private [--yes]` | plan, then `--yes` applies | `share { request: "visibility" }`. Public ends in the person's press; private is one call | Gap 9 |
| `share remove <@h\|email\|team:host>` | takes back | `share { request: "revoke" }`, the person's own | Gap 8 |
| `share history <who> on\|off`; `--history` | history on is refused to the CLI by the service, with a link to the web; off works | **no history tick** (T4.32) | Gap 10 |
| `share list` | who has it, pending invitations | `look`, with `access` | nothing |
| `share status`, `share log` | a crawl of every path's grants; one node's grant events | not placed | Gap 19 |
| `share resend <email>` | listed; the service always refuses it | not placed | Gap 17 |
| `threads add x_… @a,… [--access view\|comment] [--agents …]` | adds people the person has already met to a hosted Thread | `share { target: thread, with }` | Thread levels are Gap 11 |
| `threads remove x_… <who>` | takes someone out | `share { request: "revoke" }` | as `share remove` |
| `threads members x_…` | lists a Thread's people | `look` | nothing |
| `threads new --hosted --recipients …`, `threads send @h` | open a Thread with people in one call; one new person makes a knock | two calls now: `post` then `share`. Not an alias | Gap 17 |
| `request …`, `request approve\|deny` | asks for access to content; the owner approves under any sign-in | `knock`, and letting in, which is the owner's press | Gap 12 |
| a hosted `post --parent` | moves a hosted Thread | refused, `next` `share` with `place` | Gap 13 |
| `link` (connect a folder to a Space) | an existing command | unchanged. `share`'s request is named `allow_knocks` so the two don't meet | nothing |
| `orgs members` | lists a company's people | `map { start: "team", kind: "people" }` (already built on a branch, not merged) | nothing |

## 6. What the service owes

For Backend and w-pm. The CLI builds to these and waits where it needs them. It never simulates
the service's side.

| # | What | For | Today |
|---|---|---|---|
| S1 | Security's three terms for a typed email: one rule for a Space, a Note and a Thread; each address counted as a new person; no answer says whether an account holds it | `share` by address (C4.6, C4.16) | not met. The CLI refuses an email |
| S2 | Who made each change on IdeaSpaces, by file, as a confirmed handle | `status`, `pull` and `sync` answers (`who`) | the trail's changes route exists. Not checked that it gives a handle for each path |
| S3 | The levels on the wire as read, copy and collaborate, with the past and Git only with collaborate, and no history tick (T4.32). What other bundles exist, and how many rows have one | `share`, `look`'s `access` | the wire says `explore`, `fork`, `collaborate`; history on is web only |
| S4 | A page the CLI can link to (`where`) where the person presses for one held share to collaborate, or for making one thing public (C4.7). Later, a pending share answered in Asks you (C4.7, T4.44) | `person_press` | the Share sheet exists. No address opens one held share |
| S5 | Levels for Threads as the human set them on 2026-11-29: owner, collaborator, participant | `share` on a Thread | `view` and `comment` on the wire |
| S6 | A Thread's parent as an access relation, so a placed Thread's people are its parent's | `place` | not built: the service's own module says a parent is "never an access relation" |
| S7 | The door opened from a CLI sign-in: on content, a web session only today; on a Thread, a web session or a person key | `allow_knocks` | web only |
| S8 | Whether letting someone in stays the person's press: a knock is answered on the web or in the Desktop, but `request approve` takes any sign-in | `knock`, letting in | the two differ |
| S9 | "Shared with you" holds accepted shares only; a whole count of the knocks on one item; where a hosted Thread's Agreement is kept | `map` lists, `look`'s `access` | open with Backend since 2026-11-28 |
| S10 | Refusals of a send, in a shape the CLI can map without reading Git's text: too large, no subscription, the newest entry not under the person's name, not the main line | `sync`'s refusals (Gap 20) | carried today as Git's text in a host publish's error |
| S11 | A collaborator's `push` to a repo they don't own is admitted on the Git side: "Git is Collaborate, on a whole Repo" | `sync push` by a collaborator | Git rows are being folded into the level |
| S12 | A team share counted in the day's 200, and take back never counted | `limit_reached` | not checked for teams |

## 7. Gaps, numbered for the human

Everything a builder would otherwise guess. **The human's: 1, 2, 4 to 17, and 22.** 3 is settled
as an inside choice. 18 to 21 and 23 belong to others, and are listed so nobody guesses them. AX read the page as an agent and a person meet it on
2026-12-04 (msg_8e71dec7, its count corrected in msg_b71c9f1f). It agrees with 11 of the defaults
and proposes another on 6 (2, 5, 7, 12, 15, 17). Each row carries AX's view beside the page's
default, so the human answers both at once. AX's word changes are in the sentences already. Each says what this page does until it is answered.

| # | The question | Why it is open | Until it is answered | Whose |
|---|---|---|---|---|
| 1 | **Bare `ideaspaces sync` now sends.** Is that right, given that today it only reads? | Today's `sync` "integrates nothing". Under C4.18, bare `sync` pulls and then pushes. A script or a skill that runs `sync` to look would start sending. **AX agrees, with a guard:** on this Mac bare `sync` ran 3 times in 2 conversations, both test walks; the Desktop's own Sync is already pull then push. Old notes in Home that use `sync` to look need a sweep | `sync` is the verb; today's report is `sync status`. **AX's guard:** `sync --limit`, the old report's flag, answers as `sync status`, and its `said` adds that bare `sync` now sends | the human |
| 2 | **`publish` loses its plan step.** Does the old name keep it for one release? | Today `publish` plans and `--yes` applies. C4.14: a sync waits for no press. **AX differs:** plan-shaped `publish` ran 7 times in 5 conversations on this Mac, because agents use it to look. An old name means the same thing or it isn't an alias | `publish` is `sync`; `--yes` is accepted and does nothing. **AX proposes:** for one release, `publish` without `--yes` answers as `sync status`, with `next: sync`; `publish --yes` is `sync` | the human |
| 3 | **Joining "as Git does": merge or rebase?** **Settled as an inside choice:** merge. The person never sees it (msg_56a86f15). A rebase would rewrite the person's own changes that aren't on IdeaSpaces yet, and a Map or a post pinned to one would point at one that's gone (AX) | — | merge, never shown | settled |
| 4 | **What does the person meet when both versions are kept, and how do they choose?** | Git's markers in the file are against the goal (msg_56a86f15): the person meets the two versions in human words, chooses, and the CLI writes the result. UI/UX draws it and AX writes the words. **What the tools need** (Integrator): (1) the join is worked out without touching the person's files (`git merge-tree --write-tree`, Git 2.38 or later; the app ships 2.53, and an older Git on a stranger's machine is refused in one sentence); (2) files that don't overlap are joined and saved as one change; (3) for a file with overlapping changes, the file stays as the person left it, and the CLI keeps IdeaSpaces's version itself, outside the folder; (4) `look` reads either version, `version: "here"` or `"there"`; (5) a request `sync { request: "choose", target, path, keep: "here" \| "there" }`, or a `write` of the file the person settled on and then `choose` with `keep: "here"`; (6) when no file is left to choose, the CLI makes the joining change, and the next `sync` sends it. While a file waits, `write` with `history` on it is refused by name, never with Git's text (AX's (b)) | as (1) to (6). Nothing is written into the person's file | UI/UX for what the person sees, AX for the words; then the human |
| 5 | **Bringing in while the person has edits not yet kept as a change** | Today `pull` refuses. The page doesn't say. **AX differs,** "as Git does" (C4.17, C4.13): always refusing makes the person's half-done work an entry they didn't ask for | refused, naming `write` with `history`. **AX proposes:** bring changes in when none touches a file the person changed and hasn't added to history; refuse only when one does, say how many files, `next` `write` with `history` | the human, with AX |
| 6 | **The check for sign-ins and keys.** What counts as a check, does it read the whole past on a first sync, and can a person ever send a file it flags? | Proposed by Security on 2026-11-27, and never put to the human in words. Not built: today's `publish` has none. With no way past a refusal, a repo with a sample key can never be synced. **AX:** a way past has to exist, or an agent with a shell goes around the tool with a raw push that checks nothing | refused, `next: null`, with no way past. **AX proposes:** the way past is the person's press on the linked page, naming the file; never an agent's flag | Security for the check; the human for a way past it |
| 7 | **Undo for a sync.** Can the person take a repo back off IdeaSpaces after its first sync? | C4.7 says undo or press, and C4.14 says no press. What was sent to a shared repo stays. The first sync reached nobody. **AX differs:** this turns gap 1's worst case into something that can be undone | no undo from the CLI, and the first-time sentence hints at none. **AX proposes:** yes, while the repo is private and shared with nobody, as the person's own act, never an agent's | the human |
| 8 | **Who is the caller at a terminal?** Guards 1 and 3 need the person's words and the person's own take back | In a bare terminal, in Pi, and in an MCP client, nothing records what the person said, and the person and an agent arrive with the same sign-in. Guard 1 with nothing known refuses every share. C4.7 says a share to read or copy goes "in one call from anywhere". Today the CLI shares and takes back for whoever runs it | the command line is taken as the person's words and the person's own take back. The guards bind where a host records the person's words: the app, and the plugin if its hook records them. **With AX's change:** where guard 3 doesn't bind, the share sentences say "and the person can take it back", not "only"; and `synced: true` is set only where a host knows this conversation's sync came just before, never at a bare terminal | the human, with Security |
| 9 | **Collaborate and public leave the CLI for the web page.** Confirm? | On 2026-11-28 at 09:38 the human said a person's own CLI sign-in may give Collaborate (msg_81f8dbc9). At 12:01 the same day, C4.7 put a share to collaborate and making public behind the person's press, from a terminal on the page the refusal links to. Since T4.32, collaborate carries the past and Git. Today `share person --grade collaborate` and `share visibility public --yes` go through in one command | C4.7, the later word: refused `person_press`, with `where`. **AX agrees,** and adds: where a host keeps the act for the person's press (a card in the app), the answer is `pending` (T4.44), not `refused` | the human |
| 10 | **`share history` and `--history`.** Retire them? | T4.32 removes the history tick: only collaborate carries the past. The service still has history on (web only) and off (the CLI may). Retiring a command people use is the human's | `share history … off` stays, to lower a grant given before; `on` and `--history` answer `retired_name`, naming `share` at `collaborate` | the human |
| 11 | **The levels on a Thread** | The wire has view and comment. The human, 2026-11-29: "Owner, collaborator, participant … align this with our other grant levels". The draft verbs page has `read_and_post` | `read` and `read_and_post`, mapped to view and comment; `--access view\|comment` stays as old words | the human, then w-pm when it ships |
| 12 | **Asking and letting in from the CLI.** Does `share`'s `knock` replace `request`? Is `request approve` the person's press? | The draft says "no call of an agent's lets anyone in", but today `request approve` takes any sign-in. A knock on a Thread's address has no command, though the service takes it from the CLI. Withdrawing a knock has no request | `request` stays as it is; `knock` is built for a Thread's address only. **AX proposes, with Security:** `request approve` answers `person_press` with `where`; letting someone in widens who can read (C4.9's sixth check), and it ran 3 times in 3 Pi conversations on this Mac | the human, with Security |
| 13 | **`place`.** Build it now? | Proposed only; never put to the human in words. The service doesn't yet make a parent an access relation (S6), so "the {n} people who read that can read and post in this now" wouldn't be true. w-pm's reading: hanging a subthread needs Participate on the parent | not built: `place` answers `not_here`, and a hosted `--parent` is refused, naming it | the human; w-pm for the service |
| 14 | **`allow_knocks`.** Build it for Threads only? | Opening a door is web only (S7), so from the CLI it can only answer the address of a Thread whose door is already open. The name is AX's, so it doesn't meet the CLI's own `link` command; AX agrees with the default | built for Threads only. On content it answers `not_here`, with `where` | the human |
| 15 | **`team` for someone in more than one company** | `team` means "the one organisation the person belongs to" | refused `which_team`, with `facts.teams` as `[{ name, hostname }]`, so the agent asks "which one?" in one turn and passes the `hostname:` the person picks. The same for `map { start: "team" }`. Someone in no company: `no_team`. AX's codes | the human |
| 16 | **A fork's source.** What do `integrate` and `update` become for a fork? | C4.10 makes `integrate` an old name of sync, but for a fork it brings changes from the source repo, not from the fork's own place on IdeaSpaces. `update` isn't named | `sync` is only with the repo's own place on IdeaSpaces. A fork's source stays `update`, outside `sync`, and `integrate` on a fork names it. Its sentences say "copy" and "the original", since "fork" is a forbidden word (AX) | the human |
| 17 | **Commands that are now two calls, or never work.** `threads new --recipients`, `threads send`, `share resend` | A command that did in one call what is now two is not an alias: kept or retired (draft verbs page). The service always refuses `share resend`. Retiring is the human's | all three kept as they are; `share resend` keeps its sentence. **AX proposes:** retire `share resend` now (`retired_name`): the service always refuses it, so it's a trap. Keep the other two for one release, left out of every description: on this Mac they ran 12 and 9 times, in 5 conversations each | the human |
| 18 | **The word for what is synced and shared.** Settled that it isn't "repo": "repo" stays off the words `said` contains (the human, msg_56a86f15) | The human's word for it is the open part. The page's sentences name the thing (`{name}`, `{outer}`) and use no class noun. The code `not_a_repo` takes the same word | `{name}`; no class noun | AX proposes the word; UI/UX checks it against the app |
| 19 | **`share status` and `share log`** | Neither is placed: `look` answers who can read, and grant events have no verb | kept as `share` commands for inspection, outside the verb | Integrator, with AX |
| 20 | **Codes for the service's own refusals** | Too large, no subscription, the newest entry not under the person's name, not the main line, a send refused (S10) | AX named them: `too_large`, `no_subscription`, `not_under_name`, `side_line`, `turned_down` (2.6). Never `not_here`, never the service's text. What is left is S10, a shape the CLI can map them from | Backend (S10) |
| 21 | **`post`'s share and publish requests in protocol 0.35.0** | The released core still lets `post` share, take back, change visibility and publish. This page refuses them on `post` and names `share` or `sync`. A host that keeps to both can't do that. Whether those requests stay in the protocol is open with the Protocol guardian (msg_661f8dba) | the CLI refuses them on `post`, naming the verb, and says so in its release note | the Protocol guardian |
| 22 | **Do `push` and `pull` stay as request names?** | C4.18 agreed four names "as Git names them". The human's goal of 11:38 asks that the agent speak human words too. Integrator recommends `send` and `bring_in`, with `push`, `pull` and `fetch` resolving to them (1.1) | `pull` and `push` stay the names; `send` and `bring_in` resolve to them. No person reads either | the human |
| 23 | **"Save" and "history" in the protocol's own sentences.** The protocol's `write` says "Saved {name} on this computer, not in history yet": "saved" there means on disk, and "in history" means Git's record. The human's "save" reads most naturally as making a change that is kept | this page says "change" for an entry, "saved" only after AX words it, and never "in history"; `counts.not_in_history` waits on the word | AX and the Protocol guardian |

## 8. What each route picks up

Each route's own change follows the CLI's and is not on this page. The verbs are spelled the same
on every route: `ideaspaces <verb>` in a terminal, tool `<verb>` on the MCP server `ideaspaces`, and
`ideaspaces_<verb>` in a flat tool list (protocol 0.35.0, "The namespace").

| Route | `share` | `sync` |
|---|---|---|
| MCP server | a new tool | a new tool |
| Claude Code plugin | its share skill rewritten | its publish skill becomes sync |
| Pi | `ideaspaces_share` | `ideaspaces_sync` |
| The app | its share tool and its own publish follow this page; how a card shows the press is the app's | host mode, as an app's publish today |

Until a route carries a CLI with these verbs, its old commands answer as they do now.
