/**
 * What this CLI tells the app that runs it (`IDEASPACES_AUTH=host`) apart from its words. An app that read the output
 * for "expired" or "401" could be steered by anything a post says, so each of these is an exit code of its own, with
 * one schema line as the last line on stderr:
 *
 *   75  the command needs IdeaSpaces and was given no sign-in. Nothing was sent: run it again with the app's.
 *   79  IdeaSpaces answered 401 to the app's token: the sign-in is no longer good.
 *
 * Outside host mode there is neither.
 */
export const HOST_NEEDED = { exit: 75, schema: "ideaspaces.host.needed.v1" } as const;
export const SIGNIN_REFUSED = { exit: 79, schema: "ideaspaces.host.signin_refused.v1" } as const;

/** The app's own: they are refused for being sign-in, not for lacking one. */
const SIGN_IN_COMMANDS: ReadonlySet<string> = new Set(["login", "logout", "credential"]);

let needed = false;
let refused = false;

/** A remote call was refused here because the app passed no token. */
export function noteSignInNeeded(): void { needed = true; }
/** The service answered 401 to the app's token. */
export function noteSignInRefused(): void { refused = true; }
/** Tests only: forget between cases. */
export function forgetHostSignals(): void { needed = false; refused = false; }

/**
 * The signal this run ends with, if any. A refused sign-in is said whatever else the command made of it. A missing one
 * only when the command failed: a local command that looked for a sign-in and did without it needed none.
 */
export function hostSignal(command: string, exitCode: number): typeof HOST_NEEDED | typeof SIGNIN_REFUSED | null {
  if (refused) return SIGNIN_REFUSED;
  return needed && exitCode !== 0 && !SIGN_IN_COMMANDS.has(command) ? HOST_NEEDED : null;
}

/** Last of all, so the line is the last one: write it and give the exit code to use. */
export function endWithHostSignal(command: string, exitCode: number): number {
  const signal = hostSignal(command, exitCode);
  if (!signal) return exitCode;
  const line = `${JSON.stringify({ schema: signal.schema })}\n`;
  process.stderr.write(line);
  return signal.exit;
}
