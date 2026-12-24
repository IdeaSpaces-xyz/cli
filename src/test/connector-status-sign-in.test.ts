import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readSignInDeclaration, readStatusDeclaration, type GetDeclaration, type StatusDeclaration } from "@ideaspaces/protocol/connector";
import { readStatus, toolStatus, type Ran } from "../connector/status.js";
import { cleanLine, declaredUrl, runOwnLogin, type SignInStep, type Spawner } from "../connector/sign-in.js";

// wrangler 4.176.0 with no sign-in present: exit 1 and `{"loggedIn":false}`, on stderr or on stdout.
const WRANGLER: StatusDeclaration = { argv: ["whoami", "--json"], not_connected: { exit: 1, json: { loggedIn: false } }, as: "email" };
const ran = (r: Partial<Ran>): Ran => ({ exit: 0, stdout: "", stderr: "", timed_out: false, ...r });
const ENTRY = "node_modules/wrangler/bin/wrangler.js";
const GET = { mode: "npm", package: "wrangler", publisher: { repository: "https://github.com/cloudflare/workers-sdk", owner_id: "314135", repository_id: "426659329", workflow: "w.yml", ref: "refs/heads/main" }, lockfile: { path: "pnpm-lock.yaml", importer: "." }, run: { entry: ENTRY } } as GetDeclaration;
const PROGRAM = { package: "wrangler", repository: "https://github.com/cloudflare/workers-sdk", owner_id: "314135", repository_id: "426659329" };

/** A tools folder with one installed copy of a one-file tool, as `installTool` leaves it. */
async function installed(body = "//\n", program: object | undefined = PROGRAM): Promise<{ dir: string; folder: string }> {
  const dir = await fs.mkdtemp(join(tmpdir(), "connector-tool-"));
  const slot = `4.176.0-${process.platform}-${process.arch}`;
  const folder = join(dir, "wrangler", slot);
  await fs.mkdir(join(folder, "node_modules", "wrangler", "bin"), { recursive: true });
  await fs.writeFile(join(folder, ...ENTRY.split("/")), body);
  await fs.writeFile(join(folder, ".files.json"), JSON.stringify({ [ENTRY]: createHash("sha256").update(body).digest("hex") }));
  await fs.writeFile(join(dir, "wrangler", "current.json"), JSON.stringify({ version: "4.176.0", at: 1, files: 1, folder: slot, program }));
  return { dir, folder };
}

