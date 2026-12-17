/**
 * `ideaspaces sync pull <repo link or id> [--into <folder>]` at a terminal, signed in with `login`: the same copy the app
 * makes, by the clone that already does it. The word is pull; the copy lands in a new folder named for the repo in the
 * current one, or where `--into` says.
 */
import { loadConfig } from "../auth/credentials.js";
import { createOutput } from "../output.js";
import { canonicalRepoUrl } from "../repo-locator.js";
import { rootIdOf } from "../sync-copy.js";
import type { GlobalFlags } from "../types.js";
import { cloneCommand } from "./clone.js";

export async function copyAtTerminal(address: string, flags: Record<string, string | boolean>, global: GlobalFlags): Promise<number> {
  const output = createOutput(global);
  const into = flags.into;
  if (into !== undefined && !(typeof into === "string" && into.trim() !== "")) {
    output.error("--into takes the folder to make the copy in.");
    return 1;
  }
  const config = loadConfig();
  if (!config) {
    output.error("Not logged in. Run `ideaspaces login`.");
    return 1;
  }
  const rootNodeId = rootIdOf(address, config.apiUrl);
  if (rootNodeId === null) {
    output.error("That isn't the id or the link of a repo on IdeaSpaces. Ask for the repo's link.");
    return 1;
  }
  return cloneCommand.run([canonicalRepoUrl(config.apiUrl, rootNodeId), ...(typeof into === "string" ? [into] : [])], {}, global);
}
