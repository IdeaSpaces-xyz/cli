/**
 * `ideaspaces publish --yes --json --token-fd <n>` under `IDEASPACES_AUTH=host`: an old name for `sync push`
 * (contract/share-and-sync.md §2.2), which the answer says. The Desktop's "publish privately".
 *
 * It is the same send, with every one of its checks (sync-push.ts): private, with nobody added, nothing in the folder's
 * config or hooks steering it, conversation numbers and keys stopping it. What differs is only that the answer also
 * carries the fields an app's publish already reads:
 * - taken: `status` (`published`, or `already` when IdeaSpaces had everything), `root_node_id`, `repo_url`;
 * - refused: `schema: ideaspaces.hosted.error.v1` and `error: { state, code, message }`.
 *
 * Without `--yes` it reports where things stand, as bare `sync` does (§5.1). `~/.ideaspaces` is never read or written.
 * The terminal's `publish` is unchanged.
 */
import { hostedConfig, HostAuthRefusal, type HostedConfig } from "../auth/credentials.js";
import { canonicalRepoUrl } from "../repo-locator.js";
import { syncTarget, type SyncAnswer, type SyncReason } from "../sync-answer.js";
import { syncPush, SIZE_CAP_BYTES } from "../sync-push.js";
import { syncStatus } from "../sync-status.js";

export { SIZE_CAP_BYTES };

/** Each refusal in the codes and states an app's publish already words for itself. */
const LEGACY: Partial<Record<SyncReason, [code: string, state: string]>> = {
  not_a_repo: ["not_git", "invalid_request"],
  side_line: ["not_main", "invalid_request"],
  not_saved: ["identity", "invalid_request"],
  no_identity: ["identity", "invalid_request"],
  other_space: ["identity", "conflict"],
  newer_there: ["push_refused", "conflict"],
  no_subscription: ["subscription", "forbidden"],
  not_signed_in: ["expired", "expired"],
  not_known: ["offline", "offline"],
  turned_down: ["push_refused", "invalid_request"],
};

const print = (data: unknown) => process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);

function answerAsPublish(answer: SyncAnswer, apiUrl: string | null): number {
  const resolved = { resolved: { verb: "sync", request: answer.request } };
  if (answer.outcome === "ok") {
    const id = answer.facts.item?.replace(/^repo:/, "");
    print({
      ...answer,
      ...resolved,
      ...(id && apiUrl ? { status: answer.facts.counts.sent || answer.facts.created ? "published" : "already", root_node_id: id, repo_url: canonicalRepoUrl(apiUrl, id), private: true } : {}),
    });
    return 0;
  }
  const reason = answer.reason_code!;
  const [code, state] = LEGACY[reason] ?? [reason, "invalid_request"];
  // An app shows only the message, so it names the file.
  const message = answer.facts.path ? `${answer.said} The file: ${answer.facts.path}` : answer.said;
  print({ schema: "ideaspaces.hosted.error.v1", error: { state, code, message }, ...answer, ...resolved });
  process.stderr.write(`${answer.said}\n`);
  return 1;
}

export async function publishInHost(cwd: string, flags: { name?: string }, confirmed: boolean): Promise<number> {
  // The Git service is the host's, beside its API: never an IS_GIT_URL override from the environment.
  delete process.env.IS_GIT_URL;
  let signIn: HostedConfig;
  try { signIn = hostedConfig("Publishing"); }
  catch (err) {
    const message = err instanceof HostAuthRefusal ? err.message : "No sign-in was passed.";
    print({ schema: "ideaspaces.hosted.error.v1", error: { state: "signed_out", code: "signed_out", message } });
    process.stderr.write(`${message}\n`);
    return 1;
  }
  // The folder it runs in must be the repo itself, as an app's publish always required.
  const request = confirmed ? "push" : "status";
  const target = syncTarget(confirmed ? "push" : "status", cwd);
  if ("outcome" in target) return answerAsPublish(target, signIn.apiUrl);
  const answer = request === "push"
    ? await syncPush({ root: target.root, signIn, ...(flags.name ? { spaceName: flags.name.toString() } : {}) })
    : await syncStatus({ root: target.root, signIn });
  return answerAsPublish(answer, signIn.apiUrl);
}
