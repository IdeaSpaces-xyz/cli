---
name: "The words: what the CLI's sentences say, and never say"
summary: "How a sentence for a person or an agent is written, the sentences of map, look, post and write, and the list of words no sentence contains. The list is the CLI's own copy, in src/said-words.ts, and a test holds the two together. The words are AX's."
status: draft
date: 2026-12-31
---

# The words

**The words are AX's.** A person and an agent read the same sentence and understand each other, while what
keeps the history underneath stays inside the tools. An agent copies these sentences into what it tells the
person, so changing one changes behaviour, and a change here is a change to this page.

They were in the protocol (`@ideaspaces/protocol` 0.40.0, `schema/verbs.md`, "The words") and are copied
from there **unchanged, unless a row says otherwise.** The protocol keeps its own copy for now. For the
CLI, this page counts.

| Which sentences | Where |
|---|---|
| `map`, `look`, `post`, `write`, and any verb's refusals | here |
| `share` and `sync` | [share-and-sync.md](share-and-sync.md), 2.5, 2.6, 3.5 and 3.6 |
| lists, and who can read an item | [lists-and-access.md](lists-and-access.md), 2.3 |

## How a sentence is written

- **One sentence, the act first, in the past tense:** "Saved…", "Posted…", "Shared…". A refusal opens with
  what did not happen: "Not saved…", "Not shared…".
- **It says what is not done yet** when the person would want to know: "not in history yet", "not shared
  yet". Those two are the person's whole picture of history: on this computer, in history, shared.
- **A refusal says the next act in the same words as `next`**, so an agent that reads only `said` still
  makes the right call. When `next` is `null`, it says **tell the person** or **ask the person**, and never
  what to run.
- **`{name}`** is the item's own name as the person sees it, never a path the person did not choose.
  **`{thread}`** is a Thread's name, **`{who}`** a handle as IdeaSpaces confirmed it, **`{level}`** the
  level in our own words, **`{until}`** and **`{as_of}`** a time in the person's own zone ("Tue 17 Nov
  15:57"), never an ISO instant. `facts` carries the exact values.
- **`{n}`, `{m}`, `{k}`, `{o}`, `{t}` and `{p}` are counts**, never names: a list's sentence says how many
  and never which, because those names are others' text.
- **"This computer"** is the neutral word; a host that knows the machine may say "this Mac".
- **Text that came from outside,** such as `{value}`, is shown quoted and cut to 60 characters (Security's
  review, 2026-11-17).
- The verbs are words both sides share, so `said` may name them: "look at it again", "post a correction".

## The sentences

| Verb | Case | `outcome` | `reason_code` | `said` |
|---|---|---|---|---|
| `write` | saved, not in history | `ok` | — | Saved {name} on this computer, not in history yet. |
| `write` | saved and in history | `ok` | — | Saved {name} and added it to history, not shared yet. *With `history` only:* Added {n} files to history, not shared yet. |
| `write` | in history, sent or shared | `ok` | — | Saved {name} and added it to history, and everyone who can read this repo has it now. |
| `write` | partial: written, not added to history | `partial` | a local-effects code | Saved {name}, but adding it to history failed; the file is safe as written, so add it to history again. |
| `write` | the target is an entry | `refused` | `keeps_time` | Not saved: {name} is a post, and posts aren't changed, so post a correction to it instead. |
| `write` | changed since read | `refused` | `changed_since_read` | Not saved: {name} changed after you last read it, so look at it again, then write. |
| `write` | no identity | `refused` | `no_identity` | Not added to history: this repo doesn't have the person's name to save it under yet, so tell the person. |
| `write` | an address on IdeaSpaces | `refused` | `local_only` | Not saved: write changes only this computer, and {name} is on IdeaSpaces, so post to it instead. |
| `post` | local entry, in history | `ok` | — | Posted to {thread} and added to history, not shared yet. |
| `post` | local entry, not in history | `ok` | `no_identity` as a warning | Posted to {thread} on this computer, not in history yet: this repo doesn't have the person's name to save it under, so tell the person. |
| `post` | entry on IdeaSpaces | `ok` | — | Posted to {thread} on IdeaSpaces, and everyone in the Thread can read it now. |
| `post` | Thread opened | `ok` | — | Opened the Thread {thread} on this computer, not shared yet. *On IdeaSpaces:* Opened the Thread {thread} on IdeaSpaces with {who}. |
| `post` | unknown request | `refused` | `unknown_request` | Not done: post adds an entry or opens a Thread, and that request is neither. *It is share's:* Not done: that request changes who can read, so use share. *It is sync's:* Not done: that request keeps this computer and IdeaSpaces the same, so use sync. |
| `look`, `map` | at a Map's moment, with changes since | `ok` | — | As of {as_of}, this Map's moment, with {n} changes since. *None since:* As of {as_of}, this Map's moment, and nothing has changed since. |
| `look`, `map` | out of reach | `refused` | `out_of_reach` | Not open to this conversation: {name} isn't something you were given, so ask the person for it. |
| any | a retired name | `refused` | `retired_name` | {old} is retired, so use {verb}, which does the same. |
| any | the request is not the verb's | `refused` | `missing_field`, `unexpected_field`, `invalid_field` | *Missing:* Not done: {verb} needs {field}. *Unexpected:* Not done: {verb} doesn't take {field}. *Invalid:* Not done: {field} isn't a value {verb} takes. |
| any | not a verb | `refused` | `unknown_verb` | Not done: {old} isn't a tool here; the six are map, look, post, write, share and sync. |

