import { parseFrontmatter } from "@ideaspaces/protocol";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { KeeperStreamEvent } from "@ideaspaces/sdk";
import type { LocalMessageStartEvent } from "../local/send-options.js";
import { configDir } from "../auth/config-dir.js";
import { discoverAgentReach } from "../local/agent-reach.js";
import { CLAUDE_HANDOVER_TOOLS, CLAUDE_READ_TOOLS } from "../local/claude-tool-policy.js";
import { preferredContractSource } from "../contract-source.js";
import { loadMapNote } from "../local/map-note.js";
import { capFor, launchSizeError, launchSizes, loadLaunchMap, MAX_LAUNCH_BYTES, renderPovOrientation } from "../local/launch-text.js";
import type { LocalSendOptions } from "../local/send-options.js";
import { mapContextDir } from "../local/space-map.js";
import { enteredThroughRoot, isContained } from "../local/contained-path.js";
import { prepareHostedThreadLaunch, prepareThreadLaunch, withThreadSnapshot, type HostedThreadLaunch, type PinnedThreadLaunch } from "../local/thread-launch.js";
import { appendPost, isHostedThreadTarget } from "../local/threads.js";
import { formatMapAgentsText, projectMapAgents } from "../local/map-agents.js";
import { agentRunCapabilities, formatAgentRunCapabilities } from "../local/agent-capabilities.js";
import {
  agentDisplayName,
  deriveTask,
  formatAgentRunsText,
  getAgentRun,
  listAgentRuns,
  recordAgentRun,
  resolveParentId,
  type AgentRunRecord,
  type AgentRunStatus,
} from "../local/agent-runs.js";
import {
  resolveAgentPov,
  revalidateAgentPov,
  validateAgentPov,
  type AgentPovErrorCode,
  type AgentPovResult,
  type InvalidAgentPov,
  type ValidAgentPov,
  type ValidateAgentPovOptions,
} from "../local/agent-pov.js";
import { createOutput, type Output } from "../output.js";
import type { LocalConversationOps } from "./conversation.js";
import {
  DEFAULT_LOCAL_RUNTIME,
  isLocalRuntime,
  LOCAL_RUNTIMES,
  type LocalRuntime,
} from "../local/runtime.js";
import type { CommandDef, GlobalFlags } from "../types.js";

export {
  resolveAgentPov,
  revalidateAgentPov,
  validateAgentPov,
  type AgentPovErrorCode,
  type AgentPovResult,
  type InvalidAgentPov,
  type ValidAgentPov,
  type ValidateAgentPovOptions,
};

type Flags = Record<string, string | boolean>;

// Both child Pi RPC and Claude Code receive orientation via
// --append-system-prompt argv; both adapters pass the message to this CLI on
// --message argv before the CLI relays it to the child via RPC/stdin. Reserve
// room for executable paths and runtime flags on Windows.
const MAX_MESSAGE_BYTES = 8 * 1024;

