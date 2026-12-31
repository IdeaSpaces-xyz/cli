/**
 * The words no sentence a person or an agent reads may contain: what keeps the history underneath, and the old
 * word for a Space. AX's list, kept on `contract/words.md`; `said-words.test.ts` holds this copy and that page
 * together.
 *
 * The CLI's own copy, word for word the protocol's list of 0.40.0. `said` is how this CLI talks, and the protocol
 * is dropping the list with the sentences it was written for. Import it from here, never from the protocol.
 */
export const SAID_FORBIDDEN_WORDS = [
  "git", "commit", "commits", "committed", "committing", "uncommitted",
  "push", "pushes", "pushed", "pushing", "unpushed",
  "pull", "pulls", "pulled", "pulling", "fetch", "fetched",
  "merge", "merged", "merging", "rebase", "rebased",
  "branch", "branches", "checkout", "clone", "cloned", "stash", "diff",
  "staged", "staging", "unstaged", "untracked", "worktree", "HEAD",
  "repository", "repositories", "remote", "remotes", "upstream",
  "sha", "hash",
  "Vault", "Vaults",
] as const;
