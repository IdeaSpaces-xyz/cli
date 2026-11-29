/**
 * The person, witnessed by the app (v24 msg_2d3a967a (a), msg_de1b952e §1). A press in the app's window mints a
 * one-use witness for one act, and the app passes it on an inherited descriptor as `--person-fd <n>`: one line,
 * `{"person", "act": {"thread", "reply_to", "kind", "body_sha256", "supersedes"?}, "expires"}`. Read once and closed
 * before the command runs, so Git and its hooks never inherit it. The app spends it before it starts the CLI; here
 * the act must be the one written. It stops a model filling flags, never a shell, which can make its own descriptor.
 */
import { createHash } from "node:crypto";
import { closeSync } from "node:fs";
import { HostTokenError, readFdOnce } from "../auth/host-token.js";

interface Witness { person: string; act: { thread: string; reply_to: string; kind: string; body_sha256: string; supersedes?: string }; expires: number }
let held: Witness | null = null;
/** What an agent's host puts in its shell: any one, and the caller is not the app. `IDEASPACES_AUTH` and `CI` are not an agent's. */
const AGENT_MARKS = ["IDEASPACES_READER", "IDEASPACES_AGENT", "IDEASPACES_RUN_ID", "IDEASPACES_PARENT_ID", "IDEASPACES_PARENT_RUN_ID", "PI_SESSION_ID", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const line = (value: unknown, max = 1000): value is string => typeof value === "string" && !!value.trim() && value.length <= max && !/[\r\n]/.test(value);

/** Honour `--person-fd <n>` before the command runs: `threads post` only, and the descriptor is closed either way. */
export function takePersonFd(raw: string | undefined, command: string | undefined, verb: string | undefined): void {
  if (raw === undefined) return;
  if (command !== "threads" || verb !== "post") {
    if (/^\d+$/.test(raw) && Number(raw) >= 3) try { closeSync(Number(raw)); } catch { /* not open */ }
    throw new HostTokenError("--person-fd is read only by `ideaspaces threads post`, where the app passes the person's press for one post.");
  }
  if (!/^\d+$/.test(raw)) throw new HostTokenError("--person-fd needs an inherited descriptor number of 3 or more.");
  let parsed: Partial<Witness> | undefined;
  try { parsed = JSON.parse(readFdOnce(Number(raw), "--person-fd", "one witness line", 8 * 1024).toString("utf8")); } catch (error) {
    if (error instanceof HostTokenError) throw error;
  }
  const act = parsed?.act;
  if (!parsed || !line(parsed.person, 200) || typeof parsed.expires !== "number" || !act || !line(act.thread, 4096) || !line(act.reply_to, 200) || !line(act.kind, 20)
    || typeof act.body_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(act.body_sha256) || (act.supersedes !== undefined && !line(act.supersedes, 200))) {
    throw new HostTokenError("--person-fd did not send the app's witness. Nothing was written.");
  }
  held = parsed as Witness;
}

/** The person, when a witness was passed: only for the act it names, and only once. Undefined when none was. */
export function witnessedPerson(act: { thread: string; replyTo?: string; kind: string; body: string; supersedes?: string }, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const witness = held;
  if (!witness) return undefined;
  held = null;
  if (AGENT_MARKS.some((key) => (env[key] ?? "").trim())) throw new Error("--person-fd is the app's alone, and this is an agent's shell. Nothing was written.");
  if (Date.now() > witness.expires) throw new Error("The app's witness for this post has expired. Press again. Nothing was written.");
  const body = createHash("sha256").update(act.body, "utf8").digest("hex");
  if (witness.act.thread !== act.thread || witness.act.reply_to !== act.replyTo || witness.act.kind !== act.kind || witness.act.body_sha256 !== body || witness.act.supersedes !== act.supersedes) {
    throw new Error("The app's witness is for another post. Nothing was written.");
  }
  return witness.person;
}
