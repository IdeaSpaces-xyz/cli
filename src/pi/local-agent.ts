/**
 * The local-agent bridge — run a turn on a local pi runtime and emit it in the
 * Keeper transcript vocabulary, so every client renders a local turn the same
 * way it renders a remote Keeper turn.
 *
 * Spawn `pi --mode rpc` on the workspace context (cwd) with **both** extensions
 * (`-e pi-is-space -e pi-local-context`), resuming the conversation's pi session
 * (`--session-id <conv> --session-dir <root>/.pi/sessions`) so turns have
 * continuity. pi is an external runtime, shelled like git — no npm coupling. We
 * send one `prompt`, read pi's `AgentEvent` stream off stdout as JSON-lines, and
 * translate it with the SDK's `KeeperTranslator`. The connector-specific
 * `harvestWorkspace` lives here (it knows pi-is-space's tools); the generic fold
 * lives in the SDK.
 *
 * This is the runner behind `conversation send --local`. pi RPC events are
 * top-level JSON objects on stdout, interleaved with command `response` acks and
 * fire-and-forget `extension_ui_request` chrome (setStatus/setWidget) — we feed
 * the agent events to the translator and ignore the rest.
 *
 * First-message naming: if the resumed session is still unnamed, derive a name
 * from this message (heuristic — swappable for a small titling call later) and
 * `set_session_name`. It stays freely updatable by the user or the agent via
 * pi-local-context's `context_conversation`.
 */

import { harvestLocalFiles } from "../local/workspace-files.js";
import { readJsonLines } from "../local/jsonl.js";
import { spawn } from "node:child_process";
import { runtimeCommand } from "../local/runtime-command.js";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  KeeperTranslator,
  type KeeperStreamEvent,
  type PiAgentEvent,
  type ToolInvocation,
} from "@ideaspaces/sdk";
import { launchMapEnv } from "../local/address-read.js";
import { holdOrientation } from "../local/orientation-file.js";
import { discloseLaunch, piStateModel, type ThreadReadReceipt } from "../local/send-options.js";

/** Non-agent stdout kinds we skip (command acks + fire-and-forget UI chrome). */
const NON_AGENT_TYPES = new Set(["response", "extension_ui_request"]);

export { harvestLocalFiles as harvestWorkspace } from "../local/workspace-files.js";

/** The last position an `is_navigate` moved to, for `turn_complete.position`. */
function lastPosition(tools: ToolInvocation[]): string {
  for (let i = tools.length - 1; i >= 0; i--) {
    if (tools[i].name === "is_navigate" && !tools[i].isError) {
      const p = tools[i].args.path;
      if (typeof p === "string") return p;
    }
  }
  return "";
}

/** pi's thinking levels, mirroring `VALID_THINKING_LEVELS` in pi's cli/args.ts
 * (the upstream contract we pass through). `off` explicitly disables reasoning;
 * omitting the flag entirely leaves pi on the model/session default. */
export const PI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

export function isValidPiThinkingLevel(level: string): level is PiThinkingLevel {
  return (PI_THINKING_LEVELS as readonly string[]).includes(level);
}

export interface LocalTurnOptions {
  /** The selected POV root and Pi process cwd. */
  repoPath: string;
  /** The selected material root, independent of the POV. Defaults to repoPath. */
  workingRoot?: string;
  /** The user's message for this turn. */
  message: string;
  /** Explicit name of a new agent-run Pi transcript; never supplied for resume. */
  sessionName?: string;
  /** Extensions to load, in order — pi-is-space (Space) + pi-local-context. */
  extensionPaths: string[];
  /** Skill dirs to load. Separate from extensions: `--extension` loads code but
   * NOT the package's `skills` (pi's loader ignores `manifest.skills`), and a
   * shipped app can't rely on `pi install` writing them into `~/.pi`. Forward
   * them explicitly so the intent-layer skills reach pi. Empty in dev when the
   * user has already `pi install`ed the extensions. */
  skillPaths?: string[];
  /** Child agent launches may load only explicitly forwarded skills, not Pi discovery. */
  disableSkillDiscovery?: boolean;
  /** Conversation id = pi session id; reported in `message_start`, resumed each turn. */
  conversationId: string;
  /** Where pi stores/looks up sessions — the context's gitignored session dir. */
  sessionDir: string;
  /** Keeper model-tier label for the events. Default "local". */
  modelTier?: string;
  /** File-first Map rendered as user-authored navigation data for this launch. */
  mapOrientation?: string;
  /** Where the orientation is when it is too large for an argument: `runLocalTurn` writes it, `buildPiArgs` names it (Pi reads a file path given to `--append-system-prompt`). */
  orientationFile?: string;
  /** The launch Map's absolute path: the default Map for address reads in the session. */
  mapPath?: string;
  /** Validated local working coordinates; appended to orientation, never to user messages. */
  launchOrientation?: string;
  /** pi model pattern (`--model`), if overriding pi's configured default. */
  piModel?: string;
  /** pi thinking level (`--thinking`), if overriding the model/session default.
   * Omitted → pi keeps its default; one of {@link PI_THINKING_LEVELS} otherwise. */
  thinkingLevel?: PiThinkingLevel;
  /** Project-resource trust. Defaults to saved trust; explicit passes -a to approve all project resources. */
  trust?: "saved" | "explicit";
  /** pi executable. Default "pi" (from PATH). */
  piBin?: string;
  /** Abort the turn (SIGINT/desktop kill) — kills pi and emits `cancelled`. */
  signal?: AbortSignal;
  /** Read receipt of Thread context provided to the agent. */
  threadReceipt?: ThreadReadReceipt;
}

