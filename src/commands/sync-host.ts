/**
 * `ideaspaces sync [status|push|pull] [<path>]` inside an app (`IDEASPACES_AUTH=host`), on the person's sign-in the app
 * passes once on a descriptor. Nothing here starts Git in the folder.
 */
import { existsSync } from "node:fs";
import { hostedConfig } from "../auth/credentials.js";
import { createOutput } from "../output.js";
import { asText, refused, syncTarget, type SyncAnswer, type SyncRequest } from "../sync-answer.js";
import { isRepoAddress, syncCopy } from "../sync-copy.js";
import { syncPull } from "../sync-pull.js";
import { syncPush } from "../sync-push.js";
import { person } from "../sync-space.js";
import { syncStatus } from "../sync-status.js";
import type { GlobalFlags } from "../types.js";

/** Other words for the three requests (contract §2.2). */
const REQUESTS: Record<string, SyncRequest> = {
  status: "status", check: "status", fetch: "status",
  push: "push", send: "push", publish: "push",
  pull: "pull", bring_in: "pull",
};
const SHARES = new Set(["share", "revoke", "visibility", "unshare"]);

const ROOT_ID = /^n_(?:[0-9a-f]{12}|[0-9a-f]{24})$/;

export function emitSync(answer: SyncAnswer, global: GlobalFlags): number {
  const output = createOutput(global);
  const done = answer.outcome === "ok";
  if (global.json || done) output.result(answer, asText(answer));
  if (!done) output.error(answer.said);
  return done ? 0 : 1;
}

async function answerFor(args: string[], flags: Record<string, string | boolean>): Promise<SyncAnswer> {
  const [word, ...rest] = args;
  // A first word that names no request is the folder to report on, when it is one.
  const isPath = word !== undefined && !Object.hasOwn(REQUESTS, word) && !SHARES.has(word) && (/[/\\]/.test(word) || existsSync(word));
  if (word !== undefined && !isPath && !Object.hasOwn(REQUESTS, word))
    return refused("status", "unknown_request",
      "Not done: sync says whether this computer and IdeaSpaces are the same, brings in what is new on IdeaSpaces, or sends the person's own, and that request is none of those.",
      SHARES.has(word) ? { verb: "share" } : null);
  const request = word === undefined || isPath ? "status" : REQUESTS[word];
  const paths = isPath ? args : rest;
  if (paths.length > 1) return refused(request, "invalid_field", "Not done: sync takes one folder, so name only that one.");

  const numbers = ["send-conversation-numbers", "strip-conversation-numbers"].filter((flag) => flags[flag] !== undefined && flags[flag] !== "false");
  const expect = flags.expect;
  // `--expect` guards the two requests the app's yes covers; the choice about numbers is a send's alone.
  if ((request !== "push" && numbers.length) || (request === "status" && expect !== undefined))
    return refused(request, "unexpected_field", "Not done: that choice belongs to sending, so use it with sync push.");
  if (numbers.length > 1) return refused(request, "invalid_field", "Not done: send the conversation numbers or take them out, not both.");
  const makeSpace = flags["make-space"] !== undefined && flags["make-space"] !== "false";
  if (request !== "push" && makeSpace) return refused(request, "unexpected_field", "Not done: that choice belongs to sending, so use it with sync push.");
  // Never run without the check that was asked for.
  if (expect !== undefined && !(typeof expect === "string" && (ROOT_ID.test(expect) || (request === "push" && expect === "new"))))
    return refused(request, "invalid_field", request === "push" ? "Not done: --expect takes a root id or `new`." : "Not done: --expect takes the root id of the repo that was checked.");

  // `--into` says where a copy goes, so it belongs to a pull of a repo that isn't here yet.
  const copying = request === "pull" && isRepoAddress(paths[0]);
  const into = flags.into;
  if (into !== undefined && !copying)
    return refused(request, "unexpected_field", "Not done: --into says where a copy of a repo from IdeaSpaces goes, so use it with sync pull and that repo's link or id.");
  if (into !== undefined && !(typeof into === "string" && into.trim() !== ""))
    return refused(request, "invalid_field", "Not done: --into takes the folder to make the copy in.");
  if (copying) {
    // Needs the app's token, as every remote command does. The id or link is what the person or the agent was given.
    const signIn = hostedConfig("Bringing changes in");
    return syncCopy({ address: paths[0], signIn, ...(typeof into === "string" ? { into } : {}), ...(typeof expect === "string" ? { expect } : {}) });
  }

  const target = syncTarget(request, paths[0]);
  if ("outcome" in target) return target;
  // Without the app's token this refuses, as every remote command does.
  const signIn = hostedConfig(request === "push" ? "Sending" : request === "pull" ? "Bringing changes in" : "Asking where things stand");
  if (request === "status") return syncStatus({ root: target.root, within: target.within, signIn });
  if (request === "pull") {
    // The one change a join saves is signed as the person.
    const who = await person("pull", signIn, target.name);
    if ("outcome" in who) return who;
    return syncPull({ root: target.root, signIn, author: who.author, ...(typeof expect === "string" ? { expect } : {}) });
  }
  return syncPush({
    root: target.root,
    signIn,
    ...(typeof expect === "string" ? { expect } : {}),
    ...(numbers.length ? { numbers: numbers[0] === "send-conversation-numbers" ? "send" as const : "strip" as const } : {}),
    ...(makeSpace ? { makeSpace: true } : {}),
  });
}

export async function syncInHost(args: string[], flags: Record<string, string | boolean>, global: GlobalFlags): Promise<number> {
  // The Git service is the host's, beside its API: never an override from the environment.
  delete process.env.IS_GIT_URL;
  return emitSync(await answerFor(args, flags), global);
}
