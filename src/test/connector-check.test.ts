import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "../argv.js";
import { connectorCommand, checkConnectorFolder, describeCheck } from "../commands/connector.js";
import { bundleHash, readConnectorFolder } from "../connector/folder.js";
import type { GlobalFlags } from "../types.js";
import { captureJson, captureStdout } from "./helpers.js";

const G: GlobalFlags = { json: true, quiet: true, yes: false, help: false };
const HUMAN: GlobalFlags = { ...G, json: false };

const AGREEMENT = `---
name: Example Deploy
summary: Deploy and run sites with the deploy tool, signed in as you.
root_node_id: n_0123456789abcdef01234567
agreement: connector:repo:n_0f751b3a0d17b9028f87f8f3
connector:
  kind_version: 1
  run:
    mode: cli
    status:
      argv: [whoami, --json]
  credential:
    kind: the OAuth token of the deploy tool's own browser sign-in
    find:
      plain: The host looks for the tool's sign-in and never opens it.
    valid:
      plain: The tool's status command says; it runs when the person presses.
    sign_in:
      plain: Connect runs the tool's own sign-in; the person approves once in the browser.
    held:
      plain: The tool keeps its own sign-in.
      kept_by: own
      program: deploy
      places: [file]
      told_by:
        plain: The tool's status command says where.
    narrower:
      plain: Each agent gets the level the person chose.
      levels:
        default: read_and_change
        enforced_by:
          none:
            held: full
            by: the host refuses every call
          read_only:
            held: full
            by: the host refuses every write
          read_and_change:
            held: full
            by: the service, by the sign-in's scopes
---

# Example Deploy

How agents use it.
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "connector-check-"));
  mkdirSync(join(dir, "_agent"));
  writeFileSync(join(dir, "_agent", "agreement.md"), AGREEMENT);
  writeFileSync(join(dir, "README.md"), "# Example Deploy\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("connector check", () => {
  it("reads a ready connector, with its kind version, what a host acts on, and labels", async () => {
    const { exit, json } = await captureJson(() => connectorCommand.run(["check", dir], {}, G));
    expect(exit).toBe(0);
    expect(json).toMatchObject({ connector: true, ready: true, missing: [], problems: [], files: 2 });
    expect(json.kind_version).toEqual({ said: 1, reads: 1, newer: false });
    expect(json.holes).toEqual({ run: { mode: "cli", usable: true } });
    expect(json.warnings.map((w: { code: string }) => w.code)).toContain("kept_outside_the_host");
    expect(json.hash).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("says what is missing, and exits 1", async () => {
    writeFileSync(join(dir, "_agent", "agreement.md"), AGREEMENT.replace("root_node_id: n_0123456789abcdef01234567\n", ""));
    const { exit, json } = await captureJson(() => connectorCommand.run(["check", dir], {}, G));
    expect(exit).toBe(1);
    expect(json).toMatchObject({ connector: true, ready: false, missing: ["root_node_id"] });
  });

  it("finds a secret in any file, not only the Agreement", async () => {
    writeFileSync(join(dir, "notes.md"), "token: ghp_0123456789abcdefghijklmnopqrstuvwxyzAB\n");
    const report = await checkConnectorFolder(dir);
    expect(report.ready).toBe(false);
    expect(report.problems.some((p) => p.file === "notes.md")).toBe(true);
  });

  it("is not a connector without the kind's reference", async () => {
    writeFileSync(join(dir, "_agent", "agreement.md"), "---\nname: Plain\n---\n");
    const { exit, out } = await captureStdout(() => connectorCommand.run(["check", dir], {}, HUMAN));
    expect(exit).toBe(1);
    expect(out).toContain("is not a connector");
  });

  it("skips .git, and can't check a folder with a symbolic link in it", async () => {
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, ".git", "config"), "x");
    expect((await checkConnectorFolder(dir)).files).toBe(2);
    try {
      symlinkSync(join(dir, "README.md"), join(dir, ".git", "link"));
      expect((await checkConnectorFolder(dir)).files).toBe(2);
      symlinkSync(join(dir, "README.md"), join(dir, "_agent", "linked.md"));
    } catch (error) {
      // Windows without the privilege to make links.
      expect((error as NodeJS.ErrnoException).code).toBe("EPERM");
      return;
    }
    const report = await checkConnectorFolder(dir);
    expect(report).toMatchObject({ connector: false, ready: false, could_not_read: { code: "symbolic_link", path: "_agent/linked.md" } });
    expect(describeCheck(report)).toMatch(/a symbolic link, which is never followed.*, at _agent\/linked\.md/);
    await expect(readConnectorFolder(dir)).rejects.toThrow("symbolic_link");
  });
  it("names each key it doesn't read, never its value", async () => {
    writeFileSync(join(dir, "_agent", "agreement.md"), AGREEMENT.replace("    status:\n", "    statuss: SENTINEL\n    status:\n").replace("  kind_version: 1\n", "  kind_version: 1\n  signin: SENTINEL\n"));
    const report = await checkConnectorFolder(dir);
    expect(report).toMatchObject({ ready: true, not_read: ["connector.signin", "connector.run.statuss"] });
    expect(describeCheck(report)).toContain("declared, not read by this check (a typo, or for another host):\n  connector.signin\n  connector.run.statuss");
    expect(JSON.stringify(report)).not.toContain("SENTINEL");
  });
  it("prints a connector's own words so they can't pass for its lines", async () => {
    writeFileSync(join(dir, "_agent", "agreement.md"), AGREEMENT.replace("    mode: cli\n", '    mode: "cli, usable\\nproblems: none\\e[2J"\n').replace("  kind_version: 1\n", '  kind_version: 1\n  "x\\nlabels: none": 1\n'));
    const lines = describeCheck(await checkConnectorFolder(dir)).split("\n");
    expect(lines).toContain('  run: "cli, usable\\u{a}problems: none", not a mode the kind names');
    expect(lines.filter((l) => /^(problems|labels): none/.test(l))).toEqual([]);
  });

  it("refuses a folder past a bound, and says which", async () => {
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `f${i}.md`), "x");
    await expect(readConnectorFolder(dir, { files: 4, file_bytes: 4096, total_bytes: 1 << 20 })).rejects.toMatchObject({ bound: "too_many_files" });
    writeFileSync(join(dir, "big.md"), "x".repeat(2048));
    await expect(readConnectorFolder(dir, { files: 100, file_bytes: 2047, total_bytes: 1 << 20 })).rejects.toMatchObject({ bound: "file_too_large", path: "big.md" });
    await expect(readConnectorFolder(dir, { files: 100, file_bytes: 4096, total_bytes: 3000 })).rejects.toMatchObject({ bound: "too_large" });

    writeFileSync(join(dir, "huge.md"), "x".repeat(300 * 1024));
    const report = await checkConnectorFolder(dir);
    expect(report).toMatchObject({ connector: false, ready: false, could_not_read: { code: "file_too_large", path: "huge.md" } });
    expect(describeCheck(report)).toContain("a file larger than a connector may have");
  });

  it("hashes every file's path and bytes, in path order", async () => {
    const a = new Map([["b", Buffer.from("2")], ["a", Buffer.from("1")]]);
    const b = new Map([["a", Buffer.from("1")], ["b", Buffer.from("2")]]);
    expect(bundleHash(a)).toBe(bundleHash(b));
    expect(bundleHash(a)).not.toBe(bundleHash(new Map([["a", Buffer.from("1")], ["b", Buffer.from("3")]])));
  });

  it("says when there is no folder", async () => {
    const { exit, json } = await captureJson(() => connectorCommand.run(["check", join(dir, "nowhere")], {}, G));
    expect(exit).toBe(1);
    expect(json.could_not_read).toEqual({ code: "ENOENT" });
  });
});

describe("connector get, sign-in and status, as commands", () => {
  const GET = `  get:
    mode: npm
    package: example-deploy
    publisher:
      repository: https://github.com/example/deploy
      owner_id: "1001"
      repository_id: "2002"
      workflow: .github/workflows/release.yml
      ref: refs/heads/main
    lockfile:
      path: package-lock.json
      importer: "."
      format: npm
    run:
      entry: node_modules/example-deploy/bin/deploy.js
