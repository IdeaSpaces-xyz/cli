import { answerKnock, knockId, readKnocks } from "./content-knocks.js";
import {
  apiErrorDetail,
  approveAccessRequest,
  cancelAccessRequest,
  createAccessRequest,
  denyAccessRequest,
  listAccessRequests,
  listIncomingAccessRequests,
  UnauthorizedError,
  type AccessRequestResponse,
  type IncomingAccessRequestResponse,
} from "../auth/api.js";
import { hostedConfig, isHostAuth, loadConfig } from "../auth/credentials.js";
import { createOutput, type Output } from "../output.js";
import { INVALID_GRADE, parseShareGrade, SHARE_GRADE_FLAG, SHARE_GRADE_HELP, shareGradeLabel, type ShareGradeWord } from "../share-grades.js";
import { approvalUndo, standingsOrUndefined, undoText, type ShareUndo } from "../share-undo.js";
import type { CommandDef, GlobalFlags } from "../types.js";
import { quoted, remoteLine } from "./hosted-threads.js";

type Flags = Record<string, string | boolean>;

const NODE_ID = /^n_(?:[0-9a-f]{12}|[0-9a-f]{24})$/;

export const REQUEST_USAGE =
  "ideaspaces request <ask|list|approve|deny|cancel> ...\n" +
  `       ideaspaces request <node_id> [--grade ${SHARE_GRADE_FLAG}] [--reason 'why']\n` +
  "       ideaspaces request list [--incoming|--mine]\n" +
  `       ideaspaces request approve <request_id> [--grade ${SHARE_GRADE_FLAG}]\n` +
  "       ideaspaces request deny <request_id>  # or decline\n" +
  "       ideaspaces request <approve|deny|undo> <knock_id>\n" +
  "       ideaspaces request cancel <request_id>";

