/**
 * The person, witnessed by the app (v24 msg_2d3a967a (a), msg_de1b952e §1). A press in the app's window mints a
 * one-use witness for one act, and the app passes it on an inherited descriptor as `--person-fd <n>`: one line,
 * `{"person", "act": {"thread", "reply_to", "kind", "body_sha256", "supersedes"?, "to"?}, "expires"}`. Read once and closed
 * before the command runs, so Git and its hooks never inherit it. The app spends it before it starts the CLI; here
 * the act must be the one written. It stops a model filling flags, never a shell, which can make its own descriptor.
 * `to` is who the post asks (the app's Ask…): who is asked decides who is woken, so the witness names it too, and a post that
 * asks anyone else, or anyone at all when the witness asked nobody, is another act (Security, v24 msg_e9b06661).
 * A Thread's opening words are one more act, on `threads new --message`: the Thread is the folder it makes, `reply_to` is
 * `new` (an opening answers no post), and the kind is `post`.
 */
import { createHash } from "node:crypto";
import { closeSync, fstatSync } from "node:fs";
import { HostTokenError, readFdOnce } from "../auth/host-token.js";

interface Witness { person: string; act: { thread: string; reply_to: string; kind: string; body_sha256: string; supersedes?: string; to?: string[] }; expires: number }
let held: Witness | null = null;
/** What an agent's host puts in its shell: any one, and the caller is not the app. `IDEASPACES_AUTH` and `CI` are not an agent's. */
const AGENT_MARKS = ["IDEASPACES_READER", "IDEASPACES_AGENT", "IDEASPACES_RUN_ID", "IDEASPACES_PARENT_ID", "IDEASPACES_PARENT_RUN_ID", "PI_SESSION_ID", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
const line = (value: unknown, max = 1000): value is string => typeof value === "string" && !!value.trim() && value.length <= max && !/[\r\n]/.test(value);

/** The verbs that read a witness: a post, and a new Thread's opening words. */
const PRESS_VERBS = new Set(["post", "new"]);
/** The reply_to of a witness for a new Thread's opening words: an opening answers no post. */
export const OPENING_REPLY_TO = "new";

/**
 * Honour `--person-fd <n>` before the command runs: `threads post` and `threads new`. The app's witness comes on a socket; any other
 * descriptor (a file, a FIFO, a terminal, Node's own kqueue and pipes) is refused and neither read nor closed (Security's
 * Low A and HR1-C). A socket on another verb is closed unread.
 */
export function takePersonFd(raw: string | undefined, command: string | undefined, verb: string | undefined): void {
  if (raw === undefined) return;
  if (!/^\d+$/.test(raw) || Number(raw) < 3) throw new HostTokenError("--person-fd needs an inherited descriptor number of 3 or more.");
  const fd = Number(raw);
  let pipe = false;
  // Only a socket: Node's `stdio: "pipe"`, as the app spawns the CLI, is a socket pair on Unix, and a fresh Node holds none of
  // its own. Its kqueue and libuv's pipes report as FIFOs on macOS; read, they abort the CLI or hang it (Security's HR1-C).
  try { pipe = fstatSync(fd).isSocket(); } catch { /* not open: refused below */ }
  if (!pipe) throw new HostTokenError(`--person-fd ${fd} is not the app's pipe, so it isn't the person's witness. Nothing was read or written.`);
  if (command !== "threads" || !PRESS_VERBS.has(verb ?? "")) {
    try { closeSync(fd); } catch { /* not open */ }
    throw new HostTokenError("--person-fd is read only by `ideaspaces threads post` and `ideaspaces threads new --message`, where the app passes the person's press for one post.");
  }
  let parsed: Partial<Witness> | undefined;
  try { parsed = JSON.parse(readFdOnce(Number(raw), "--person-fd", "one witness line", 8 * 1024).toString("utf8")); } catch (error) {
    if (error instanceof HostTokenError) throw error;
  }
  const act = parsed?.act;
  if (!parsed || !line(parsed.person, 200) || typeof parsed.expires !== "number" || !act || !line(act.thread, 4096) || !line(act.reply_to, 200) || !line(act.kind, 20)
    || typeof act.body_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(act.body_sha256) || (act.supersedes !== undefined && !line(act.supersedes, 200))
    || (act.to !== undefined && (!Array.isArray(act.to) || act.to.length > 20 || !act.to.every((name) => line(name, 200))))) {
    throw new HostTokenError("--person-fd did not send the app's witness. Nothing was written.");
  }
  held = parsed as Witness;
}

/**
 * Drop a witness this command won't spend, saying whether there was one: `threads new` without words to sign, or on the
 * service. The caller refuses, so a press never goes unspent while the command writes something else.
 */
export function dropWitness(): boolean {
  const had = held !== null;
  held = null;
  return had;
}

/** Who a post asks, as one comparable list: trimmed, each once, sorted. None and an empty list are the same. */
const askedKey = (names: readonly string[] | undefined) => JSON.stringify([...new Set((names ?? []).map((name) => name.trim()))].sort());

/** The person, when a witness was passed: only for the act it names, and only once. Undefined when none was. */
export function witnessedPerson(act: { thread: string; replyTo?: string; kind: string; body: string; supersedes?: string; to?: readonly string[] }, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const witness = held;
  if (!witness) return undefined;
  held = null;
  if (AGENT_MARKS.some((key) => (env[key] ?? "").trim())) throw new Error("--person-fd is the app's alone, and this is an agent's shell. Nothing was written.");
  if (Date.now() > witness.expires) throw new Error("The app's witness for this post has expired. Press again. Nothing was written.");
  const body = createHash("sha256").update(act.body, "utf8").digest("hex");
  if (witness.act.thread !== act.thread || witness.act.reply_to !== act.replyTo || witness.act.kind !== act.kind || witness.act.body_sha256 !== body || witness.act.supersedes !== act.supersedes
    || askedKey(witness.act.to) !== askedKey(act.to)) {
    throw new Error("The app's witness is for another post. Nothing was written.");
  }
  return witness.person;
}
