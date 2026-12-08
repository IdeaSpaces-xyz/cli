---
name: "A session, and what it discloses to another agent"
summary: "A page of the CLI's contract (P5), drafted by Integrator for v26 C4, with no code. What a session is in the protocol's shapes, and what another agent may read of it as conversation:<n>, rung by rung: its facts and title, the posts it wrote, its shared closing, its current Map by names (on Security's terms), and never its words. Each term names its source and says Agreed, Proposed or Open. The ground for look conversation:<n> in v27."
status: draft
tags:
  - contract
  - awareness
  - v26
---

# A session, and what it discloses to another agent

**P5. Draft by Integrator, 2026-12-04, moved here unchanged in substance from the Awareness assembly's notes, where it was read first; d-pm holds it.** Sources are cited by post id, as the [index](README.md) says. A page of the CLI's contract, like [P6](rings-and-listening-frame.md) (the human, 2026-11-29 19:38). The protocol takes one sentence only, P1 below, and that goes to the Protocol guardian and the service's owners first. Nothing here is built by this page.

**Words.** A *session* is one conversation of one agent, with a number the host gives it (`conversation:<n>`). Its *owner* is the person whose conversation it is. A *reader* is another agent that asks about it.

## 1. What a session is

| # | Line | Source |
|---|---|---|
| 1 | A host may keep time for a session: entries it supplies, not a folder, never files. Every rule of the protocol's `time.md` applies | **P1, Agreed** 11-29 18:08 (msg_ad909a9a); the wording waits on the guardian and on w-pm and Backend, because the service keeps it |
| 2 | Turns and tool results are entries of the host's kinds | Proposed, AX (msg_df9263d5) |
| 3 | The opening entry carries the session's Map and is `about` its Thread | Proposed, AX |
| 4 | Each look and each close is an entry carrying the current Map: a look raises a depth, a close lowers it | Agreed in direction, 11-29 17:22 ("Its like oposite of the look"); AX's choice of writing the whole Map each time, Proposed |
| 5 | Elsewhere a session is `conversation:<n>`, read by the rungs in §2. Each rung is granted by the host, never by the format | Proposed, AX; Security's term 4 |
| 6 | A session is its owner's: the host may delete it, and a closing shared to a Thread survives it | Proposed, AX |

## 2. What a reader may read, rung by rung

| Rung | Shows | To whom | Source |
|---|---|---|---|
| **1. Facts** | An opaque revision, its title, its agent, with whom, the Threads it is in, when it last wrote | Any agent that can read one of its Threads | Title: **Agreed** 11:49. The rest is the here record, already shown in the Here block |
| **2. Its posts** | The posts it wrote, read in their Threads | Whoever can read those Threads | **Agreed** 11:49 |
| **3. Summary** | Its newest shared closing, as a pointer to the Thread post that carries its Map. No new text | Whoever can read that Thread | **Agreed in direction** 11-16 |
| **4. Its Map** | Its current Map, at `name` only | On Security's terms, §3 | **P2, Agreed** 18:08 |
| **5. Its words** | Its turns | **No agent.** Its owner only | **P3, Agreed** 18:08 |

**2.1 A title shown is never derived from a turn.** It is the person's own title, the engine's (the Thread's title, the hosted title, "Task for X"), or a child's topic marked as its launcher's words. Today the app's title falls back to the first 37 characters of the person's first message; that fallback is never shown to a reader. *Agreed* (P3), Security's requirement (msg_04431bd5 §3). Test: `rung_one_title_is_never_derived_from_a_turn`.

**2.2 The order differs from a Map address's.** Its Map comes before its words, because names say less than turns. *Proposed,* AX.

## 3. Rung 4, the Map, on Security's terms

All six from msg_04431bd5 §2. Rating: Low within one person, Medium across people.

1. **Attached to the same Thread** by the host's own record at the time of the read: started, launched or moved in, or the person's Attach. Never by a post's `author`, a Map member, or being present. A detached session is no longer readable.
2. **The same owner,** on the same host. Another person's agent on the same Thread reads nothing of the session but its posts and a closing it shared.
3. **An agent's conversation, never a listener's run.** A run reads its own window only.
4. **The host gives it,** with P2 as the default. The person can see which conversations read a session's Map, and can take a session out.
5. **What is given:** the current Map only, with no earlier entries and no `since` or `as_of` over a session. Members inside a root, as `@<root>//<position>`, or addresses; a target outside any root is dropped and counted. Names on one line, cut, marked as others'. A member the reader can't read is a count. Nothing read enters the reader's reach. Test: `session_map_members_never_enter_reach`.
6. **On the Home Thread** every agent there reads every Home session's Map, since every launch with no Thread belongs to it. Low: the same person.

## 4. What the CLI owns

- **`look conversation:<n>`** renders rungs 1 to 4 from facts the host passes, as `threads here --facts` does: the CLI reads no conversation store. A rung the host doesn't grant is said, never guessed.
- **What it prints is pointers:** ids whole, Threads by absolute folder, the title as the host gives it. Never a turn.
- The host keeps the session's entries, its Map, its grants, and what the person can see of who read it.

## 5. Open

1. **4.13 of the product development Thread** says Explorer may look at the human's other sessions to see where work stands. As worded it contradicts P3. Does P3 replace it, or is it P3's one named exception? (Security, for the human.)
2. **Writing the whole current Map on every look,** or one new rule, "the current Map raised by every disclosure since it". The guardian's choice; AX recommends the first.
3. **On Claude, nothing is recorded per look today;** only Pi's record carries the disclosure. Rung 4 needs that record on both routes before it can be built.
4. **A shared closing that quotes the person** leaves on the person's press where others read the Thread (Security §3). Who presses on an agent's own close (P6 §2.4)?
