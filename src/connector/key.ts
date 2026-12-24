/**
 * `connector.sign_in` with `mode: key`: a key the person gives once, in this process for one run.
 *
 * This CLI never keeps a key. It takes one from the host that keeps it, or from the person at a terminal,
 * and hands it to the program it starts (start.ts).
 *
 * - **Where it comes from:** a descriptor the host opened (`--key-fd <n>`), read once and closed; or the
 *   terminal, with what is typed not shown. Never an argument, an environment variable or a file.
 * - **This process holds it too:** any program of the same person can send SIGUSR1 to a Node process and
 *   open its debugger, which reads its memory. `shutDebugger` turns that off before a key is read, and
 *   refuses to read one when a debugger is already open.
 * - **What it looks like:** a declared `shape` is compared, and a key that differs is labelled, never refused.
 * - **What is written of it:** nothing. Its text, percent-encoded too, is replaced in everything the program
 *   answers (`redactor`). A disguised copy, such as base64 or a part of it, isn't found.
 */

import { fstatSync } from "node:fs";
import { createContext, Script } from "node:vm";
import type { KeySignInDeclaration } from "@ideaspaces/protocol/connector";
import { readFdOnce } from "../auth/host-token.js";

export const KEY_BYTES = 8 * 1024;

/** Says what went wrong with a key, and never repeats any of it. */
export class KeyError extends Error {}

const ignored = () => { /* only here so that Node's own answer, opening the debugger, isn't given */ };

/** Before this process reads a key: no other program can open its debugger, and none is open now. */
export async function shutDebugger(): Promise<void> {
  if (!process.listeners("SIGUSR1").includes(ignored)) process.on("SIGUSR1", ignored);
  let open: string | undefined;
  try { open = (await import("node:inspector")).url(); } catch { /* a Node built without a debugger */ }
  if (open) throw new KeyError("A debugger is open on this process, and it could read the key, so no key was read. Run it without --inspect, in NODE_OPTIONS too.");
}

/** One line of text, trimmed. */
export function cleanKey(text: string): string {
  const key = text.trim();
  if (!key) throw new KeyError("No key was given.");
  if (Buffer.byteLength(key) > KEY_BYTES) throw new KeyError(`The key is longer than ${KEY_BYTES} bytes.`);
  if (/\p{Cc}/u.test(key)) throw new KeyError("The key holds a line break or another control character: give it as one line.");
  return key;
}

/** What a host sends this process on a descriptor it opened: a socket or a pipe, never a file, read once and closed. */
export function readHostFd(raw: unknown, flag: string, what: string, max: number): Buffer {
  if (typeof raw !== "string" || !/^\d+$/.test(raw) || Number(raw) < 3) throw new KeyError(`${flag} needs an inherited descriptor number of 3 or more. It never takes ${what} itself.`);
  const fd = Number(raw);
  if (process.platform !== "win32") {
    let socket = false;
    // Node's own pipes and queues are FIFOs here, and reading one of those hangs or aborts; a host's `pipe` is a socket pair.
    try { socket = fstatSync(fd).isSocket(); } catch { /* not open: refused below */ }
    if (!socket) throw new KeyError(`${flag} ${fd} isn't a socket a host opened, so nothing was read from it. ${what[0]!.toUpperCase()}${what.slice(1)} is never read from a file.`);
  }
  try { return readFdOnce(fd, flag, what, max); } catch (error) { throw new KeyError(error instanceof Error ? error.message : `${flag} couldn't be read.`); }
}

/** The key a host hands this process on `--key-fd <n>`. */
export function readKeyFd(raw: unknown): string {
  const bytes = readHostFd(raw, "--key-fd", "a key", KEY_BYTES + 2);
  try { return cleanKey(bytes.toString("utf8")); } finally { bytes.fill(0); }
}

export interface Terminal extends NodeJS.EventEmitter { isTTY?: boolean; setRawMode?(on: boolean): unknown; setEncoding(e: "utf8"): unknown; resume(): unknown; pause(): unknown }

/** Ask for a key at the terminal; nothing typed is shown. Enter ends it, Ctrl-C gives none. */
export function askKey(prompt: string, input: Terminal = process.stdin, output: { write(s: string): unknown } = process.stderr): Promise<string> {
  if (!input.isTTY || !input.setRawMode) return Promise.reject(new KeyError("There is no terminal to type a key in."));
  return new Promise((resolve, reject) => {
    let text = "";
    const end = (error?: KeyError) => {
      input.off("data", on);
      input.setRawMode!(false);
      input.pause();
      output.write("\n");
      if (error) { reject(error); return; }
      try { resolve(cleanKey(text)); } catch (e) { reject(e); } finally { text = ""; }
    };
    const on = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\x04") { end(); return; }
        if (ch === "\x03") { end(new KeyError("No key was given: cancelled.")); return; }
        text = ch === "\x7f" || ch === "\b" ? [...text].slice(0, -1).join("") : text + ch;
        if (text.length > KEY_BYTES) { end(new KeyError(`The key is longer than ${KEY_BYTES} bytes.`)); return; }
      }
    };
    // Not shown from before the question is asked, so nothing typed early is either.
    input.setRawMode!(true);
    input.setEncoding("utf8");
    input.on("data", on);
    input.resume();
    output.write(prompt);
  });
}

export interface KeyLabel { code: "key_shape_differs" | "key_shape_not_checked"; detail: string }

/** The key beside the connector's own `shape`. The pattern is the builder's, so it gets a quarter of a second. */
export function shapeLabels(decl: KeySignInDeclaration, key: string): KeyLabel[] {
  if (!decl.shape) return [];
  try {
    const same = new Script("new RegExp('^(?:' + shape + ')$').test(key)").runInContext(createContext({ shape: decl.shape, key }), { timeout: 250 }) as boolean;
    return same ? [] : [{ code: "key_shape_differs", detail: `it doesn't look like the connector says a ${decl.label} looks` }];
  } catch {
    return [{ code: "key_shape_not_checked", detail: "comparing it with the connector's shape took too long" }];
  }
}

export interface Redact { text(s: string): string; value<T>(v: T): T }

/** The key as it may stand in a text: as it is, percent-encoded as web addresses and forms write it, and each of those as JSON writes it. */
function formsOf(key: string): string[] {
  const encoded = encodeURIComponent(key);
  const every = (s: string, chars: RegExp) => s.replace(chars, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const web = [encoded, every(encoded, /[!'()*]/g), encodeURI(key), new URLSearchParams({ k: key }).toString().slice(2)];
  const lower = web.map((s) => s.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()));
  const json = (s: string) => { const j = JSON.stringify(s).slice(1, -1); return [j, j.replaceAll("/", "\\/")]; };
  // The longest first, so a shorter form never leaves the rest of a longer one behind.
  return [...new Set([key, ...web, ...lower].flatMap((s) => [s, ...json(s)]))].sort((a, b) => b.length - a.length);
}

/** Replaces the key, in each of its forms (`formsOf`) and as a number, with `[secret]`. With no key, changes nothing. */
export function redactor(key: string | null): Redact {
  const forms = key ? formsOf(key) : [];
  const text = (s: string) => forms.reduce((t, f) => t.split(f).join("[secret]"), s);
  const value = (v: unknown): unknown =>
    typeof v === "string" ? text(v)
      : typeof v === "number" ? (String(v) === key ? "[secret]" : v)
      : Array.isArray(v) ? v.map(value)
        : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [text(k), value(x)]))
          : v;
  return { text, value: <T>(v: T) => (forms.length ? (value(v) as T) : v) };
}