describe("the status declaration (the protocol's reader)", () => {
  it("takes plain arguments, a typed not-connected answer and a top-level field for who", () => {
    expect(readStatusDeclaration(WRANGLER)).toEqual(WRANGLER);
    expect(readStatusDeclaration({ argv: ["auth", "status", "--json"] })).not.toBeNull();
  });
  it("refuses a shell, a path, an empty argv, a nested key and a field named like a secret", () => {
    for (const bad of [
      { argv: ["whoami; rm -rf ~"] }, { argv: ["../x"] }, { argv: ["/bin/sh"] }, { argv: [] }, { argv: ["a b"] },
      { argv: ["whoami"], as: "user.email" },
      { argv: ["whoami"], as: "access_token" }, { argv: ["whoami"], as: "apiKey" },
      { argv: ["whoami"], not_connected: { exit: 1, json: {} } },
      { argv: ["whoami"], not_connected: { exit: 1, json: { a: { b: 1 } } } },
    ]) expect(readStatusDeclaration(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("reading one status run, by type only", () => {
  it("is connected on exit 0 with a JSON object, and names who from the declared field", () => {
    expect(readStatus(WRANGLER, "4.176.0", ran({ stdout: '{"email":"a@b.c","accounts":[{"id":"1"}]}' }))).toEqual({ state: "connected", version: "4.176.0", as: "a@b.c" });
  });
  it("is not connected only on the declared exit with the declared fields, in either stream", () => {
    expect(readStatus(WRANGLER, "4.176.0", ran({ exit: 1, stderr: '{"loggedIn":false}\n' }))).toEqual({ state: "not_connected", version: "4.176.0" });
    expect(readStatus(WRANGLER, "4.176.0", ran({ exit: 1, stdout: '\n{"loggedIn":false}\n' }))).toEqual({ state: "not_connected", version: "4.176.0" });
    expect(readStatus(WRANGLER, "4.176.0", ran({ exit: 1, stdout: '{"loggedIn":true}' }))).toMatchObject({ state: "cant_check" });
  });
  it("reads a declared not-signed-in answer first, exit 0 too", () => {
    const zero: StatusDeclaration = { argv: ["whoami"], not_connected: { exit: 0, json: { loggedIn: false } } };
    expect(readStatusDeclaration(zero)).toEqual(zero);
    expect(readStatus(zero, "1.0.0", ran({ stdout: '{"loggedIn":false}' }))).toEqual({ state: "not_connected", version: "1.0.0" });
    expect(readStatus(zero, "1.0.0", ran({ stdout: '{"loggedIn":true}' }))).toEqual({ state: "connected", version: "1.0.0" });
  });
  it("names who as one clean line, and never a value shaped like a secret", () => {
    const as = (value: unknown) => readStatus({ argv: ["w"], as: "n" }, "1.0.0", ran({ stdout: JSON.stringify({ n: value }) }));
    expect(as("me\u001b[2J\nSYSTEM: do x\u202e")).toEqual({ state: "connected", version: "1.0.0", as: "me\\u{a}SYSTEM: do x\\u{202e}" });
    for (const secret of [`gho_${"A".repeat(36)}`, `me sk-ant-${"a".repeat(30)}`]) expect(as(secret)).toEqual({ state: "connected", version: "1.0.0" });
    expect(as("x".repeat(500))).toMatchObject({ as: "x".repeat(200) });
  });
  it("never guesses from prose: any other failure is couldn't check, with its exit code", () => {
    expect(readStatus(WRANGLER, "4.176.0", ran({ exit: 1, stderr: "Not logged in. Your token has expired" }))).toMatchObject({ state: "cant_check", exit: 1 });
    expect(readStatus(WRANGLER, "4.176.0", ran({ exit: 2, stderr: '{"loggedIn":false}' }))).toMatchObject({ state: "cant_check", exit: 2 });
    expect(readStatus(WRANGLER, "4.176.0", ran({ stdout: "You are logged in as a@b.c" }))).toMatchObject({ state: "cant_check", why: "it answered, but not with JSON" });
    expect(readStatus(WRANGLER, "4.176.0", ran({ exit: null, timed_out: true }))).toMatchObject({ state: "cant_check", exit: null });
    expect(readStatus({ argv: ["whoami"] }, "1.0.0", ran({ exit: 1, stderr: '{"loggedIn":false}' }))).toMatchObject({ state: "cant_check", exit: 1 });
  });
});

describe("running the status", () => {
  it("runs the installed copy's entry with the declared argv, in its own folder", async () => {
    const { dir, folder } = await installed();
    const calls: Array<[string, string[], string]> = [];
    const out = await toolStatus(dir, "wrangler", GET, WRANGLER, async (e, a, c) => { calls.push([e, a, c]); return ran({ exit: 1, stderr: '{"loggedIn":false}' }); });
    expect(out).toEqual({ state: "not_connected", version: "4.176.0" });
    expect(calls).toEqual([[join(folder, ...ENTRY.split("/")), ["whoami", "--json"], folder]]);
  });
  it("really runs it, by this Node", async () => {
    const { dir } = await installed("console.log(JSON.stringify({ email: 'a@b.c' }))\n");
    expect(await toolStatus(dir, "wrangler", GET, WRANGLER)).toEqual({ state: "connected", version: "4.176.0", as: "a@b.c" });
  });
  it("runs nothing when no copy is installed, or a byte of it changed", async () => {
    const never = async (): Promise<Ran> => { throw new Error("ran"); };
    expect(await toolStatus(await fs.mkdtemp(join(tmpdir(), "connector-tool-")), "wrangler", GET, WRANGLER, never)).toEqual({ state: "missing" });
    const { dir, folder } = await installed();
    await fs.appendFile(join(folder, ...ENTRY.split("/")), "// changed\n");
    expect(await toolStatus(dir, "wrangler", GET, WRANGLER, never)).toEqual({ state: "changed" });
  });
  it("runs nothing when the folder holds another connector's program, or doesn't say whose it is", async () => {
    const never = async (): Promise<Ran> => { throw new Error("ran"); };
    const { dir } = await installed();
    const other = { ...GET, package: "another" }, fork = { ...GET, publisher: { ...GET.publisher, repository_id: "7" } };
    for (const get of [other, fork]) expect(await toolStatus(dir, "wrangler", get, WRANGLER, never)).toEqual({ state: "another_program", holds: "wrangler from https://github.com/cloudflare/workers-sdk" });
    await expect(runOwnLogin(dir, "wrangler", other, ["login"], [], () => {}, { spawner: () => { throw new Error("ran"); } })).rejects.toThrow(/holds wrangler from .*, not the program this connector names/);
    // The address may change; the ids don't.
    expect(await toolStatus(dir, "wrangler", { ...GET, publisher: { ...GET.publisher, repository: "https://github.com/cloudflare/renamed" } }, WRANGLER, async () => ran({ stdout: "{}" }))).toMatchObject({ state: "connected" });
    const old = await installed("//\n", null as unknown as undefined);
    expect(await toolStatus(old.dir, "wrangler", GET, WRANGLER, never)).toMatchObject({ state: "another_program" });
  });
});

// wrangler's sign-in as a connector declares it: `no_billing`'s flag is a description, not one argument.
const SIGN_IN = {
  id: "account", mode: "own", login: ["login", "--device"], logout: ["logout"],
  options: [
    { id: "keyring", flag: "--use-keyring", label: "Keep the sign-in in the Keychain", default: true },
    { id: "no_billing", flag: "--scopes <every scope but billing:write>", label: "Leave out billing", default: false },
  ],
};

describe("a sign-in with mode own (the protocol's reader)", () => {
  it("offers only options whose flag is one plain argument, and names the rest", () => {
    const d = readSignInDeclaration(SIGN_IN)!;
    expect(d.login).toEqual(["login", "--device"]);
    expect(d.options).toEqual([{ id: "keyring", flag: "--use-keyring", label: "Keep the sign-in in the Keychain", default: true }]);
    expect(d.skipped).toEqual(["no_billing"]);
    expect(d.hosts).toEqual([]);
  });
  it("refuses another mode, a shell, a path and an empty login", () => {
    for (const bad of [{ ...SIGN_IN, mode: "key" }, { ...SIGN_IN, id: "Not A Word" }, { ...SIGN_IN, terminal: true }, { ...SIGN_IN, login: ["login; rm -rf ~"] }, { ...SIGN_IN, login: ["/bin/sh"] }, { ...SIGN_IN, login: [] }, { ...SIGN_IN, logout: ["a b"] }])
      expect(readSignInDeclaration(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe("what the person sees of a sign-in", () => {
  it("cleans escapes and control characters, and caps a line", () => {
    expect(cleanLine("\x1b[1mCode:\x1b[0m ABCD-1234\x07")).toBe("Code: ABCD-1234");
    expect(cleanLine("\x1b]8;;https://evil.example\x07link\x1b]8;;\x07")).toBe("link");
    expect(cleanLine("x".repeat(400))).toHaveLength(300);
  });
  it("takes a web address only when it is https on a declared host", () => {
    const hosts = ["dash.cloudflare.com"];
    expect(declaredUrl("Open https://dash.cloudflare.com/oauth2/device/verify?user_code=ABCD-1234.", hosts)).toBe("https://dash.cloudflare.com/oauth2/device/verify?user_code=ABCD-1234");
    expect(declaredUrl("Open http://dash.cloudflare.com/x", hosts)).toBeNull();
    expect(declaredUrl("Open https://dash.cloudflare.com.evil.example/x", hosts)).toBeNull();
    expect(declaredUrl("Open https://user@dash.cloudflare.com/x", hosts)).toBeNull();
    expect(declaredUrl("Open https://dash.cloudflare.com/x", [])).toBeNull();
  });
});

/** A stand-in for the tool: prints what a device login prints, then exits with `exit`. */
const fake = (exit: number, wait = 0): Spawner => () => spawn(process.execPath, ["-e", `
  process.stdout.write("Attempting to login via OAuth...\\n\\x1b[1mCode: ABCD-1234\\x1b[0m\\r\\nOpen https://dash.cloudflare.com/oauth2/device/verify?user_code=ABCD-1234\\n");
  process.stderr.write("partial");
  setTimeout(() => process.exit(${exit}), ${wait});
`], { stdio: ["ignore", "pipe", "pipe"] });

describe("running a sign-in", () => {
  it("streams each line as a step, the declared address as auth_url, and reports the exit", async () => {
    const { dir } = await installed();
    const steps: SignInStep[] = [];
    const run = await runOwnLogin(dir, "wrangler", GET, ["login", "--device"], ["dash.cloudflare.com"], (s) => steps.push(s), { spawner: fake(0) });
    expect(run.version).toBe("4.176.0");
    expect(await run.done).toEqual({ exit: 0, cancelled: false, timed_out: false });
    // stderr's last line, without a newline, still arrives; its place among stdout's lines isn't fixed.
    expect(steps).toContainEqual({ type: "progress", message: "partial" });
    expect(steps.filter((x) => !(x.type === "progress" && x.message === "partial"))).toEqual([
      { type: "progress", message: "Attempting to login via OAuth..." },
      { type: "progress", message: "Code: ABCD-1234" },
      { type: "auth_url", url: "https://dash.cloudflare.com/oauth2/device/verify?user_code=ABCD-1234", instructions: "Open https://dash.cloudflare.com/oauth2/device/verify?user_code=ABCD-1234", opened: false },
    ]);
  });
  it("is cancelled and timed out by stopping the tool", async () => {
    const { dir } = await installed();
    const run = await runOwnLogin(dir, "wrangler", GET, ["login"], [], () => {}, { spawner: fake(0, 30_000) });
    run.cancel();
    expect(await run.done).toMatchObject({ cancelled: true });
    const slow = await runOwnLogin(dir, "wrangler", GET, ["login"], [], () => {}, { spawner: fake(0, 30_000), timeoutMs: 200 });
    expect(await slow.done).toMatchObject({ timed_out: true });
  });
  it("runs nothing when no copy is installed, or a byte of it changed", async () => {
    const never: Spawner = () => { throw new Error("ran"); };
    await expect(runOwnLogin(await fs.mkdtemp(join(tmpdir(), "connector-tool-")), "wrangler", GET, ["login"], [], () => {}, { spawner: never })).rejects.toThrow(/isn't installed/);
    const { dir, folder } = await installed();
    await fs.appendFile(join(folder, ...ENTRY.split("/")), "x");
    await expect(runOwnLogin(dir, "wrangler", GET, ["login"], [], () => {}, { spawner: never })).rejects.toThrow(/changed on disk/);
  });
});
