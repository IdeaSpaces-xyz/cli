/**
 * The host's side of a connector's MCP server: start it, ask for its tools, and send it calls.
 *
 * It speaks the Model Context Protocol over the program's standard streams, one JSON message a line. It reads only
 * what it uses, and what it gives on is built here, never the server's message as it came:
 *
 * - **A tool is what an agent reads of it:** name, title, description, both schemas and annotations. `hash` is
 *   over exactly that, so a tool can't change what an agent reads and keep its hash. Any other field is dropped.
 * - **The key's exact text is replaced** in everything the server sends, before anything else looks at it.
 * - **What the server asks of its client** (a model's answer, a question for the person, the folders open) is
 *   refused, and it is told at the start that this client offers none of it.
 * - **A server that stops, or answers past the limit, fails what waits for it.** Nothing waits for ever on it.
 */

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { CLI_VERSION } from "../version.js";
import type { Redact } from "./key.js";
import { eachLine, startProgram, type Program, type ProgramStart } from "./start.js";
import { oneLine } from "./words.js";

/** The protocol versions both sides may settle on, oldest first. */
export const MCP_VERSIONS: readonly string[] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];
/** One message, at most. A picture in an answer is a few megabytes. */
export const MESSAGE_CHARS = 16 * 1024 * 1024;
const MAX_TOOLS = 1000;
const START_MS = 30_000;

type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** An error as JSON-RPC carries it. */
export class McpError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) { super(message); }
}

/** Everything an agent is given of a tool, and nothing else. */
export interface ToolText { name: string; title?: string; description?: string; inputSchema: Obj; outputSchema?: Obj; annotations?: Obj }
/** The server's own word on whether a tool only reads. */
export type Mark = "reads" | "changes" | "not_marked";
export interface Tool { text: ToolText; hash: string; mark: Mark }

/** The same value, the same text, whatever order its keys came in. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** One listed tool, or null when it isn't one an agent could call. */
export function readTool(v: unknown): Tool | null {
  if (!isObj(v) || typeof v.name !== "string" || !v.name || v.name.length > 200 || !isObj(v.inputSchema)) return null;
  const text: ToolText = {
    name: v.name,
    ...(typeof v.title === "string" ? { title: v.title } : {}),
    ...(typeof v.description === "string" ? { description: v.description } : {}),
    inputSchema: v.inputSchema,
    ...(isObj(v.outputSchema) ? { outputSchema: v.outputSchema } : {}),
    ...(isObj(v.annotations) ? { annotations: v.annotations } : {}),
  };
  const hint = text.annotations?.readOnlyHint;
  return { text, hash: `sha256:${createHash("sha256").update(canonical(text)).digest("hex")}`, mark: hint === true ? "reads" : hint === false ? "changes" : "not_marked" };
}

/** Listed tools by name. Of a name listed twice neither is kept: nobody could say which one a call reaches. */
export function readTools(list: readonly unknown[]): { tools: Tool[]; dropped: number } {
  const read = list.map(readTool);
  const times = new Map<string, number>();
  for (const t of read) if (t) times.set(t.text.name, (times.get(t.text.name) ?? 0) + 1);
  const tools = read.filter((t): t is Tool => !!t && times.get(t.text.name) === 1);
  return { tools, dropped: list.length - tools.length };
}

export interface ServerOptions {
  redact: Redact;
  /** The version an agent's client asked for. */
  version?: string;
  /** The server says its tools changed. */
  onChanged?: () => void;
  /** A line it wrote to its error stream, cleaned and with the key replaced. */
  onSaid?: (line: string) => void;
  timeoutMs?: number;
}

export interface Server {
  program: Program;
  /** As the server names itself. */
  name: string;
  version: string;
  protocol: string;
  resources: boolean;
  request(method: string, params: Obj, opts?: { timeoutMs?: number; started?: (id: number) => void }): Promise<Obj>;
  /** Tell the server that a request it was sent isn't wanted any more; the request fails here. */
  cancel(id: number, reason?: string): void;
  /** Every page of its tools. */
  tools(): Promise<{ tools: Tool[]; dropped: number }>;
  /** Settles when the program has ended, whoever ended it. */
  ended: Promise<void>;
  stop(): Promise<void>;
}

