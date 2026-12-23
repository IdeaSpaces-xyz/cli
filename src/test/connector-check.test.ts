import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  credential:
    kind: the OAuth token of the deploy tool's own browser sign-in
    find:
      plain: The host looks for the tool's sign-in and never opens it.
    valid:
      plain: The tool's status command says; it runs when the person presses.
      hole: status
      status:
        argv: [whoami, --json]
        reads: json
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
  it("reads a ready connector, with its kind version, holes and labels", async () => {
    const { exit, json } = await captureJson(() => connectorCommand.run(["check", dir], {}, G));
    expect(exit).toBe(0);
    expect(json).toMatchObject({ connector: true, ready: true, missing: [], problems: [], files: 2 });
    expect(json.kind_version).toEqual({ said: 1, reads: 1, newer: false });
    expect(json.holes.status).toEqual({ hole: "status", usable: true });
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

  it("skips .git and never follows a symbolic link", async () => {
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
    const outside = mkdtempSync(join(tmpdir(), "connector-outside-"));
    writeFileSync(join(outside, "secret.md"), "token: ghp_0123456789abcdefghijklmnopqrstuvwxyzAB\n");
    try {
      symlinkSync(join(outside, "secret.md"), join(dir, "linked.md"));
    } catch {
      // Windows without the privilege to make links: the rest of the test still holds.
    }
    const folder = await readConnectorFolder(dir);
    expect([...folder.bytes.keys()].sort()).toEqual(["README.md", "_agent/agreement.md"]);
    rmSync(outside, { recursive: true, force: true });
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