function flagString(flags: Flags, name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The same three levels `share` takes; earlier words still parse. */
export function parseGrade(grade?: string): ShareGradeWord | null {
  return grade ? parseShareGrade(grade) : "explore";
}


async function runAuthenticated(
  output: Output,
  operation: (config: NonNullable<ReturnType<typeof loadConfig>>) => Promise<number>,
  knock = false,
): Promise<number> {
  const config = knock && isHostAuth() ? hostedConfig("Content knocks") : loadConfig();
  if (!config) {
    output.error("Not logged in. Run `ideaspaces login`.");
    return 1;
  }
  try {
    return await operation(config);
  } catch (err) {
    if (err instanceof UnauthorizedError) {
      output.error("Session expired. Run `ideaspaces login`.");
      return 1;
    }
    output.error(apiErrorDetail(err));
    return 1;
  }
}

async function ask(target: string, flags: Flags, output: Output): Promise<number> {
  if (!target || !NODE_ID.test(target)) {
    output.error(`Invalid target Node ID "${target ?? ""}". Expected n_… identifier.`);
    return 1;
  }
  const gradeStr = flagString(flags, "grade");
  const grade = parseGrade(gradeStr);
  if (!grade) {
    output.error(INVALID_GRADE);
    return 1;
  }
  const reason = flagString(flags, "reason");

  return runAuthenticated(output, async (config) => {
    const result = await createAccessRequest(config, target, { grade, reason });
    const gradeLabel = shareGradeLabel(result.requested_grade);
    const text = `Requested ${gradeLabel} access to ${result.target_node_id} (request ${result.id}). The owner will decide.`;
    output.result(result, text);
    return 0;
  });
}

/** One request's rows: each is one line, and the reason someone gave is in quotes, as their words. */
function requestRows(req: AccessRequestResponse, said: string): string[] {
  const reason = remoteLine(req.reason, 600);
  return [`${remoteLine(req.id)}  Access request for ${remoteLine(req.target_node_id)}`, `  ${said}`, ...(reason ? [`  Reason: ${quoted(reason)}`] : []), ""];
}

async function list(args: string[], flags: Flags, output: Output): Promise<number> {
  const mine = flags.mine === true || flags.own === true;
  return runAuthenticated(output, async (config) => {
    if (mine) {
      const response = await listAccessRequests(config, { includeTerminal: flags["include-terminal"] === true });
      const requests = response.requests;
      if (!requests.length) {
        output.result({ requests }, "No access requests found.");
        return 0;
      }
      const lines = [`Your access requests (${requests.length}):`, ""];
      for (const req of requests) lines.push(...requestRows(req, `Requested: ${remoteLine(shareGradeLabel(req.requested_grade))} · State: ${remoteLine(req.state)}`));
      output.result({ requests }, lines.join("\n").trimEnd());
      return 0;
    }

    const response = isHostAuth() ? { requests: [] } : await listIncomingAccessRequests(config);
    const requests = response.requests;
    let inbox;
    try {
      inbox = await readKnocks(config);
    } catch {
      output.error("Knocks could not be listed. Check your sign-in and try again.");
      return 1;
    }
    const lines = [requests.length ? `Incoming access requests (${requests.length}):` : "No incoming access requests.", ""];
    for (const req of requests) lines.push(...requestRows(req, `${remoteLine(req.requester)} requests ${remoteLine(shareGradeLabel(req.requested_grade))}`));
    for (const knock of inbox.knocks) {
      lines.push(`${knock.id}  Content knock`, `  Other people's text: ${JSON.stringify(knock.other_peoples_text)}`);
    }
    if (inbox.incomplete) lines.push("Some knocks could not be listed.");
    output.result({ requests, ...inbox }, lines.join("\n").trimEnd());
    return 0;
  }, !mine);
}

async function approve(requestId: string, flags: Flags, output: Output): Promise<number> {
  if (!requestId) {
    output.error("Usage: ideaspaces request approve <request_id> [--grade <grade>]");
    return 1;
  }
  const gradeStr = flagString(flags, "grade");
  const parsed = gradeStr ? parseGrade(gradeStr) : undefined;
  if (gradeStr && !parsed) {
    output.error(INVALID_GRADE);
    return 1;
  }
  const grade = parsed ?? undefined;

  return runAuthenticated(output, async (config) => {
    // The decision names no person, so who asked and what they already had are read before it.
    let asked: IncomingAccessRequestResponse | undefined;
    try {
      asked = (await listIncomingAccessRequests(config)).requests.find((request) => request.id === requestId);
    } catch { /* the approval does not wait on it; the undo says it couldn't be read */ }
    const userId = Number(/^person:user_(\d+)$/.exec(asked?.requester ?? "")?.[1]);
    const before = asked && userId ? await standingsOrUndefined(config, asked.target_node_id) : undefined;
    const result = await approveAccessRequest(config, requestId, { grade });
    const undo: ShareUndo = result.changed === false ? { undo: [] } : approvalUndo(
      config, result.target_node_id, userId, before, userId ? await standingsOrUndefined(config, result.target_node_id) : undefined,
    );
    const gradeLabel = shareGradeLabel(result.approved_grade ?? result.requested_grade);
    const text = `Approved ${gradeLabel} access for request ${result.id} (${result.target_node_id}).` + undoText(undo);
    output.result({ ...result, ...undo }, text);
    return 0;
  });
}

async function deny(requestId: string, output: Output): Promise<number> {
  if (!requestId) {
    output.error("Usage: ideaspaces request deny <request_id>");
    return 1;
  }

  return runAuthenticated(output, async (config) => {
    const result = await denyAccessRequest(config, requestId);
    const text = `Declined request ${result.id} for ${result.target_node_id}.`;
    output.result(result, text);
    return 0;
  });
}

async function cancel(requestId: string, output: Output): Promise<number> {
  if (!requestId) {
    output.error("Usage: ideaspaces request cancel <request_id>");
    return 1;
  }

  return runAuthenticated(output, async (config) => {
    const result = await cancelAccessRequest(config, requestId);
    const text = `Cancelled request ${result.id}.`;
    output.result(result, text);
    return 0;
  });
}

export const requestCommand: CommandDef = {
  name: "request",
  description: "Ask for access to shared Content, and list, approve or decline requests",
  usage: REQUEST_USAGE,
  help: SHARE_GRADE_HELP,
  subcommands: {
    ask: `ideaspaces request ask <node_id> [--grade ${SHARE_GRADE_FLAG}] [--reason <text>]`,
    list: "ideaspaces request list [--incoming|--mine]",
    incoming: "ideaspaces request incoming",
    approve: `ideaspaces request approve <request_id> [--grade ${SHARE_GRADE_FLAG}]`,
    deny: "ideaspaces request deny <request_id>",
    decline: "ideaspaces request decline <request_id>",
    undo: "ideaspaces request undo <knock_id>",
    cancel: "ideaspaces request cancel <request_id>",
  },
  helpArgument: (word) => /^n_(?:[0-9a-f]{12}|[0-9a-f]{24})$/.test(word),
  examples: [
    "ideaspaces request n_0123456789abcdef01234567 --grade explore --reason 'Need to review finding'",
    "ideaspaces request list",
    "ideaspaces request list --mine",
    "ideaspaces request approve r_0123456789abcdef01",
    "ideaspaces request approve r_0123456789abcdef01 --grade collaborate",
    "ideaspaces request decline r_0123456789abcdef01",
    "ideaspaces request cancel r_0123456789abcdef01",
  ],
  async run(args, flags, global: GlobalFlags) {
    const output = createOutput(global);
    const [sub, ...rest] = args;

    if (!sub) {
      output.error(`Usage: ${REQUEST_USAGE}`);
      return 1;
    }

    if (sub === "list" || sub === "incoming") {
      return list(rest, flags, output);
    }
    if (["approve", "deny", "decline", "undo"].includes(sub) && (sub === "undo" || rest[0]?.startsWith("x_"))) {
      if (!knockId.test(rest[0]) || rest.length !== 1 || flags.grade !== undefined) {
        output.error("Expected one knock id from ideaspaces request list, without a grade.");
        return 1;
      }
      return runAuthenticated(output, config => answerKnock(config, rest[0], sub === "approve" ? "let-in" : sub === "undo" ? "undo" : "decline", output), true);
    }
    if (sub === "approve") {
      return approve(rest[0], flags, output);
    }
    if (sub === "deny" || sub === "decline") {
      return deny(rest[0], output);
    }
    if (sub === "cancel") {
      return cancel(rest[0], output);
    }
    if (sub === "ask") {
      return ask(rest[0], flags, output);
    }
    return ask(sub, flags, output);
  },
};