/** Start a program and shake hands with it as an MCP server. Rejects, with the program stopped, when it doesn't answer as one. */
export async function startServer(p: ProgramStart, o: ServerOptions): Promise<Server> {
  const program = await startProgram(p);
  const wait = o.timeoutMs ?? START_MS;
  interface Waiting { resolve(v: Obj): void; reject(e: Error): void; timer?: NodeJS.Timeout }
  const waiting = new Map<number, Waiting>();
  let next = 1, over = false;
  const take = (id: unknown): Waiting | undefined => {
    if (typeof id !== "number") return undefined;
    const w = waiting.get(id);
    waiting.delete(id);
    clearTimeout(w?.timer);
    return w;
  };
  const failAll = (why: string) => { for (const id of [...waiting.keys()]) take(id)!.reject(new McpError(-32000, why)); };
  const send = (message: Obj) => { if (!over) program.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); };

  const hear = (m: unknown): void => {
    if (!isObj(m)) return;
    if (typeof m.method === "string") {
      if (m.id === undefined) { if (m.method === "notifications/tools/list_changed") o.onChanged?.(); return; }
      if (typeof m.id !== "string" && typeof m.id !== "number") return;
      if (m.method === "ping") send({ id: m.id, result: {} });
      else send({ id: m.id, error: { code: -32601, message: "This client doesn't carry that request." } });
      return;
    }
    const w = take(m.id);
    if (!w) return;
    if (isObj(m.error)) w.reject(new McpError(Number.isInteger(m.error.code) ? (m.error.code as number) : -32000, typeof m.error.message === "string" ? m.error.message : "The server answered with an error.", m.error.data));
    else if (isObj(m.result)) w.resolve(m.result);
    else w.reject(new McpError(-32000, `${p.name} gave an answer that isn't one.`));
  };
  eachLine(program.stdout, (line) => {
    let m: unknown;
    try { m = JSON.parse(line); } catch { return; }
    const clean = o.redact.value(m);
    if (Array.isArray(clean)) clean.forEach(hear); else hear(clean);
  }, MESSAGE_CHARS, () => failAll(`${p.name} sent a message longer than ${MESSAGE_CHARS / 1024 / 1024} MB, so it wasn't read.`));
  eachLine(program.stderr, (line) => { const said = oneLine(o.redact.text(line)).trim().slice(0, 300); if (said) o.onSaid?.(said); });
  const ended = new Promise<void>((resolve) => {
    const end = () => { over = true; failAll(`${p.name} stopped.`); resolve(); };
    if (program.child.exitCode !== null || program.child.signalCode !== null) end(); else program.child.once("close", end);
  });

  const request: Server["request"] = (method, params, opts = {}) => new Promise<Obj>((resolve, reject) => {
    if (over) { reject(new McpError(-32000, `${p.name} stopped.`)); return; }
    const id = next++;
    const w: Waiting = { resolve, reject };
    if (opts.timeoutMs) w.timer = setTimeout(() => { take(id); reject(new McpError(-32000, `${p.name} didn't answer within ${Math.round(opts.timeoutMs! / 1000)} seconds.`)); }, opts.timeoutMs);
    waiting.set(id, w);
    opts.started?.(id);
    send({ id, method, params });
  });

  try {
    const hello = await request("initialize", {
      protocolVersion: o.version && MCP_VERSIONS.includes(o.version) ? o.version : MCP_VERSIONS.at(-1),
      capabilities: {},
      clientInfo: { name: "ideaspaces-connector", version: CLI_VERSION },
    }, { timeoutMs: wait });
    const protocol = hello.protocolVersion;
    if (typeof protocol !== "string" || !MCP_VERSIONS.includes(protocol)) throw new McpError(-32000, `${p.name} speaks a version of the Model Context Protocol that isn't read here.`);
    const info = isObj(hello.serverInfo) ? hello.serverInfo : {};
    const plain = (v: unknown) => (typeof v === "string" ? oneLine(v).slice(0, 100) : "");
    const caps = isObj(hello.capabilities) ? hello.capabilities : {};
    send({ method: "notifications/initialized" });
    return {
      program, name: plain(info.name), version: plain(info.version), protocol, resources: isObj(caps.resources),
      request, ended, stop: () => program.stop(),
      cancel(id, reason) {
        const w = take(id);
        if (!w) return;
        send({ method: "notifications/cancelled", params: { requestId: id, ...(reason ? { reason } : {}) } });
        w.reject(new McpError(-32000, "Cancelled."));
      },
      async tools() {
        if (!isObj(caps.tools)) return { tools: [], dropped: 0 };
        const all: unknown[] = [];
        const seen = new Set<string>();
        let cursor: string | undefined;
        do {
          const page = await request("tools/list", cursor === undefined ? {} : { cursor }, { timeoutMs: wait });
          if (!Array.isArray(page.tools)) throw new McpError(-32000, `${p.name} didn't answer with a list of tools.`);
          all.push(...page.tools);
          cursor = typeof page.nextCursor === "string" ? page.nextCursor : undefined;
          if (all.length > MAX_TOOLS || (cursor !== undefined && seen.has(cursor))) throw new McpError(-32000, `${p.name} lists more than ${MAX_TOOLS} tools, or never ends its list.`);
          if (cursor !== undefined) seen.add(cursor);
        } while (cursor !== undefined);
        return readTools(all);
      },
    };
  } catch (error) {
    await program.stop();
    throw error;
  }
}

