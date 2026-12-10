import { closeSync } from "node:fs";
import { HOST_AUTH_ENV, isHostAuth } from "./auth/credentials.js";
import { HostTokenError, readHostToken } from "./auth/host-token.js";

/**
 * The commands that never take a host token: sign-in and sign-out, which are the app's; Git's credential helper, which
 * would hand the token to Git and whatever stores Git's credentials; and Git transport (clone, pull, push and the rest),
 * which would need that helper and registers it in the person's Git config on the way. The app's publish is its own path
 * (publish-host.ts). `sync` takes the token and never lets
 * a Git process in the folder see it: in host mode `sync pull` fetches from a repository of its own (sync-pull.ts), and
 * bare `sync` reports only what this computer knows (commands/sync.ts). Every other command spends the app's sign-in for its remote work (the human, 2026-12-07: "It's wrong
 * that we are limiting our own tools").
 */
export const GIT_TRANSPORT_COMMANDS: ReadonlySet<string> = new Set(["clone", "fork", "get", "integrate", "update", "link", "pull", "push"]);
export const HOST_TOKEN_REFUSED: ReadonlySet<string> = new Set(["login", "logout", "credential", "power", ...GIT_TRANSPORT_COMMANDS]);

function closeQuietly(raw: string): void {
  if (/^\d+$/.test(raw) && Number(raw) >= 3) try { closeSync(Number(raw)); } catch { /* not open */ }
}

/**
 * Honour `--token-fd <n>` before the command runs: read the host's token once and
 * close the descriptor. Refused outside host mode and on commands that never spend it;
 * the descriptor is closed either way, so nothing the CLI starts can inherit it.
 */
export function takeTokenFd(raw: string | undefined, command: string | undefined): void {
  if (raw === undefined) return;
  if (!isHostAuth()) {
    closeQuietly(raw);
    throw new HostTokenError(`--token-fd is read only under ${HOST_AUTH_ENV}=host, where an app passes its own sign-in. In a terminal, sign in with \`ideaspaces login\`.`);
  }
  if (!command || HOST_TOKEN_REFUSED.has(command)) {
    closeQuietly(raw);
    throw new HostTokenError(`--token-fd isn't taken by ${command ? `\`ideaspaces ${command}\`` : "this command"}: sign-in, sign-out, Git's credential helper and Git transport (clone, pull, push) stay the app's. Every other command spends it for its remote work.`);
  }
  if (!/^\d+$/.test(raw)) throw new HostTokenError("--token-fd needs an inherited descriptor number of 3 or more.");
  readHostToken(Number(raw));
}