/** A conversation name derived from the first message — first non-empty line,
 * whitespace-collapsed, capped. Swappable for a small titling call later. */
export function deriveConversationName(message: string): string {
  const line = message.split("\n").find((l) => l.trim()) ?? message;
  const clean = line.replace(/\s+/g, " ").trim();
  if (!clean) return "Untitled";
  return clean.length > 60 ? `${clean.slice(0, 57)}…` : clean;
}

/** Ensure the session dir exists and can never be committed (self-ignoring),
 * so conversation logs stay local working process regardless of repo config. */
function ensureSessionDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  const ignore = join(dir, ".gitignore");
  if (!existsSync(ignore)) writeFileSync(ignore, "*\n");
}

/**
 * The `pi --mode rpc` argv for a turn. Pure, so the extension/skill/model
 * wiring is unit-testable. Skills ride `--skill` separately from `--extension`
 * because pi's loader doesn't register a package's `manifest.skills` — a shipped
 * app forwards the skill dirs explicitly (dev leaves them empty, `pi install`ed).
 */
export function buildPiArgs(opts: LocalTurnOptions): string[] {
  const args = [
    "--mode", "rpc",
    "--session-id", opts.conversationId,
    "--session-dir", opts.sessionDir,
  ];
  if (opts.trust === "explicit") args.push("-a");
  if (opts.sessionName) args.push("--name", opts.sessionName);
  // The extensions we pass are authoritative: a local turn must load exactly
  // these (the desktop's bundled, pinned set), NOT also whatever the user has
  // globally `pi install`ed — the same extension loaded twice hard-errors on
  // tool-name conflicts. `--no-extensions` disables discovery of global/project
  // extensions while explicit `--extension` paths still load (pi's documented
  // behavior; resource-loader gates on `noExtensions`). Only when we actually
  // provide extensions — otherwise we'd suppress everything and load none.
  if (opts.extensionPaths.length) args.push("--no-extensions");
  for (const ext of opts.extensionPaths) args.push("--extension", ext);
  // Pi --no-skills suppresses user and target-project discovery while explicit
  // --skill paths still load. A child must not gain skills its parent did not pass.
  if (opts.disableSkillDiscovery) args.push("--no-skills");
  for (const skill of opts.skillPaths ?? []) args.push("--skill", skill);
  const orientation = [opts.mapOrientation, opts.launchOrientation].filter(Boolean).join("\n\n");
  if (opts.orientationFile) args.push("--append-system-prompt", opts.orientationFile);
  else if (orientation) args.push("--append-system-prompt", orientation);
  if (opts.piModel) args.push("--model", opts.piModel);
  if (opts.thinkingLevel) args.push("--thinking", opts.thinkingLevel);
  return args;
}

/** Strict LF-only JSONL framing required by Pi RPC — the shared reader in
 * `src/local/jsonl.ts`, kept under its RPC name here. */
export const readRpcLines = readJsonLines;