**Two rows differ from protocol 0.40.0,** because `share` and `sync` are verbs of their own here. Both are
Proposed, and AX's to change:
- **`unknown_request` on `post`.** The protocol's sentence says that post also shares, takes back, makes
  public or private, and publishes. The one here is from the draft verbs page.
- **`unknown_verb`.** The protocol counts four.

**`out_of_reach` isn't for IdeaSpaces any more:** since 2026-12-16 an agent may open there what the person can
open ([lists-and-access.md](lists-and-access.md), 1.4). The row stays for other uses of `look` and `map`.

**Left out, because they belong elsewhere:**
- the rows of `post` that share, take back, publish or change visibility: they are `share`'s and `sync`'s;
- `not_from_person` and `person_only`. For sharing they went on 2026-12-16. They stay in the protocol for
  `change_context`, which changes a Thread's Agreement and which the CLI doesn't offer.

**What the CLI prints is close to this, not the same.** It says "this Space doesn't have the person's name"
where the page says "this repo", and most refusals add the command that would work. Which wording holds is
AX's (Gap W1).

## Words `said` never contains

They match whole words, in any case, so each form a sentence could use is listed.

```text
git commit commits committed committing uncommitted
push pushes pushed pushing unpushed
pull pulls pulled pulling fetch fetched
merge merged merging rebase rebased
branch branches checkout clone cloned stash diff
staged staging unstaged untracked worktree HEAD
repository repositories remote remotes upstream
sha hash
Vault Vaults
```

- **A run of seven or more hex characters** with both a digit and a letter doesn't belong in a sentence
  either: it is an id.
- **The word for the shared place is Space,** never Vault.
- **Repo is not in the list.** It is the person's word for a folder of Markdown under history.
- **"HEAD" also keeps out the plain word "head"**, since case doesn't count.

**The list in code** is `SAID_FORBIDDEN_WORDS` in `src/said-words.ts`. The CLI uses it where it passes on a
failure's own text: a text with one of these words is replaced by a plain sentence, and the original stays
in `--json` (`plainReason`, `src/local/plain.ts`). It is not run over every sentence the CLI prints: the old
commands (`push`, `pull`, `publish`, `vaults`) say these words until 1.0
([share-and-sync.md](share-and-sync.md), 1.1).

`src/test/said-words.test.ts` checks that:
1. this page and the code hold the same list;
2. it is still the protocol's, for as long as the protocol exports one;
3. nothing in `src/` takes the list from the protocol;
4. no `said` sentence in this folder contains one of the words, with two exceptions it names (Gap W2).

## Gaps

| # | The question | Until it is answered | Holder |
|---|---|---|---|
| W1 | **Which wording holds** where the CLI's sentence and this page differ | both stay | AX |
| W2 | **Two of `sync push`'s sentences hold a word from the list** ([share-and-sync.md](share-and-sync.md), 2.6). `conversation_numbers` says "commits" twice; it is Security's, written for a person who has to choose. `no_identity` names the command, "sync push again" | both stay, and the test names them | AX, with Security for the first |
| W3 | **A longer list.** The draft verbs page also forbids `fork`, `origin`, `detached`, `squash`, `amend`, `revert` and more forms of the words above. `fork` is the CLI's own command | the list as it is in protocol 0.40.0 | AX |
| W4 | **"Repo" and "history".** [share-and-sync.md](share-and-sync.md) keeps "repo" out of every sentence and never says "in history" (7.1 row 18, Gap 23). Protocol 0.40.0 allows both, and the sentences here use them | each page as it is | AX |
