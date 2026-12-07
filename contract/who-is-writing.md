---
name: "Who is writing (stub)"
summary: "A stub page of the CLI's contract. Who wrote a post, and on whose behalf: the person as author, the agent as written_by. It points at the identity contract the human agreed on 2026-11-28, which is not built, and lists the gaps this page waits on. Explorer holds it."
status: stub
date: 2026-12-04
---

# Who is writing (stub)

**A stub. Explorer holds it.** The rules are in the identity contract, agreed by the human on
2026-11-28 at 11:32 (msg_37dab201) and changed on their word of 2026-11-29 at 14:05
(msg_4af7a2b2). That contract is kept with the Identity work, not in this repository, and it is
not built. This page is written out once its gaps below are answered. Until then, the agreed lines
an agent meets today are these. Sources are cited as the [index](README.md) says.

## What is agreed

| Rule | Status | Source |
|---|---|---|
| A post keeps `author`, the person, and `written_by`, the agent. "Who did this" reads the agent when it is named, else the person | Agreed, 2026-11-23 | T4.9 |
| A person has three things: an id that is stored, a handle that is typed, and a name that is shown. None can be read as another. An agent has an id and a name and is always someone's | Agreed, the identity contract, rule 1 | msg_37dab201 |
| Only the id opens anything. A handle, a name, an address and a commit's author are labels | Agreed, rule 2 | msg_37dab201 |
| A tool writes who someone is only from what was witnessed: a sign-in, a token, a push. What a person or a file says is a claim, and a claim grants nothing | Agreed, rule 3 | msg_37dab201 |
| A person is typed `@handle`, always with the `@`. An agent is picked by its name from a list the tool gives. Nobody types a stored id | Agreed, the identity contract's written forms | msg_37dab201 |
| In a commit, the stored form sits before the `@`: `person:user_<n>@ideaspaces.xyz`. Nothing after the `@` is read | Agreed, same | msg_37dab201 |
| Asked once: at first run, the name you sign your work with; at the first sign-in, the handle others find you by. Never an id, an address or a Git setting | Agreed, same | msg_37dab201 |
| A local post's author is a claim by whoever wrote the file, not a verified identity | Built: `threads open` and the Inbox show "claimed by" | the CLI, today |

## Gaps this page waits on

| # | The question | Whose |
|---|---|---|
| 1 | How an agent's identity is tracked beyond its folder: an agent with no folder, a company's own agent (Identity 5.1) | the human |
| 2 | What a company's profile, default agent and default Space hang on, when an organisation doesn't act (Identity 5.3) | the human |
| 3 | How long a proof of an address stays fresh, before the contract's rule 5 ships its second check (Identity 5.8) | the human, with Security |
| 4 | How many changes of handle an account may make | the human |
| 5 | Which agent is the person's own, for a done mark (shared with [when an ask ends](when-an-ask-ends.md), Gap 2) | the human |
| 6 | Whether a post nobody signed is refused. Today it is written; refusing it would break the app's listener tests (msg_038b94e3) | the human, with Security |
| 7 | Whether the CLI takes a local agent's address from the Space's Agreements, so `--as` needs no address passed by hand (AR-A) | Security |