function terminalExit(
  translator: KeeperTranslator,
  aborted: boolean,
  spawnError: Error | undefined,
  stderr: string,
  bin: string,
  conversationId: string,
  retryError?: string,
  err?: unknown,
): KeeperStreamEvent | undefined {
  if (translator.isEnded) return undefined;
  if (aborted) return translator.cancelled("aborted");
  if (spawnError) return translator.error("pi_exit", `Could not start ${bin}: ${spawnError.message}`);
  const streamErr = err instanceof Error && (err as { code?: string }).code !== "ERR_STREAM_PREMATURE_CLOSE" && err.message !== "Premature close"
    ? err.message
    : undefined;
  const detail = [retryError ? `prior provider failure: ${retryError}` : undefined, streamErr, stderr.trim() || undefined].filter(Boolean).join("; ") || "no terminal event";
  return translator.error("pi_exit", `${bin} exited without completing the turn (${detail}). Resume conversation ${conversationId} at the same POV to continue its last step.`);
}

/**
 * Run one local turn, yielding Keeper stream events as they arrive. Resumes the
 * conversation's pi session for continuity. Ends after `turn_complete`
 * (agent_end), `cancelled` (abort), or `error` (failed prompt / pi exit).
 */
export async function* runLocalTurn(opts: LocalTurnOptions): AsyncGenerator<KeeperStreamEvent> {
  // Past what an argument takes the orientation is a file Pi reads; it goes when the turn does.
  const held = holdOrientation([opts.mapOrientation, opts.launchOrientation]);
  try { yield* runLocalTurnWith({ ...opts, ...(held.file ? { orientationFile: held.file } : {}) }); } finally { held.release(); }
}

