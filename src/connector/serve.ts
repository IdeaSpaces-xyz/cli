/**
 * `connector.run` with `mode: mcp_server`: one agent reaches a connector's MCP server through this process, which
 * holds the level the person chose.
 *
 * To the agent's client this is an MCP server on its standard streams. It is its own server, not a pipe: it answers
 * each request itself, and sends the connector's server only the calls that are on.
 *
 * - **What is on** (`isOn`): a tool the person accepted, unchanged since, that the level allows. A new tool, one whose
 *   text changed, and one listed twice are off. With nothing accepted, nothing is on.
 * - **Off is held here:** a tool that is off isn't listed, and a call to it by name is refused before the server
 *   hears of it.
 * - **`none`** starts no server and lists nothing.
 * - **The list is asked again** when the server says it changed, before the next list or call is answered.
 * - **The record:** a line for the key when it's handed over, and one for each call before it is sent. It names the
 *   agent, the tool and `called` or `refused`, never an argument or an answer. When it can't be written, nothing is
 *   sent and the server is stopped.
 *
 * What it can't hold: what a tool does, or what its arguments let it do. A mark is the server's word.
 *
 * Not carried: the server's own instructions, prompts, completions, progress and log messages, and whatever it asks
 * of its client. A resource and its description are carried at both levels, and aren't part of what is accepted.
 */

import { writeSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import type { KindLevel } from "@ideaspaces/protocol/connector";
import { eachLine } from "./start.js";
import { isObj, McpError, MCP_VERSIONS, MESSAGE_CHARS, type Server, type Tool } from "./mcp.js";
import { oneLine } from "./words.js";

/** What the person accepted of one tool: its hash then, and for each level a choice of theirs, if they made one. */
export interface Accepted { hash: string; read_only?: boolean; read_and_change?: boolean }
export type AcceptedTools = Record<string, Accepted>;

/** The host's list, as it is or not at all: a choice that can't be read isn't guessed. */
export function readAccepted(text: string): AcceptedTools {
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error("The accepted tools aren't JSON."); }
  const fits = (a: unknown): a is Accepted => isObj(a) && typeof a.hash === "string" && /^sha256:[0-9a-f]{64}$/.test(a.hash)
    && [a.read_only, a.read_and_change].every((c) => c === undefined || typeof c === "boolean");
  if (!isObj(v) || !Object.values(v).every(fits)) throw new Error('The accepted tools need the shape { "<tool>": { "hash": "sha256:…", "read_only"?: true or false, "read_and_change"?: true or false } }.');
  return v as unknown as AcceptedTools;
}

/** Whether an agent at this level may see and call a tool. */
export function isOn(tool: Tool, level: KindLevel, accepted: AcceptedTools): boolean {
  const a = accepted[tool.text.name];
  if (!a || a.hash !== tool.hash) return false;
  if (level === "read_only") return a.read_only ?? tool.mark === "reads";
  return level === "read_and_change" && (a.read_and_change ?? true);
}

export type RecordLine =
  | { event: "key_handed"; connector: string; agent: string; sign_in: string }
  | { event: "tool"; connector: string; agent: string; tool: string | null; outcome: "called" | "refused" }
  | { event: "resource"; connector: string; agent: string; outcome: "called" };

/** One JSON line on a descriptor the host opened, written before this returns. Throws when it can't be. */
export function recordTo(fd: number): (line: RecordLine) => void {
  return (line) => {
    const bytes = Buffer.from(`${JSON.stringify({ at: new Date().toISOString(), ...line })}\n`);
    const until = Date.now() + 5000, pause = new Int32Array(new SharedArrayBuffer(4));
    for (let at = 0; at < bytes.length;) {
      try { at += writeSync(fd, bytes, at); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "EAGAIN" || Date.now() > until) throw e; Atomics.wait(pause, 0, 0, 5); }
    }
  };
}

export interface Serve {
  /** The connector's name for a person, and the version of the program installed for it. */
  connector: string;
  version: string;
  agent: string;
  level: KindLevel;
  accepted: AcceptedTools;
  /** Starts the connector's server for the protocol version the client asked for. */
  start(version: string | undefined, onChanged: () => void): Promise<Server>;
  record(line: RecordLine): void;
  input: Readable;
  output: Writable;
}

/** The methods sent on as they are, with only the parameters named, when the server has resources. */
const RESOURCES: Record<string, "cursor" | "uri"> = { "resources/list": "cursor", "resources/templates/list": "cursor", "resources/read": "uri" };