/**
 * How many programs a program has started and that run now: each one gets the key in the environment it starts with,
 * where other programs can read it. Null where this can't be measured. One that ended already, or left the group
 * and its parent, isn't counted.
 */
export function startedByIt(pid: number): Promise<number | null> {
  if (process.platform === "win32") return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile("/bin/ps", ["-axo", "pid=,ppid=,pgid="], { timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout) => {
      if (error) { resolve(null); return; }
      const rows = stdout.split("\n").map((l) => l.trim().split(/\s+/).map(Number)).filter((r) => r.length === 3 && r.every(Number.isInteger)) as Array<[number, number, number]>;
      const under = new Set([pid]);
      for (let grew = true; grew;) {
        grew = false;
        for (const [id, parent, group] of rows) if (!under.has(id) && (group === pid || under.has(parent))) { under.add(id); grew = true; }
      }
      resolve(rows.some(([id]) => id === pid) ? under.size - 1 : null);
    });
  });
}

/** What one short start of a server showed. */
export interface Visit {
  /** As the server names itself, and the protocol version it answered with. */
  name: string;
  version: string;
  protocol: string;
  tools: Array<{ mark: Mark; hash: string } & ToolText>;
  /** Listed, and left out: listed twice, or not a tool an agent could call. */
  dropped: number;
  resources: boolean;
  /** Programs it had started that were running at the end (`startedByIt`). */
  started_others: number | null;
  /** What it wrote to its error stream, first lines only. */
  said: string[];
  /** The one call asked for. */
  call?: { tool: string; ok: boolean; answer: unknown };
}

/** Start the server, list its tools, make one call when asked, and stop it. */
export async function visitServer(p: ProgramStart, redact: Redact, call?: { tool: string; arguments: Record<string, unknown> }, timeoutMs?: number): Promise<Visit> {
  const said: string[] = [];
  const server = await startServer(p, { redact, onSaid: (l) => { if (said.length < 20) said.push(l); }, ...(timeoutMs ? { timeoutMs } : {}) }).catch((e: Error) => {
    throw said.length ? new Error(`${e.message} It said: ${said.slice(-3).join(" / ")}`) : e;
  });
  try {
    const { tools, dropped } = await server.tools();
    let called: Visit["call"];
    if (call) {
      if (!tools.some((t) => t.text.name === call.tool)) throw new Error(`${oneLine(call.tool).slice(0, 100)} isn't one of its tools, so nothing was called. Its tools: ${tools.map((t) => oneLine(t.text.name)).join(", ") || "none"}.`);
      try {
        const answer = await server.request("tools/call", { name: call.tool, arguments: call.arguments }, { timeoutMs: 60_000 });
        called = { tool: call.tool, ok: answer.isError !== true, answer };
      } catch (e) { called = { tool: call.tool, ok: false, answer: (e as Error).message }; }
    }
    return {
      name: server.name, version: server.version, protocol: server.protocol,
      tools: tools.map((t) => ({ mark: t.mark, hash: t.hash, ...t.text })), dropped, resources: server.resources,
      started_others: await startedByIt(server.program.child.pid!), said, ...(called ? { call: called } : {}),
    };
  } finally { await server.stop(); }
}