async function* runLocalTurnWith(opts: LocalTurnOptions): AsyncGenerator<KeeperStreamEvent> {
  const modelTier = opts.modelTier ?? "local";
  // Captured at agent_end (when harvest runs) so we can patch position on the
  // way out — the translator snapshots its config, so we can't feed it lazily.
  let turnTools: ToolInvocation[] = [];
  const translator = new KeeperTranslator({
    conversationId: opts.conversationId,
    modelTier,
    harvestWorkspace: (tools) => {
      turnTools = tools;
      return harvestLocalFiles(tools, opts.repoPath, opts.workingRoot);
    },
  });

  ensureSessionDir(opts.sessionDir);

  const args = buildPiArgs(opts);
  const bin = opts.piBin ?? "pi";
  const env = launchMapEnv(process.env, opts.mapPath);
  const command = runtimeCommand(bin, args, env, opts.repoPath);
  const pi = spawn(command.command, command.args, {
    cwd: opts.repoPath,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });

  let stderr = "";
  pi.stderr.on("data", (d) => {
    stderr += String(d);
  });
  let spawnError: Error | undefined;
  pi.on("error", (err) => {
    spawnError = err;
  });

  let aborted = false;
  const onAbort = (): void => {
    aborted = true;
    try {
      pi.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  };
  if (opts.signal) {
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener("abort", onAbort, { once: true });
  }

  // Ask whether the session is already named before we prompt, so we can derive
  // a first-message name only for a fresh conversation.
  let sessionName: string | undefined;
  // The model Pi resolved for this session, as Pi reports it — not the --model pattern.
  let observedModel: string | null = null;
  let retryError: string | undefined;
  const send = (obj: Record<string, unknown>): void => {
    try {
      pi.stdin.write(`${JSON.stringify(obj)}\n`);
    } catch {
      /* pi gone */
    }
  };
  send({ type: "get_state", id: "__state" });
  // This is a pre-turn RPC handshake, not a turn deadline. A silent child must
  // not hold a topic launch forever without starting a conversation.
  let nameStateTimedOut = false;
  let nameStateTimer: NodeJS.Timeout | undefined;
  let nameStateKillTimer: NodeJS.Timeout | undefined;
  if (opts.sessionName) {
    nameStateTimer = setTimeout(() => {
      nameStateTimedOut = true;
      pi.kill("SIGTERM");
      nameStateKillTimer = setTimeout(() => pi.kill("SIGKILL"), 2_000);
      nameStateKillTimer.unref();
      pi.stdout.destroy(); // unblock the RPC reader even if the child ignores SIGTERM
    }, 10_000);
  }
  // Confirm Pi accepted the explicit name before starting a turn. A rejected
  // --name must not become a successful unnamed run.
  if (!opts.sessionName) send({ type: "prompt", message: opts.message, id: "p1" });

  try {
    for await (const line of readRpcLines(pi.stdout)) {
      const text = line.trim();
      if (!text) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(text);
      } catch {
        continue; // non-JSON stdout noise
      }
      const type = typeof msg.type === "string" ? msg.type : "";
      // Pi emits agent_end between a retryable provider failure and its own
      // continuation. This is NOT a completed turn. Keep the same RPC child,
      // session and tool history while Pi retries with its bounded backoff.
      if (type === "agent_end" && msg.willRetry === true) {
        const messages = Array.isArray(msg.messages) ? msg.messages : [];
        const lastAssistant = [...messages].reverse().find((m) => m && typeof m === "object" && m.role === "assistant");
        retryError = typeof lastAssistant?.errorMessage === "string" ? lastAssistant.errorMessage : "provider request failed";
        continue;
      }
      if (type === "auto_retry_end") {
        if (msg.success === true) retryError = undefined;
        else if (msg.success === false) {
          // Pi may settle a cancelled/exhausted backoff without another
          // agent_end. Without this terminal the headless RPC child stays open
          // indefinitely after willRetry, and the launcher sees neither result.
          if (aborted) yield translator.cancelled("aborted");
          else yield translator.error("pi_error", String(msg.finalError ?? retryError ?? "Pi provider retry failed"));
          return;
        }
      }
      if (NON_AGENT_TYPES.has(type)) {
        if (type === "response" && msg.command === "get_state" && opts.sessionName) {
          if (nameStateTimer) clearTimeout(nameStateTimer);
          nameStateTimer = undefined;
        }
        if (type === "response" && msg.command === "get_state" && msg.success === false && opts.sessionName) {
          yield translator.error("pi_session_name", `Pi could not verify the requested session name: ${String(msg.error ?? "get_state failed")}; no turn was started.`);
          return;
        }
        if (type === "response" && msg.command === "get_state" && msg.success !== false) {
          const data = msg.data as { sessionName?: string } | undefined;
          sessionName = data?.sessionName;
          observedModel = piStateModel(data);
          if (opts.sessionName) {
            if (sessionName !== opts.sessionName) {
              yield translator.error("pi_session_name", `Pi did not retain the requested session name ${JSON.stringify(opts.sessionName)}; no turn was started.`);
              return;
            }
            send({ type: "prompt", message: opts.message, id: "p1" });
          }
        }
        if (type === "response" && msg.success === false && msg.command === "prompt") {
          yield translator.error("pi_error", String(msg.error ?? "prompt failed"));
          return;
        }
        continue; // command acks + UI chrome
      }
      for (const ke of translator.translate(msg as unknown as PiAgentEvent)) {
        if (ke.type === "message_start") {
          // Pi has no --add-dir or purpose tool allowlist: report only actual grants.
          yield discloseLaunch(ke, {
            cwd: opts.repoPath, added_dirs: [], permission_mode: null,
            allowed_tools: null, runtime: "pi", model: opts.piModel ?? ke.model_tier,
            model_requested: opts.piModel ?? null, model_observed: observedModel,
            extensions: opts.extensionPaths, trust: opts.trust === "saved" ? "saved" : "explicit",
            thread: opts.threadReceipt,
          });
          continue;
        }
        // Fill position from the turn's last navigate (translator can't do it lazily).
        if (ke.type === "turn_complete") ke.result.position = lastPosition(turnTools);
        yield ke;
      }
      if (type === "agent_end") {
        // Name a still-unnamed conversation from its first message before we exit.
        if (!opts.sessionName && (!sessionName || !sessionName.trim())) {
          send({ type: "set_session_name", name: deriveConversationName(opts.message), id: "__name" });
          await new Promise((r) => setTimeout(r, 250)); // let pi persist it
        }
        return;
      }
    }
    // stdout closed without a terminal event.
    if (nameStateTimedOut) {
      yield translator.error("pi_session_name", "Pi did not answer get_state within 10 seconds; no turn was started. Check the Pi runtime and retry.");
      return;
    }
    const exit = terminalExit(translator, aborted, spawnError, stderr, bin, opts.conversationId, retryError);
    if (exit) yield exit;
  } catch (err) {
    if (nameStateTimedOut) {
      yield translator.error("pi_session_name", "Pi did not answer get_state within 10 seconds; no turn was started. Check the Pi runtime and retry.");
      return;
    }
    const exit = terminalExit(translator, aborted, spawnError, stderr, bin, opts.conversationId, retryError, err);
    if (exit) yield exit;
  } finally {
    if (nameStateTimer) clearTimeout(nameStateTimer);
    if (nameStateKillTimer) clearTimeout(nameStateKillTimer);
    opts.signal?.removeEventListener("abort", onAbort);
    try {
      pi.stdin.end();
    } catch {
      /* already closed */
    }
    pi.kill("SIGTERM");
  }
}