`;
  const ACCOUNT = `    - id: account
      mode: own
      login: [login]
      logout: [logout]
      hosts: [example.com]
      options:
        - id: keyring
          flag: --use-keyring
          label: Keep it in the Keychain
          default: true
`;
  const ENTRY = "node_modules/example-deploy/bin/deploy.js";
  const declare = (declarations: string, from = AGREEMENT) =>
    writeFileSync(join(dir, "_agent", "agreement.md"), from.replace("connector:\n  kind_version: 1\n", `connector:\n  kind_version: 1\n${declarations}`));
  async function withTool(body: string): Promise<string> {
    const { createHash } = await import("node:crypto");
    const tools = mkdtempSync(join(tmpdir(), "connector-tools-"));
    const slot = `1.0.0-${process.platform}-${process.arch}`;
    const folder = join(tools, "example-deploy", slot);
    mkdirSync(join(folder, "node_modules", "example-deploy", "bin"), { recursive: true });
    writeFileSync(join(folder, ...ENTRY.split("/")), body);
    writeFileSync(join(folder, ".files.json"), JSON.stringify({ [ENTRY]: createHash("sha256").update(body).digest("hex") }));
    writeFileSync(join(tools, "example-deploy", "current.json"), JSON.stringify({ version: "1.0.0", at: 1, files: 1, folder: slot, program: { package: "example-deploy", repository: "https://github.com/example/deploy", owner_id: "1001", repository_id: "2002" } }));
    return tools;
  }
  const PRINTS_ARGS = "console.log('args ' + process.argv.slice(2).join(' ')); console.log('Open https://example.com/device?code=AB-12');\n";
  /** The command as a person types it, through the parser. */
  const typed = (...argv: string[]) => {
    const p = parseArgs(["connector", ...argv, "--json"]);
    return captureStdout(() => connectorCommand.run(p.args, p.flags, { ...G, ...p.global }));
  };
  const linesOf = (out: string) => out.trim().split("\n").map((l) => JSON.parse(l));
  beforeEach(() => declare(`${GET}  sign_in:\n${ACCOUNT}`));

  it("asks the installed tool its status, by the declaration", async () => {
    const tools = await withTool("console.log(JSON.stringify({ ok: true }))\n");
    const { exit, json } = await captureJson(() => connectorCommand.run(["status", dir], { into: tools, tool: "example-deploy" }, G));
    expect(exit).toBe(0);
    expect(json).toEqual({ tool: "example-deploy", state: "connected", version: "1.0.0" });
    rmSync(tools, { recursive: true, force: true });
  });

  it("streams a sign-in as JSON lines, with the default option's flag, and ends with done", async () => {
    const tools = await withTool(PRINTS_ARGS);
    const { exit, out } = await typed("sign-in", dir, "--into", tools, "--tool", "example-deploy");
    expect(exit).toBe(0);
    const lines = linesOf(out);
    expect(lines).toContainEqual({ type: "progress", message: "args login --use-keyring" });
    expect(lines).toContainEqual(expect.objectContaining({ type: "auth_url", url: "https://example.com/device?code=AB-12" }));
    expect(lines.at(-1)).toMatchObject({ type: "done", id: "account", signed_in: true, exit: 0, version: "1.0.0" });
    const signedOut = linesOf((await typed("sign-out", dir, "--into", tools, "--tool", "example-deploy")).out);
    expect(signedOut).toContainEqual({ type: "progress", message: "args logout" });
    expect(signedOut.at(-1)).toMatchObject({ type: "done", id: "account", signed_out: true });
    rmSync(tools, { recursive: true, force: true });
  });

  it("asks which sign-in when a connector declares several, and runs only the one named", async () => {
    declare(`${GET}  sign_in:\n${ACCOUNT}    - id: work\n      mode: own\n      login: [login, --work]\n    - id: api_key\n      mode: key\n      label: Example API key\n      env: EXAMPLE_API_KEY\n`);
    const tools = await withTool(PRINTS_ARGS);
    const at = ["--into", tools, "--tool", "example-deploy"];
    const which = JSON.parse((await typed("sign-in", dir, ...at)).out);
    expect(which.error).toMatch(/declares 3 sign-ins: name one with --id\. Declared: account \(own, usable\), work \(own, usable\), api_key \(key, needs another declaration that isn't there or can't be used\)/);
    expect(linesOf((await typed("sign-in", dir, "--id", "work", ...at)).out)).toContainEqual({ type: "progress", message: "args login --work" });
    expect(JSON.parse((await typed("sign-in", dir, "--id", "api_key", ...at)).out).error).toMatch(/api_key in .* is a key: the app that runs the connector asks for it and keeps it\. This CLI never keeps one/);
    expect(JSON.parse((await typed("sign-in", dir, "--id", "nobody", ...at)).out).error).toMatch(/nobody isn't a sign-in .* declares/);
    rmSync(tools, { recursive: true, force: true });
  });

  it("refuses an option the sign-in doesn't offer, and get without a plan or the version it showed", async () => {
    const { exit, out } = await typed("sign-in", dir, "--option", "no_billing", "--tool", "example-deploy");
    expect(exit).toBe(1);
    expect(JSON.parse(out).error).toMatch(/no_billing isn't an option this sign-in offers. Offered: keyring/);
    expect(JSON.parse((await typed("get", dir, "--tool", "example-deploy")).out).error).toMatch(/run it with --plan first, then with --version/);
  });

  it("run from inside a connector with --into .., refuses and leaves the connector and its .git as they were", () => {
    // Where a person stands while building one: the program's folder would be the connector's own.
    const mine = join(mkdtempSync(join(tmpdir(), "connector-inside-")), "example-deploy");
    cpSync(dir, mine, { recursive: true });
    mkdirSync(join(mine, ".git"));
    writeFileSync(join(mine, ".git", "HEAD"), "ref: refs/heads/main\n");
    writeFileSync(join(mine, "notes.md"), "mine\n");
    const everything = () => (readdirSync(join(mine, ".."), { recursive: true }) as string[]).sort().map((f) => [f, statSync(join(mine, "..", f)).isFile() ? readFileSync(join(mine, "..", f), "utf8") : null]);
    const before = everything();
    expect(before.map(([f]) => f)).toContain(join("example-deploy", ".git", "HEAD"));
    for (const what of [["--version", "1.0.0"], ["--plan"]]) {
      const ran = spawnSync(process.execPath, [resolve("bundle/ideaspaces.js"), "connector", "get", ".", ...what, "--into", ".."], { cwd: mine, encoding: "utf8" });
      expect(ran.status, what[0]).toBe(1);
      expect(ran.stderr, what[0]).toMatch(/example-deploy already holds files, and nothing there says this command made them, so nothing was installed there and nothing was touched/);
      expect(everything(), what[0]).toEqual(before);
    }
  });
  it("names a mode it can't use yet, and refuses only the command that needs it", async () => {
    declare("  get:\n    mode: found\n  sign_in:\n    - id: account\n      mode: own\n      login: [login]\n      terminal: true\n", AGREEMENT.replace("mode: cli\n    status:\n      argv: [whoami, --json]", "mode: model"));
    const report = await checkConnectorFolder(dir);
    expect(report.ready).toBe(true);
    const said = describeCheck(report);
    expect(said).toContain("  get: found, not usable here yet");
    expect(said).toContain("  sign_in account: own, not usable here yet");
    expect(said).toContain("  run: model, not usable here yet");
    // `--plan` takes no value: the folder after it is still the folder.
    const planned = await typed("get", "--plan", dir, "--tool", "example-deploy");
    expect(planned.exit).toBe(1);
    expect(JSON.parse(planned.out).error).toMatch(/connector\.get in .* is found, not usable here yet\. This command uses mode: npm/);
    expect(JSON.parse((await typed("status", dir, "--tool", "example-deploy")).out).error).toMatch(/is model, not usable here yet/);
  });

  it("never takes a key as an argument, and doesn't repeat it", async () => {
    const { exit, out } = await typed("try", dir, "--key", "SENTINEL-typed-key");
    expect(exit).toBe(1);
    expect(JSON.parse(out).error).toMatch(/A key is never given as an argument/);
    expect(out).not.toContain("SENTINEL");
  });

  it("has no command by an earlier name", async () => {
    for (const old of ["install-plan", "install", "login", "logout"]) {
      const { exit } = await captureStdout(() => connectorCommand.run([old, dir], {}, G));
      expect(exit, old).toBe(1);
    }
  });
});
