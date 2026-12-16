import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { buildClaudeArgs } from "../claude/local-agent.js";
import { MAX_LAUNCH_BYTES } from "../local/launch-text.js";
import { holdOrientation } from "../local/orientation-file.js";
import { buildPiArgs } from "../pi/local-agent.js";

// What a session launched from a post starts with has no size limit (the human, 2026-12-16): past what one command-line
// argument takes, the runtime is handed it as a file.
describe("holdOrientation", () => {
  it("keeps what fits in an argument as text, with no file", () => {
    const held = holdOrientation(["a map", undefined, "an agreement"]);
    expect(held.text).toBe("a map\n\nan agreement");
    expect(held.file).toBeUndefined();
    held.release();
  });

  it("writes what does not fit to a private file that release removes", () => {
    const big = "x".repeat(MAX_LAUNCH_BYTES + 10);
    const held = holdOrientation([big, "tail"]);
    try {
      expect(held.file).toBeDefined();
      expect(readFileSync(held.file!, "utf8")).toBe(`${big}\n\ntail`);
      if (process.platform !== "win32") {
        expect(statSync(held.file!).mode & 0o077).toBe(0);
        expect(statSync(dirname(held.file!)).mode & 0o077).toBe(0);
      }
    } finally { held.release(); }
    expect(existsSync(held.file!)).toBe(false);
    expect(existsSync(dirname(held.file!))).toBe(false);
  });
});

describe("a runtime's argv for an orientation too big for an argument", () => {
  const claude = { repoPath: "/ws", message: "hi", conversationId: "d0b2e296-c2b7-4fa4-8227-6390639ea756", sessionExists: true, permissionPromptsNone: true, mapOrientation: "THE-MAP", launchOrientation: "THE-AGREEMENT" };
  it("hands Claude Code the file, and never the text", () => {
    const inline = buildClaudeArgs(claude);
    expect(inline).toContain("--append-system-prompt");
    expect(inline[inline.indexOf("--append-system-prompt") + 1]).toBe("THE-MAP\n\nTHE-AGREEMENT");
    const filed = buildClaudeArgs({ ...claude, orientationFile: "/tmp/o/orientation.md" });
    expect(filed[filed.indexOf("--append-system-prompt-file") + 1]).toBe("/tmp/o/orientation.md");
    expect(filed).not.toContain("--append-system-prompt");
    expect(filed.join(" ")).not.toContain("THE-MAP");
  });

  it("hands Pi the file path, which --append-system-prompt reads as a file", () => {
    const pi = { conversationId: "c", sessionDir: "/s", extensionPaths: [], mapOrientation: "THE-MAP", launchOrientation: "THE-AGREEMENT" } as unknown as Parameters<typeof buildPiArgs>[0];
    const inline = buildPiArgs(pi);
    expect(inline[inline.indexOf("--append-system-prompt") + 1]).toBe("THE-MAP\n\nTHE-AGREEMENT");
    const filed = buildPiArgs({ ...pi, orientationFile: "/tmp/o/orientation.md" });
    expect(filed[filed.indexOf("--append-system-prompt") + 1]).toBe("/tmp/o/orientation.md");
    expect(filed.join(" ")).not.toContain("THE-MAP");
  });
});
