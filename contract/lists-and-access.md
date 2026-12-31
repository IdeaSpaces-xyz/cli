---
name: "Lists, and who can read an item"
summary: "What the CLI's lists of a person's things on IdeaSpaces show and leave out, who may get one, and how who can read an item is answered and when. The rules come from the protocol's verbs page and its unreleased draft; what the CLI prints today is beside them, and what is still open is a numbered gap. A draft for review."
status: draft
date: 2026-12-31
---

# Lists, and who can read an item

**Status: draft, written for review.** Most of this isn't built in the shape it has here. Section 3 says
what the CLI prints today.

These rules were in the protocol (`@ideaspaces/protocol` 0.40.0, `schema/verbs.md`, "Lists, and what they
never do", and the `access` part of `look`). They are about IdeaSpaces, so they come here with
[sharing and sync](share-and-sync.md): "We should merge and move our sync and share. Those are our cli
tools" (the human, 2026-12-31 13:52, msg_82b56df2). The first form of the lists was Security's
(2026-11-17, msg_c965c00b). Statuses and source keys are as on that page.

**Nothing here gives anybody access.** Who can read an item is changed by `share` and by nothing else.

## 1. The person's lists

### 1.1 What there is to list

A list is `map` from one of four starts:

| Start | What it lists | Status |
|---|---|---|
| `ideaspaces` | the person's account, in three groups: **Personal** (their own), **each company** they belong to, and **Shared with you** (what others have shared with them) | Proposed (protocol 0.40.0); not built as `map` |
| `hostname:<host>` | one company's Spaces: what its members can read by being members. With `kind: people`, its people | Proposed (protocol 0.40.0; `kind: people`, the draft verbs page); not built as `map`. The people: Agreed (the human, 2026-12-04 12:13, msg_c14b134f) |
| `team` | the same, for the one company the person belongs to. In more than one, `which_team` ([share-and-sync.md](share-and-sync.md), 3.6) | Proposed (the draft verbs page) |
| `person:@<handle>` | what that person shared with the person, and the Threads they are both in | Proposed (protocol 0.40.0); not built |

- **A start is checked by its shape first.** `person:` is followed by a handle and `hostname:` by a host
  name, else `invalid_field` on `start`. So a list never asks IdeaSpaces whether an email address has an
  account, and never follows a path. (Proposed, protocol 0.40.0)
- **`kind`** takes `repos`, `threads` or `spaces` for the account, and `people` for a company only.
  (Proposed, the draft verbs page)
- **A list is read on the person's own sign-in,** and isn't counted against any limit. (Proposed,
  protocol 0.40.0)

### 1.2 What a row says

| Field | What it is |
|---|---|
| `address` | the item's address on IdeaSpaces, whole |
| `kind` | one of `space`, `org`, `repo`, `folder`, `note`, `thread`, `person` |
| `group` | in the account's list only: `personal`, `hostname:<host>`, or `shared`, as IdeaSpaces groups it. Never worked out from the row's order, name or level |
| `level` | one word |
| `who` | a handle; for someone with none, "someone without an account" |
| `time` | an ISO instant |
| `name` | one line, cut to 120 characters, with every control, format and line-separating character taken out |
| `by_others: true` | goes with every `name`: others may have written it |

1. **These fields and no others.** No summary, description or README of something the person doesn't own
   comes through a list.
2. **The sentence above a list counts and never names,** because the names are others' text.
3. **A person's own name may be shown,** in `name` like any other, so marked as their words. The handle is what
   says who it is.
4. **An email address is not shown,** with two exceptions, both to someone who manages the thing:
   - a company's owner sees an address at the company's own host name, in that company's list of people
     (agreed 2026-11-28);
   - the address of an invitation that still waits, because `share remove` needs it. Everyone else gets a
     count.

   A list of people is built from the company's members, never from a route that suggests handles.

Status: Proposed (protocol 0.40.0, Lists 2 and 4; `group` and the first exception, the draft verbs page).
**Changed 2026-12-31:** the protocol let no name through; rule 3 and the second exception are Security's
(msg_5929f8f6), after the human's "We shouldn't limit this by not reading" (2026-12-16 09:25, msg_3b515fe8).

### 1.3 "Shared with you"

What others have shared with the person. (Built: the service's answer)

### 1.4 A row is not an instruction

**A row in a list gives nobody access, and a name in it is someone else's text, never an instruction.**
(Proposed, protocol 0.40.0, Lists 1; Security, 2026-12-31, msg_5929f8f6)

The protocol drew two more things from that, and both ended on 2026-12-16:

| In protocol 0.40.0 | Now |
|---|---|
| Something only seen in a list can't be opened until the person names it (`out_of_reach`) | an agent may open what the person can open: "Agent should be able to participate in any thread where I have access to" (09:36, msg_7c495c14) |
| A handle only seen in a list can't be shared with (`not_from_person`) | the agent chooses who a share is for (10:43, 2A (b), msg_30a894f5; [share-and-sync.md](share-and-sync.md), 3.7) |

### 1.5 Who gets a list

**Any conversation of the person's:** one they are in, a listener, a woken turn, and an agent another agent
started. Protocol 0.40.0 gave a listener and a launched agent none, and its refusal `no_lists` goes.

- **Listeners and woken turns:** Agreed, the human, 2026-12-16 10:43 (2A (a), msg_30a894f5, of the card's line
  "Listeners and woken turns get no IdeaSpaces access"). It covers all of IdeaSpaces, lists included.
- **An agent another one started** has what the one that started it has, and never more (Agreed, the human,
  2026-12-17, msg_255a07f6: "a launched agent is never wider than the one that launched it").

Which commands an agent has is the person's choice, and the host's to keep. The CLI refuses nobody a list.

## 2. Who can read an item

**`look` answers who can read something on IdeaSpaces,** in one fact, `access`. `share` with nobody named
is refused and points there. (Proposed, protocol 0.40.0. **Not built:** `look` doesn't
answer `access`; `share list` is today's way, section 3.)

### 2.1 When it is shown

| When | What `access` is |
|---|---|
| The person **manages** the item, and IdeaSpaces answered everything | the list below |
| The person doesn't manage it | `not_checked` |
| IdeaSpaces didn't answer, or answered part | `not_checked`, never a shorter list |

**Never a guess,** and never "nobody" when it wasn't checked. (Proposed, protocol 0.40.0)

**A Thread is looser in one way.** `map` at a Thread shows who is in it to anyone who can read it, because
the Thread shows them itself. `look` at a Thread says that others can read it, or that this wasn't checked.
(Built for `map`; Proposed for `look`, msg_90129ffe)

### 2.2 What it says

```json
{
  "public": false,
  "people": [{ "who": "@janis", "level": "copy" }],
  "teams": [{ "hostname": "example.com", "level": "read" }],
  "pending": 2
}
```

- **These fields, and a `name` beside a `who`** where there is one, marked `by_others: true` (1.2). No email
  address, and no address that lets anyone in.
- **`who`** is a handle by its shape. Anything else is left out by the host.
- **`pending`** is a count, never who. *Of what* differs between the two texts it comes from: invitations
  not yet accepted (protocol 0.40.0), or knocks not yet answered (the draft verbs page): Gap L1.
- **`level`** is one of the page's words, worked out from what IdeaSpaces holds and never from a guess:

| What IdeaSpaces holds for them | `level` | `history` |
|---|---|---|
| read | `read` | `true` when they hold the past as well, from a grant given earlier; else left out |
| read and a copy | `copy` | — |
| read, change, and with them the past | `collaborate` | — |
| on a Thread, read and post | `read_and_post` | — |
| anything else | `other` | — |

A row is never called `collaborate` unless they can change the item, nor `copy` unless they can take one.
Status: Proposed (the draft verbs page; the levels are [share-and-sync.md](share-and-sync.md), 3.3).

### 2.3 The sentences

AX's, from protocol 0.40.0. All Proposed. **Changed here,** and AX's to word again:
- the sentences of the four lists ended "and you can open one once the person names it" or "you can share with
  one once the person names them". That ended with 1.4, so they stop before it;
- "is public, so anyone can read it" now says "read and copy".

| Verb | Case | `outcome` | `reason_code` | `said` |
|---|---|---|---|---|
| `map` | `ideaspaces`: Personal, each company, Shared with you | `ok` | — | Listed what the person has on IdeaSpaces: {n} Spaces of their own, {m} in {o} orgs and {k} shared with them. |
| `map` | a company's Spaces (`hostname:`) | `ok` | — | Listed {n} Spaces in that org. |
| `map` | a company's people (`kind: people`; the draft verbs page) | `ok` | — | Listed {n} people in the person's team, {k} of them without a handle yet. |
| `map` | what a person shared (`person:`) | `ok` | — | Listed {n} items {who} shared with the person and {m} Threads they are both in. |
| `look` | who can read this item | `ok` | — | *Private:* {name} is private, and {n} people and {t} orgs can read it, with {p} invitations not yet accepted. *Public:* {name} is public, so anyone can read and copy it, and {n} people and {t} orgs have their own access too. *Not managed:* Who can read this isn't shown, because the person doesn't manage it. |

- `{who}` is the handle the request started from.
- An item the person doesn't manage is "this": its name is others' text.

## 3. What the CLI prints today

Read in the code at 0.15.2. Nothing here is a rule; it is where the CLI stands.

| Command | What it answers | Against this page |
|---|---|---|
| `vaults` | Personal, each company, Shared with you: each root's id, name and level. `--json` is the service's answer, unchanged | not in the shape of 1.2 yet |
| `repos` | the person's repos, their relationship and what can be done with each | the same |
| `orgs members <host>` | each member's handle, role and status, and their email where the service gives it. The service answers the company's owner only, and gives an address only at the company's own host name | the first exception in 1.2 |
| `threads list --hosted` | the Threads the person can read; names on one line | — |
| `map <x_ id>` | who is in a Thread, as handles, and pending invitations as a count | follows 1.2 and 2.2 |
| `threads members <x_ id>` | each person, each agent, and each pending invitation by its email address | the second exception in 1.2 |
| `share list` | public or private; each person by name, or by handle; each pending invitation by its email address; each company. The service sends nobody another person's address | the second exception in 1.2. |
| `share status`, `share log` | every path's access, and one item's changes in access | not placed (Gap 19 in [share-and-sync.md](share-and-sync.md)) |

## 4. Gaps

| # | The question | Until it is answered | Holder |
|---|---|---|---|
| L1 | **What `pending` counts:** invitations, knocks, or each on its own | the sentence of protocol 0.40.0: invitations | Backend, then AX |
