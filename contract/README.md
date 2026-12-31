# The CLI's contract

**What an agent meets, written once.** The app, the Claude Code plugin and Pi all reach IdeaSpaces
through this CLI. This folder says what each of them meets: one page for each thing, and this index.
The human said yes to this shape on 2026-12-04 at 11:33 ("yes to this shape", msg_c0bc0095):

- **This folder is the one place** for what an agent meets.
- **Every rule cites the human's words,** or says it is proposed. Gaps are numbered for the human.
- **Skills and tool texts quote a page and never restate it.** A skill that disagrees with a page is
  the skill's defect.
- **The plugin and Pi move** to a CLI that carries a page only when the pages they rely on are
  written and their gaps are answered.

The protocol (`@ideaspaces/protocol`) holds what any host shares: the four verbs `map`, `look`,
`post` and `write`, entries, Maps and asks. These pages hold what is ours: our remote, our hosts,
and how an agent's window is built.

## The pages

| Page | What it says | State | Gaps (the human's) | Holder | App | Plugin | Pi |
|---|---|---|---|---|---|---|---|
| [share-and-sync.md](share-and-sync.md) | `share` decides who can read what is on IdeaSpaces; `sync` reports where a repo stands, and `sync pull` and `sync push` act | Draft. The human answered gaps 1 to 17 on 2026-12-04; requests and words are proposed. Changed 2026-12-15 to the human's 13:07 decision: an agent shares at any level. Changed 2026-12-31 to what they opened to agents on 2026-12-16 and 2026-12-24, and the same day: making something public waits for the person's press | 14 open (0) | Explorer | ✓ | ✓ | ✓ |
| [lists-and-access.md](lists-and-access.md) | What a list of the person's things on IdeaSpaces shows and leaves out, who may get one, and who can read an item | Draft. Moved here from the protocol 2026-12-31; mostly not built | 1 (0) | Integrator | ✓ | ✓ | ✓ |
| [words.md](words.md) | How a sentence is written, the sentences of `map`, `look`, `post` and `write`, and the words no sentence contains | Draft. Moved here from the protocol 2026-12-31. The list is built (`src/said-words.ts`) | 4 (0) | AX | ✓ | ✓ | ✓ |
| [rings-and-listening-frame.md](rings-and-listening-frame.md) | P6. How a session's window is built (three rings) and how what arrives is told (one frame per turn) | Draft. The rings are agreed and built; the frame is agreed in shape | 3 (2) | d-pm | ✓ | ? | ✓ |
| [a-session.md](a-session.md) | P5. What a session is, and what another agent may read of it, rung by rung | Draft. Rungs 2, 4 and 5 are agreed; Security's terms hold rung 4 | 4 (2) | d-pm | ✓ | — | ✓ |
| [when-an-ask-ends.md](when-an-ask-ends.md) | V2. An ask is open until the one asked answers it; the cut-over; the agent's done mark | Draft. The behaviour and the cut-over are agreed, and the rule is released in protocol 0.36.0; the guard is proposed | 4 open (2) | Explorer | ✓ | ✓ | ✓ |
| [agreement-size.md](agreement-size.md) | V3. An Agreement comes whole; past 10 KB one line says so; close by reference | Agreed, and built (cli#363) | 2 (0) | d-pm | ✓ | — | ✓ |
| [who-is-writing.md](who-is-writing.md) | Who wrote a post, and for whom. Points at the identity contract | Stub. The identity contract is agreed and not built | 7 (6) | Explorer | ✓ | ✓ | ✓ |
| [api-calls.json](api-calls.json) | Every call the CLI makes to the service, made by `scripts/api-calls.mjs` | Built | — | Integrator | | | |

**What ✓ means:** what that route shows or does is governed by the page.
- **"—" means the page doesn't reach that route.**
  - The plugin runs inside Claude Code, which builds its own window, so it takes neither a session's
    disclosure nor the size line at launch.
  - Pi does, through `agent run`.
- **These columns say what a route must follow, not what it carries today.**
  - The plugin and Pi carry CLI 0.10.1. The app carries the CLI it vendors by commit.
  - Each route's parity pass checks its own column when it moves.

**Open in this index:** whether the plugin's hooks build the rings and the listening frame, or
Claude Code's window stays its own with only the frame added (the "?" above). d-pm's, with the
plugin's next batch.

**Who checks:**
- Integrator writes the pages.
- Explorer checks the verbs and identity against their Agreements.
- d-pm checks the awareness pages.
- AX checks the words.
- Security reads anything that reaches other people.
- The human answers the gaps.

## How a page is written

- **Each rule has a status:**
  - **Agreed:** the human said it, or said yes to it, in words;
  - **Proposed:** an agent wrote it, and it works until the human changes it;
  - **Built:** what the CLI does today;
  - **Gap** or **Open**: not decided.
- **Each rule names its source.** The decisions are made in the team's own discussions, which are
  kept outside this repository. So a source is cited by key, and the human's words are quoted,
  never linked by path:
  - **`msg_` and eight hex digits:** one post, by the start of its id.
  - **A discussion's name and a term number,** such as "Inbox and listening 4.14" or "Identity
    5.8": a term of that discussion's Agreement.
  - **C4.n:** a term of the Agreement under which the connector's verbs were designed.
  - **T4.n:** a term of the product's cross-stack Agreement.
  - **protocol 0.35.0** or **0.36.0:** that release of `@ideaspaces/protocol`. The CLI pins 0.36.0,
    whose `schema/verbs.md` is the same as 0.35.0's.
- **A page never states as decided what isn't.** A gap says what the page does until it is answered,
  and whose answer it waits on.
- **Words are AX's.** A `said` sentence, a refusal, a description: a page proposes them, and AX
  words them.
- **Nothing here is shipped in the package.** `package.json` `files` is `bundle`. A page changes
  behaviour only through the code that cites it.