function flagString(flags: Flags, name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const RUN_ARGS = "<pov> --message <text> [--task <text>] [--runtime pi|claude] [--model <name>] [--parent <id>] [--parent-tool-use-id <id>] [--run-id <id>] [--pi-thinking <level>] [--pi-trust saved|explicit] [--topic <Pi session name>] --ext <paths> (required for Pi) [--skill <dirs>] [--claude-effort <level>] [--permission-mode <mode>] [--read-only] [--reach <dir> ...] [--map <note>] [--conversation <id>] [--thread <path|x_id> [--thread-map <note> --thread-member <ordinal>]] [--json]";
export const RUN_USAGE = `ideaspaces agent run ${RUN_ARGS}`;

export const RUNS_USAGE =
  "ideaspaces agent runs [--parent <id>] [--agent <path>] [--limit <n>] [--json]";

export const RECORD_ARGS =
  "--run-id <id> [--parent <id>] [--parent-tool-use-id <id>] [--agent <path>] [--task <text>] [--message <text>] [--harness pi|claude] [--model <name>] [--model-requested <name>] [--model-observed <name>] [--conversation <id>] [--status running|completed|failed|interrupted|cancelled] [--started <iso>] [--ended <iso>] [--json]";
export const RECORD_USAGE = `ideaspaces agent record ${RECORD_ARGS}`;

export const LIST_USAGE =
  "ideaspaces agent list --map <file> [--json]";

export const CAPABILITIES_USAGE = "ideaspaces agent capabilities [--json]";

export const USAGE =
  `ideaspaces agent <run|runs|record|list|capabilities> … (run ${RUN_ARGS}; runs [--parent <id>] [--agent <path>] [--limit <n>] [--json]; record ${RECORD_ARGS}; list --map <file> [--json]; capabilities [--json])`;

export interface AgentDefaults {
  runtime?: LocalRuntime;
  model?: string;
  pi_model?: string;
  claude_model?: string;
}

/**
 * Read the default runtime and model declared in the POV's Agreement or Foundation frontmatter,
 * following standard CLI contract precedence via `preferredContractSource`.
 */
export function readAgentDefaults(povPath: string): AgentDefaults {
  const available = [
    ...(existsSync(join(povPath, "_agent", "agreement.md")) ? ["agreement" as const] : []),
    ...(existsSync(join(povPath, "_agent", "foundation.md")) ? ["foundation" as const] : []),
  ];
  const source = preferredContractSource(available);
  if (!source) return {};

  const contractPath = join(povPath, "_agent", `${source}.md`);

  try {
    const content = readFileSync(contractPath, "utf-8");
    const fm = parseFrontmatter(content);
    if (!fm || typeof fm !== "object") return {};

    const defaults: AgentDefaults = {};
    if (typeof fm.runtime === "string" && isLocalRuntime(fm.runtime.trim())) {
      defaults.runtime = fm.runtime.trim() as LocalRuntime;
    }
    if (typeof fm.model === "string" && fm.model.trim()) {
      defaults.model = fm.model.trim();
    }
    if (typeof fm.claude_model === "string" && fm.claude_model.trim()) {
      defaults.claude_model = fm.claude_model.trim();
    }
    if (typeof fm.pi_model === "string" && fm.pi_model.trim()) {
      defaults.pi_model = fm.pi_model.trim();
    }
    return defaults;
  } catch {
    return {};
  }
}

async function cmdRun(
  args: string[],
  flags: Flags,
  local: LocalConversationOps,
  output: Output,
  jsonMode: boolean,
): Promise<number> {
  const povArg = args[0];
  if (!povArg) {
    output.error(`Usage: ${RUN_USAGE}`);
    return 1;
  }

  const message = typeof flags.message === "string" ? flags.message : undefined;
  if (!message) {
    output.error("A message is required: --message <text>");
    return 1;
  }
  if (Buffer.byteLength(message) > MAX_MESSAGE_BYTES) {
    output.error("Agent launch message exceeds 8 KiB; use a shorter instruction or point to a local Note.");
    return 1;
  }

  const povResult = validateAgentPov(povArg);
  if (!povResult.valid) {
    output.error(povResult.message);
    return 1;
  }
  const povPath = povResult.path; // validateAgentPov returns the realpath, including symlinked ancestors
  // The selected contract, not the caller's SessionStart, owns this child POV.
  // Child hooks may also run, but launch must be grounded even when that
  // other harness has no IdeaSpaces plugin installed yet.
  let povOrientation: string;
  try {
    // An Agreement is never cut, and its size alone never refuses a launch (v26 V3): past 10 KB it says so on its header. Only
    // the runtime's own bound, the command line it takes the orientation on, refuses; preflight before reading it into memory.
    const size = statSync(povResult.contractPath).size;
    if (size > MAX_LAUNCH_BYTES) {
      output.error(`Selected POV Agreement is ${size} bytes, past the ${MAX_LAUNCH_BYTES} a runtime takes on its command line on this system; it can't start. Close what is settled in it to one line and a link, then launch again.`);
      return 1;
    }
    const contract = readFileSync(povResult.contractPath, "utf8");
    povOrientation = renderPovOrientation({ path: povPath, contractType: povResult.contractType }, contract);
  } catch (err) {
    output.error(`Could not read the selected POV contract: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }

  let thread: PinnedThreadLaunch | HostedThreadLaunch | undefined;
  if (["thread", "thread-map", "thread-member"].some((key) => flags[key] !== undefined)) {
    const path = flagString(flags, "thread");
    const map = flagString(flags, "thread-map");
    const member = flagString(flags, "thread-member");
    if (!path) {
      output.error("A local Thread launch requires --thread <path> --thread-map <authored-note> --thread-member <ordinal>; a path alone has no pin. Use `threads open <path> --map <note> --member <ordinal>` to check the authored selection.");
      return 1;
    }
    if (isHostedThreadTarget(path)) {
      if (flags["thread-map"] !== undefined || flags["thread-member"] !== undefined) {
        output.error("Hosted Thread launches use --thread <x_id> alone; omit --thread-map and --thread-member.");
        return 1;
      }
      try {
        thread = await prepareHostedThreadLaunch(povPath, path);
      } catch (err) {
        output.error(`Cannot launch from hosted Thread: ${err instanceof Error ? err.message : String(err)}`);
        return 1;
      }
    } else {
      if (!map || member === undefined) {
        output.error("A local Thread launch requires --thread <path> --thread-map <authored-note> --thread-member <ordinal>; a path alone has no pin. Use `threads open <path> --map <note> --member <ordinal>` to check the authored selection.");
        return 1;
      }
      try {
        thread = prepareThreadLaunch(povPath, path, map, member);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        output.error(`Cannot launch from local Thread: ${detail.replace(/--member\b/g, "--thread-member").replace(/--map\b/g, "--thread-map")}`);
        return 1;
      }
    }
  }

  // The Map goes in the same argv as the Agreement and the frame, so the cap counts it: the Map takes
  // the room they leave. When the pinned post is also a member of the Map, the Map does not read it twice.
  // The check reads the Map once here and `local.send` reads it again with the budget found. Both read
  // at the Map's pins, so the bytes agree; passing the text through would widen LocalSendOptions for both runtimes.
  let launchMap: LocalSendOptions["launchMap"];
  if (thread) {
    try {
      if (thread.kind === "local" && typeof flags.map === "string" && flags.map.trim()) {
        // The cap gives way to the core as `threads launch-text`'s does: the Agreements and the Note whole, the Map in what is left.
        const loaded = await loadLaunchMap(flags.map, povPath, { pov: povOrientation, frame: thread.orientation, loadedAsNote: thread.citation,
          max: Math.min(MAX_LAUNCH_BYTES, capFor({ pov: povOrientation, frame: thread.orientation })) });
        launchMap = { budget: loaded.budget, loadedAsNote: thread.citation };
      } else {
        // Deliberate: a hosted Thread with --map, and a Space-only --map launch, are not counted against the cap (unchanged by this check).
        // Nothing here gives way, so only the runtime's bound refuses.
        const tooLarge = launchSizeError(launchSizes({ pov: povOrientation, frame: thread.orientation }), MAX_LAUNCH_BYTES);
        if (tooLarge) throw new Error(tooLarge);
      }
    } catch (err) {
      output.error(err instanceof Error ? err.message : String(err));
      return 1;
    }
  }
  const currentPov = revalidateAgentPov(povPath);
  if (!currentPov.valid || currentPov.contractPath !== povResult.contractPath) {
    output.error("Selected POV contract moved or became invalid before launch; select it again.");
    return 1;
  }

  const defaults = readAgentDefaults(povPath);

  let runtime: LocalRuntime;
  if (flags.runtime !== undefined && flags.runtime !== false) {
    if (typeof flags.runtime !== "string" || !isLocalRuntime(flags.runtime)) {
      output.error(
        `Unknown local runtime "${String(flags.runtime)}". Valid values: ${LOCAL_RUNTIMES.join(", ")}`,
      );
      return 1;
    }
    runtime = flags.runtime;
  } else if (defaults.runtime) {
    runtime = defaults.runtime;
  } else {
    runtime = DEFAULT_LOCAL_RUNTIME;
  }

  let model: string | undefined;
  if (typeof flags.model === "string" && flags.model.trim()) {
    model = flags.model.trim();
  } else if (runtime === "pi" && typeof flags["pi-model"] === "string" && flags["pi-model"].trim()) {
    model = flags["pi-model"].trim();
  } else if (runtime === "claude" && typeof flags["claude-model"] === "string" && flags["claude-model"].trim()) {
    model = flags["claude-model"].trim();
  } else if (defaults.model) {
    model = defaults.model;
  } else if (runtime === "pi" && defaults.pi_model) {
    model = defaults.pi_model;
  } else if (runtime === "claude" && defaults.claude_model) {
    model = defaults.claude_model;
  }

  if (flags.topic !== undefined) {
    if (runtime !== "pi") {
      output.error("--topic names a new Pi session only; Claude naming is not supported.");
      return 1;
    }
    if (flags.conversation !== undefined) {
      output.error("--topic names a new Pi session only; omit it when resuming --conversation.");
      return 1;
    }
    if (typeof flags.topic !== "string" || !flags.topic.trim() || flags.topic.includes("\0") || flags.topic.trim().length > 200) {
      output.error("--topic requires non-empty text without NUL bytes, at most 200 characters.");
      return 1;
    }
  }

  const selectedPaths: { ext: string[]; skill: string[] } = { ext: [], skill: [] };
  if (runtime === "claude" && (flags.ext !== undefined || flags.skill !== undefined)) {
    output.error("Pi --ext and --skill paths are unavailable under Claude; choose --runtime pi or omit them.");
    return 1;
  }
  if (runtime === "pi") {
    if (typeof flags.ext !== "string" || !flags.ext.split(",").some((path) => path.trim())) {
      output.error("Pi child launch needs explicit trusted extension paths; no child was started.\nPass --ext <pi-is-space-path,pi-local-context-path> (and --skill <dirs> if needed). Relative paths resolve from the selected POV. Installed packages and IDEASPACES_PI_EXTENSIONS do not authorize an agent run.");
      return 1;
    }
    if (flags.skill !== undefined && typeof flags.skill !== "string") {
      output.error("Pi child skills require --skill <comma-separated-dirs>; a bare flag selects nothing.");
      return 1;
    }
    // A path selected from inside the child repo cannot smuggle executable code
    // through a symlink outside it. Explicit external paths are caller-selected,
    // never inferred from the repo's declarations.
    for (const key of ["ext", "skill"] as const) {
      if (typeof flags[key] !== "string") continue;
      for (const raw of flags[key].split(",").map((s) => s.trim()).filter(Boolean)) {
        const path = isAbsolute(raw) ? raw : resolve(povPath, raw);
        if (!existsSync(path)) {
          output.error(`Refusing ${key} path ${raw}: path not found. Select an installed, reviewed path before launch.`);
          return 1;
        }
        try {
          const canonical = realpathSync.native(path);
          if (enteredThroughRoot(povPath, path) && !isContained(povPath, canonical)) {
            throw new Error("escapes the selected POV");
          }
          selectedPaths[key].push(canonical);
        } catch (err) {
          output.error(`Refusing ${key} path ${raw}: ${err instanceof Error ? err.message : String(err)}. Select an explicit reviewed path instead.`);
          return 1;
        }
      }
    }
  }
  if (flags["session-dir"] !== undefined) {
    output.error("agent run uses the selected POV's session directory; --session-dir cannot redirect its transcript.");
    return 1;
  }
  if (flags.conversation !== undefined) {
    if (typeof flags.conversation !== "string" || !flags.conversation.trim()) {
      output.error("Resume requires --conversation <existing-id> at the selected POV.");
      return 1;
    }
    if (!local.canResume?.(povPath, flags.conversation, runtime)) {
      output.error(`No verified nonempty ${runtime} conversation ${flags.conversation} at the selected POV (${povPath}). Start a new turn without --conversation, or use an id from conversations --local --runtime ${runtime} --context <pov>.`);
      return 1;
    }
    const resumePov = revalidateAgentPov(povPath);
    if (!resumePov.valid || resumePov.contractPath !== povResult.contractPath) {
      output.error("Selected POV contract changed before resume; select it again.");
      return 1;
    }
  }

  const forwardFlags: Flags = {
    ...flags,
    local: true,
    context: povPath,
    runtime,
    message,
  };
  // `agent run` has already validated and rendered the Thread. Do not ask the
  // underlying conversation send to launch it again (double context, double fetch).
  delete forwardFlags.thread;
  delete forwardFlags["thread-map"];
  delete forwardFlags["thread-member"];
  // Keep Desktop's legacy conversation-send default intact, but never approve
  // an agent run's Pi project resources merely because the CLI was invoked.
  if (runtime === "pi" && flags["pi-trust"] === undefined) forwardFlags["pi-trust"] = "saved";

  if (flags.reach === true) {
    output.error("--reach requires a directory path: --reach <dir>");
    return 1;
  }
  if (runtime === "pi" && (flags["read-only"] === true || flags["claude-effort"] !== undefined || flags["permission-mode"] !== undefined || flags.reach !== undefined)) {
    output.error("Claude read-only, effort, reach, and permission mode are unavailable under Pi. Choose --runtime claude or omit them.");
    return 1;
  }
  if (runtime === "claude" && flags["permission-mode"] === "bypassPermissions") {
    output.error("agent run does not permit --permission-mode bypassPermissions; use --permission-mode acceptEdits (default).");
    return 1;
  }
  if (runtime === "claude" && flags["permission-mode"] === "auto") {
    output.error("Claude Code cannot reliably set auto by --permission-mode flag in supported headless versions. Use acceptEdits or configure auto in Claude Code settings outside agent run.");
    return 1;
  }
  if (runtime === "claude" && (flags["pi-thinking"] !== undefined || flags["pi-trust"] !== undefined)) {
    output.error("Pi thinking and trust policy are unavailable under Claude; use --claude-effort if supported.");
    return 1;
  }

  if (model) {
    if (runtime === "pi") {
      forwardFlags["pi-model"] = model;
    } else if (runtime === "claude") {
      forwardFlags["claude-model"] = model;
    }
  }

  const noReach = { addedDirs: [] as string[], errors: [] as string[], warnings: [] as string[] };
  const reachResult = runtime === "claude" ? discoverAgentReach({
    povPath,
    mapFlag: flagString(flags, "map"),
    reachFlag: Array.isArray(flags.reach) || typeof flags.reach === "string" ? flags.reach : undefined,
    cwd: process.cwd(),
  }) : noReach;
  if (reachResult.errors.length > 0) {
    for (const err of reachResult.errors) output.error(err);
    return 1;
  }
  for (const warning of reachResult.warnings) output.log(`Reach warning: ${warning}`);
  if (runtime === "claude") output.progress(`Claude ${flags["read-only"] === true ? "read-only" : "writable"} reach: ${[povPath, ...reachResult.addedDirs].join(", ")}`);

  // Pass the vetted realpaths, not names or symlinks that could move before spawn.
  const launchOptions = {
    extensionPaths: [...new Set(selectedPaths.ext)],
    skillPaths: [...new Set(selectedPaths.skill)],
    addedDirs: runtime === "claude" ? reachResult.addedDirs : [],
    ...(runtime === "claude" ? { allowedTools: flags["read-only"] === true ? [...CLAUDE_READ_TOOLS] : [...CLAUDE_HANDOVER_TOOLS] } : {}),
    agentRun: true,
    resumeOnly: flags.conversation !== undefined,
  };

  const parentId = resolveParentId(flagString(flags, "parent"), process.cwd());
  const parentToolUseId = flagString(flags, "parent-tool-use-id") ?? process.env.PARENT_TOOL_USE_ID ?? null;
  const runId = flagString(flags, "run-id") ?? process.env.IDEASPACES_RUN_ID ?? `run-${randomUUID()}`;
  const task = flagString(flags, "task") ?? deriveTask(message, process.cwd());

  const runRecord: AgentRunRecord = {
    run_id: runId,
    parent_id: parentId,
    parent_tool_use_id: parentToolUseId,
    agent: povPath,
    task,
    harness: runtime,
    model: model ?? null,
    model_requested: model ?? null,
    model_observed: null,
    conversation_id: flags.conversation ? String(flags.conversation) : null,
    status: "running",
    started_at: new Date().toISOString(),
    ended_at: null,
  };
  // Bookkeeping must never crash the run
  recordAgentRun(runRecord);

  function finishRun(status: AgentRunRecord["status"]) {
    if (runRecord.ended_at === null) {
      runRecord.status = status;
      runRecord.ended_at = new Date().toISOString();
      // Bookkeeping must never crash the run
      recordAgentRun(runRecord);
    }
  }

  let terminalType: "turn_complete" | "error" | "cancelled" | undefined;
  let sawMessageStart = false;
  function handleRunEvent(event: KeeperStreamEvent): KeeperStreamEvent {
    if (event.type === "message_start") {
      sawMessageStart = true;
      const msgStart = event as LocalMessageStartEvent;
      if (typeof msgStart.conversation_id === "string") runRecord.conversation_id = msgStart.conversation_id;
      if (msgStart.model_observed !== undefined) {
        runRecord.model_observed = msgStart.model_observed;
        if (msgStart.model_observed) runRecord.model = msgStart.model_observed;
      }
      if (msgStart.model_requested !== undefined) runRecord.model_requested = msgStart.model_requested;
      recordAgentRun(runRecord);
    } else if (event.type === "turn_complete") {
      terminalType = "turn_complete";
      finishRun("completed");
    } else if (event.type === "error") {
      terminalType = "error";
      finishRun("failed");
    } else if (event.type === "cancelled") {
      terminalType = "cancelled";
      finishRun("cancelled");
    }
    return event;
  }

  let onEvent = handleRunEvent;
  if (thread && thread.kind !== "hosted") {
    let snapshotWritten = false;
    const baseOnEvent = onEvent;
    onEvent = (event) => {
      let current = event;
      if (event.type === "turn_complete") {
        try {
          if (snapshotWritten) throw new Error("Runtime emitted a second completion; refusing a duplicate Thread snapshot.");
          const response = event.result.response;
          if (!response?.trim()) throw new Error("Agent completed without a closing response.");
          const { post, path } = appendPost(thread.directory, {
            body: response, author: thread.agentName, name: `Snapshot — ${thread.agentName}`,
            summary: response.split("\n").map((line) => line.trim()).find(Boolean)?.slice(0, 200),
            // A post carrying a Map is the Thread's current Map (protocol 0.33.0); `snapshot` is a legacy kind no writer writes.
            kind: "post", replyTo: [thread.parentId], map: thread.citation,
          });
          snapshotWritten = true;
          output.progress(`Thread snapshot: ${path}`);
          current = withThreadSnapshot(event, post.id, path);
        } catch (err) {
          // A failed snapshot must be visible to both the stream and the run
          // record, not converted by the adapter without this handler seeing it.
          current = { type: "error", error_type: "thread_snapshot", message: `Run completed but Thread snapshot was not appended: ${err instanceof Error ? err.message : String(err)}` };
        }
      }
      return baseOnEvent(current);
    };
  }

  const extraOrientation = thread ? `${povOrientation}\n\n${thread.orientation}` : povOrientation;
  const onSig = (sig: NodeJS.Signals) => {
    finishRun("interrupted");
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    process.kill(process.pid, sig);
  };
  const onSigInt = () => onSig("SIGINT");
  const onSigTerm = () => onSig("SIGTERM");
  process.once("SIGINT", onSigInt);
  process.once("SIGTERM", onSigTerm);

  let exitCode = 1;
  let lastLocalError: string | undefined;
  const runOutput: Output = { ...output, error(message) { lastLocalError = message; output.error(message); } };
  function emitTerminalError(errorType: string, message: string): void {
    if (jsonMode) process.stdout.write(`${JSON.stringify({ type: "error", error_type: errorType, message })}\n`);
    else output.error(`${errorType}: ${message}`);
  }
  try {
    exitCode = await local.send(forwardFlags, runOutput, {
      ...launchOptions,
      extraOrientation,
      launchMap,
      threadReceipt: thread?.receipt,
      onEvent,
    });
    if (!terminalType) {
      if (!sawMessageStart && lastLocalError && exitCode !== 0) {
        // Runtime preflight refused before an agent turn existed. Its stderr
        // already names the repair; don't mislabel it as a dropped run.
        exitCode = 1;
      } else {
        const resume = runRecord.conversation_id
          ? `Resume conversation ${runRecord.conversation_id} at the same POV to continue its last step.`
          : "No conversation was started; check the local runtime and retry the launch.";
        const message = `Local runtime exited (code ${exitCode}) without turn_complete or an error event. ${resume}`;
        handleRunEvent({ type: "error", error_type: "run_incomplete", message });
        emitTerminalError("run_incomplete", message);
        exitCode = 1;
      }
    } else if (terminalType === "cancelled") {
      // Preserve the existing cancelled event and run-record status; a cancelled
      // owner turn must not be reported to the launcher as successful.
      exitCode = 1;
    }
    return exitCode;
  } catch (err) {
    if (terminalType) {
      // Do not contradict an already emitted completion/cancellation/error
      // with a second terminal event if the adapter fails while winding down.
      output.error(`Agent runtime failed after ${terminalType}: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
    const resume = runRecord.conversation_id
      ? `Resume conversation ${runRecord.conversation_id} at the same POV to continue its last step.`
      : "No conversation was started; check the local runtime and retry the launch.";
    const message = `Agent run failed: ${err instanceof Error ? err.message : String(err)}. ${resume}`;
    handleRunEvent({ type: "error", error_type: "run_exception", message });
    emitTerminalError("run_exception", message);
    return 1;
  } finally {
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    finishRun(exitCode === 0 ? "completed" : "failed");
  }
}

function cmdRuns(
  flags: Flags,
  output: Output,
): number {
  const parentId = flagString(flags, "parent");
  const agentFilter = flagString(flags, "agent");
  const limitRaw = flagString(flags, "limit");
  let limit: number | undefined;
  if (limitRaw !== undefined) {
    const parsed = parseInt(limitRaw, 10);
    if (isNaN(parsed) || parsed <= 0 || String(parsed) !== limitRaw.trim()) {
      output.error("Invalid --limit: must be a positive integer");
      return 1;
    }
    limit = parsed;
  }

  const runs = listAgentRuns({ parentId, agent: agentFilter, limit });
  const text = formatAgentRunsText(runs, parentId);
  output.result({ runs, total: runs.length }, text);
  return 0;
}

function cmdRecord(
  flags: Flags,
  output: Output,
): number {
  const runId = flagString(flags, "run-id") ?? process.env.IDEASPACES_RUN_ID;

  if (!runId) {
    output.error(`A run id is required: --run-id <id>\nUsage: ${RECORD_USAGE}`);
    return 1;
  }

  const existing = getAgentRun(runId);

  const parentId = flagString(flags, "parent")
    ?? existing?.parent_id
    ?? resolveParentId(undefined, process.cwd());

  if (parentId && parentId === runId) {
    output.error("A run cannot be its own parent");
    return 1;
  }

  const parentToolUseId = flagString(flags, "parent-tool-use-id")
    ?? (existing ? existing.parent_tool_use_id : (process.env.PARENT_TOOL_USE_ID ?? null));

  const agentRaw = flagString(flags, "agent");
  const agentPath = agentRaw
    ? (isAbsolute(agentRaw) ? agentRaw : resolve(process.cwd(), agentRaw))
    : (existing?.agent ?? process.cwd());

  const message = flagString(flags, "message");
  let task: string | null | undefined = flagString(flags, "task");
  if (!task && message) {
    task = deriveTask(message, agentPath);
  }
  if (!task && existing?.task) {
    task = existing.task;
  }

  const validHarnesses = ["pi", "claude"] as const;
  const harnessFlag = flagString(flags, "harness");
  let harness: "pi" | "claude" = existing?.harness ?? "claude";
  if (harnessFlag !== undefined) {
    if (harnessFlag !== "pi" && harnessFlag !== "claude") {
      output.error(`Invalid --harness "${harnessFlag}". Valid values: ${validHarnesses.join(", ")}`);
      return 1;
    }
    harness = harnessFlag;
  }

  const modelFlag = flagString(flags, "model");
  const modelRequestedFlag = flagString(flags, "model-requested");
  const modelObservedFlag = flagString(flags, "model-observed");

  let modelRequested = modelRequestedFlag ?? existing?.model_requested ?? null;
  let modelObserved = modelObservedFlag ?? existing?.model_observed ?? null;
  let model: string | null = existing?.model ?? null;

  if (modelObservedFlag) {
    modelObserved = modelObservedFlag;
    model = modelObservedFlag;
  } else if (modelFlag) {
    model = modelFlag;
    if (!modelRequested) modelRequested = modelFlag;
  } else if (modelRequestedFlag) {
    modelRequested = modelRequestedFlag;
    if (!model) model = modelRequestedFlag;
  }

  const convId = flagString(flags, "conversation")
    ?? existing?.conversation_id
    ?? null;

  const validStatuses: AgentRunStatus[] = ["running", "completed", "failed", "interrupted", "cancelled"];
  const statusFlag = flagString(flags, "status");
  let status: AgentRunStatus = existing?.status ?? "running";
  if (statusFlag !== undefined) {
    if (!validStatuses.includes(statusFlag as AgentRunStatus)) {
      output.error(`Invalid --status "${statusFlag}". Valid values: ${validStatuses.join(", ")}`);
      return 1;
    }
    status = statusFlag as AgentRunStatus;
  }

  const startedRaw = flagString(flags, "started");
  if (startedRaw && isNaN(Date.parse(startedRaw))) {
    output.error(`Invalid --started timestamp "${startedRaw}". Use ISO 8601 format.`);
    return 1;
  }
  const startedAt = startedRaw
    ?? existing?.started_at
    ?? new Date().toISOString();

  const endedRaw = flagString(flags, "ended");
  if (endedRaw && isNaN(Date.parse(endedRaw))) {
    output.error(`Invalid --ended timestamp "${endedRaw}". Use ISO 8601 format.`);
    return 1;
  }
  if (status === "running" && endedRaw) {
    output.error("A running run cannot specify an end timestamp");
    return 1;
  }
  const endedAt = endedRaw
    ?? (status !== "running" ? (existing?.ended_at ?? new Date().toISOString()) : null);

  if (startedAt && endedAt && Date.parse(endedAt) < Date.parse(startedAt)) {
    output.error("End timestamp cannot be earlier than start timestamp");
    return 1;
  }

  const record: AgentRunRecord = {
    run_id: runId,
    parent_id: parentId ?? null,
    parent_tool_use_id: parentToolUseId ?? null,
    agent: agentPath,
    task: task ?? null,
    harness,
    model,
    model_requested: modelRequested,
    model_observed: modelObserved,
    conversation_id: convId,
    status,
    started_at: startedAt,
    ended_at: endedAt,
  };

  const ok = recordAgentRun(record);
  if (!ok) {
    output.error(`Failed to record agent run ${record.run_id} to ${join(configDir(), "agent-runs.jsonl")}`);
    return 1;
  }
  output.result(record, `Recorded run ${record.run_id} (${record.status}) for ${agentDisplayName(record.agent)}`);
  return 0;
}

function cmdList(
  flags: Flags,
  global: GlobalFlags,
  output: Output,
): number {
  const mapPath = flagString(flags, "map");
  if (!mapPath) {
    output.error(`--map <file> is required.\nUsage: ${LIST_USAGE}`);
    return 1;
  }

  const callerRoot = global.repo ? resolve(global.repo) : process.cwd();
  let loadedMap;
  try {
    loadedMap = loadMapNote(mapPath, callerRoot);
  } catch (err) {
    output.error(err instanceof Error ? err.message : String(err));
    return 1;
  }

  const contextRoot = global.repo ? callerRoot : mapContextDir(loadedMap.absolutePath);
  const result = projectMapAgents(loadedMap, { cwd: contextRoot });
  const text = formatMapAgentsText(result);
  output.result(result, text);
  return 0;
}

export function makeAgentCommand(local: LocalConversationOps): CommandDef {
  return {
    name: "agent",
    description: "Run or list local POVs. Launchers check `agent capabilities --json` for what run guarantees, never this help text. Claude adds the enclosing Space and Map checkouts automatically; repeat --reach <dir> for extras. The first JSON line discloses reach. --read-only exposes only Claude Read/Grep/Glob and drops all MCP servers; no bypass in agent run. Pi requires explicit --ext paths and has no purpose tool scoping. --conversation resumes a nonempty POV transcript. Pinned Thread launches append a snapshot. `agent record` appends run lifecycle updates (session start, task, model, completion) for external sessions and hooks; updates merge into the existing run. See README 'agent run' for reach, permission, and trust details.",
    usage: USAGE,
    subcommands: { run: RUN_USAGE, runs: RUNS_USAGE, record: RECORD_USAGE, list: LIST_USAGE, capabilities: CAPABILITIES_USAGE },
    examples: [
      "ideaspaces agent list --map home.map.md",
      "ideaspaces agent list --map home.map.md --json",
      "ideaspaces agent runs",
      "ideaspaces agent runs --parent <id> --json",
      "ideaspaces agent runs --agent scout --limit 10",
      "ideaspaces agent record --run-id run-123 --agent agents/steward --harness claude --status running",
      "ideaspaces agent record --run-id run-123 --message 'Dispatch to Integrator' --model claude-opus-5-5 --status completed",
      "ideaspaces agent capabilities --json  # machine-readable run guarantees for launchers",
      "ideaspaces agent run agents/scout --message 'Check findings' --runtime claude --model sonnet --read-only --claude-effort high",
      "ideaspaces agent run agents/scout --message 'Check findings' --runtime claude --reach /path/to/repo --model sonnet",
      "ideaspaces agent run agents/scout --message 'Continue' --runtime pi --ext /path/pi-is-space/src/index.ts,/path/pi-local-context/src/index.ts --pi-trust saved --pi-thinking high",
      "ideaspaces agent run agents/scout --message 'Check findings' --runtime pi --topic 'Findings review' --ext /path/pi-is-space/src/index.ts,/path/pi-local-context/src/index.ts",
      "ideaspaces agent run agents/scout --message 'Resume turn' --conversation <existing-id>",
      "ideaspaces agent run agents/scout --thread _threads/decision --thread-map handoff.map.md --thread-member 0 --message 'Continue'",
      "ideaspaces agent run agents/scout --thread x_0123456789abcdef01234567 --message 'Draft a reply'  # private; does not post",
      "ideaspaces agent run n_0935a5df1f883eeb60bcdfbb --message 'Hello from root id' --runtime claude",
    ],
    async run(args, flags, global: GlobalFlags) {
      const output = createOutput(global);
      const [sub, ...rest] = args;
      switch (sub) {
        case "run":
          return cmdRun(rest, flags, local, output, global.json);
        case "runs":
          return cmdRuns(flags, output);
        case "record":
          return cmdRecord(flags, output);
        case "list":
          return cmdList(flags, global, output);
        case "capabilities": {
          const caps = agentRunCapabilities();
          output.result(caps, formatAgentRunCapabilities(caps));
          return 0;
        }
        default:
          output.error(`Usage: ${USAGE}`);
          return 1;
      }
    },
  };
}

export const agentCommand: CommandDef = makeAgentCommand({
  send: async () => 1,
  createNew: () => 1,
  get: () => 1,
  list: () => 1,
});