/** Serve one client until it closes its side or the server ends. Says why it ended. */
export async function serve(s: Serve): Promise<"closed" | "server_ended" | "no_record"> {
  let server: Server | null = null;
  let starting: Promise<unknown> | null = null;
  let tools = new Map<string, Tool>();
  let stale = true, listing: Promise<void> | null = null;
  let finish!: (why: "closed" | "server_ended" | "no_record") => void;
  const over = new Promise<"closed" | "server_ended" | "no_record">((resolve) => { finish = resolve; });
  /** The client's ids of calls in flight, to the server's. */
  const calls = new Map<string | number, number>();

  s.output.on("error", () => finish("closed"));
  const write = (m: Record<string, unknown>) => { try { s.output.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`); } catch { finish("closed"); } };
  const record = (line: RecordLine) => {
    try { s.record(line); } catch { finish("no_record"); throw new McpError(-32000, "This couldn't be recorded, so nothing was sent."); }
  };
  const changed = () => { if (!stale) { stale = true; write({ method: "notifications/tools/list_changed" }); } };

  /** The tools as they are now: asked again until no change was told of meanwhile. */
  const fresh = async (): Promise<void> => {
    for (let i = 0; stale; i++) {
      if (listing) { await listing; continue; }
      if (i >= 5) throw new McpError(-32000, `${s.connector}'s tools keep changing, so nothing was sent.`);
      stale = false;
      listing = server!.tools().then((r) => { tools = new Map(r.tools.map((t) => [t.text.name, t])); }).catch((e) => { stale = true; tools = new Map(); throw e; }).finally(() => { listing = null; });
      await listing;
    }
    if (listing) await listing;
  };

  const initialize = async (params: Record<string, unknown>) => {
    if (starting) throw new McpError(-32600, "Already initialized.");
    const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
    let protocol = asked && MCP_VERSIONS.includes(asked) ? asked : MCP_VERSIONS.at(-1)!;
    let resources = false;
    if (s.level !== "none") {
      const started = s.start(asked, changed);
      starting = started;
      server = await started;
      protocol = server.protocol;
      resources = server.resources;
      void server.ended.then(() => finish("server_ended"));
    } else starting = Promise.resolve();
    return { protocolVersion: protocol, capabilities: { tools: { listChanged: true }, ...(resources ? { resources: {} } : {}) }, serverInfo: { name: s.connector, version: s.version } };
  };

  const call = async (id: string | number, params: Record<string, unknown>) => {
    const name = params.name;
    if (typeof name !== "string") throw new McpError(-32602, "A call names its tool.");
    if (server) await fresh();
    const tool = tools.get(name);
    if (!server || !tool || !isOn(tool, s.level, s.accepted)) {
      // A name that isn't one of its tools is only text from the agent, so it isn't written down.
      record({ event: "tool", connector: s.connector, agent: s.agent, tool: tool ? name : null, outcome: "refused" });
      return { content: [{ type: "text", text: `refused: ${oneLine(name).slice(0, 100)} is off for this agent on ${s.connector}. Nothing was sent.` }], isError: true };
    }
    if (params.arguments !== undefined && !isObj(params.arguments)) throw new McpError(-32602, "A tool's arguments are an object.");
    record({ event: "tool", connector: s.connector, agent: s.agent, tool: name, outcome: "called" });
    try {
      return await server.request("tools/call", { name, ...(params.arguments ? { arguments: params.arguments } : {}) }, { started: (theirs) => calls.set(id, theirs) });
    } finally { calls.delete(id); }
  };

  const answer = async (id: string | number, method: string, params: Record<string, unknown>) => {
    if (method === "initialize") return initialize(params);
    if (method === "ping") return {};
    if (!starting) throw new McpError(-32600, "Not initialized yet.");
    await starting;
    if (method === "tools/list") {
      if (server) await fresh();
      return { tools: [...tools.values()].filter((t) => isOn(t, s.level, s.accepted)).map((t) => t.text) };
    }
    if (method === "tools/call") return call(id, params);
    if (Object.hasOwn(RESOURCES, method) && (server as Server | null)?.resources) {
      const only = RESOURCES[method]!;
      if (method === "resources/read") record({ event: "resource", connector: s.connector, agent: s.agent, outcome: "called" });
      return server!.request(method, typeof params[only] === "string" ? { [only]: params[only] } : {}, { started: (theirs) => calls.set(id, theirs) }).finally(() => calls.delete(id));
    }
    throw new McpError(-32601, "This connector doesn't carry that request.");
  };

  eachLine(s.input, (line) => {
    if (!line.trim()) return;
    let m: unknown;
    try { m = JSON.parse(line); } catch { write({ id: null, error: { code: -32700, message: "Not JSON." } }); return; }
    if (!isObj(m)) { write({ id: null, error: { code: -32600, message: "One message a line." } }); return; }
    if (typeof m.method !== "string") return;
    const { id, method } = m;
    const params = isObj(m.params) ? m.params : {};
    if (typeof id !== "string" && typeof id !== "number") {
      if (method === "notifications/cancelled") { const theirs = calls.get(params.requestId as string | number); if (theirs !== undefined) server?.cancel(theirs, typeof params.reason === "string" ? params.reason : undefined); }
      return;
    }
    void answer(id, method, params).then(
      (result) => write({ id, result }),
      (e: unknown) => {
        const known = e instanceof McpError;
        write({ id, error: { code: known ? e.code : -32000, message: e instanceof Error ? e.message : "Something went wrong.", ...(known && e.data !== undefined ? { data: e.data } : {}) } });
        // A server that couldn't be started isn't tried again in this session.
        if (method === "initialize" && starting && !server) finish("server_ended");
      },
    );
  }, MESSAGE_CHARS, () => write({ id: null, error: { code: -32600, message: "That message is too long, so it wasn't read." } }));
  s.input.on("end", () => finish("closed"));
  s.input.on("close", () => finish("closed"));

  const why = await over;
  // One that is still starting is stopped too.
  if (starting) await (starting as Promise<unknown>).catch(() => undefined);
  await (server as Server | null)?.stop();
  return why;
}
