/** A local post says which of the host's conversations wrote it: `conversation` in its header, `Conversation:` on its commit. */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseTrailers } from "@ideaspaces/protocol";
import { appendPost, commitPost, createThread } from "../local/threads.js";
import { CONVERSATION_ON_POSTS, hostConversation } from "../local/who-is-writing.js";
import { threadsCommand } from "../commands/threads.js";

let space: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: space, encoding: "utf8" });

beforeEach(() => {
  space = mkdtempSync(join(tmpdir(), "post-conversation-"));
  git("init", "-q");
  git("config", "user.name", "Anna");
  git("config", "user.email", "anna@example.com");
  mkdirSync(join(space, "_agent"));
  writeFileSync(join(space, "_agent", "agreement.md"), "---\nname: Here\nsummary: A place.\n---\n");
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(space, { recursive: true, force: true }); });

describe("the conversation on a post", () => {
  it("is the host's word, one plain token", () => {
    expect(hostConversation({ IDEASPACES_CONVERSATION: "614111" })).toBe("614111");
    expect(hostConversation({})).toBeUndefined();
    for (const bad of ["a b", "x\nTurn: 3", "../x", "-1", "a".repeat(65)]) expect(hostConversation({ IDEASPACES_CONVERSATION: bad })).toBeUndefined();
  });

  it("is on by default, and switched off writes nothing whatever the host says", () => {
    expect(CONVERSATION_ON_POSTS).toBe(true);
    expect(hostConversation({ IDEASPACES_CONVERSATION: "614111" }, false)).toBeUndefined();
  });

  it("goes in the header and the commit's trailer, with one value", () => {
    const thread = createThread("2026-12-08-talk", "Talk", space);
    const { post, path } = appendPost(thread.path, { body: "Which one?", name: "Op: not a trailer", conversation: "614111" });
    expect(readFileSync(path, "utf8")).toMatch(/^conversation: "?614111"?$/m);
    expect(commitPost(path, `Thread talk: ${post.kind} ${post.id}\n\nOp: not a trailer`, "614111").committed).toBe(true);
    expect(parseTrailers(git("log", "-1", "--format=%B"))).toEqual({ conversation: "614111" });
  });

  it("is absent where the host named none", () => {
    const thread = createThread("2026-12-08-talk", "Talk", space);
    const { path } = appendPost(thread.path, { body: "A note." });
    expect(readFileSync(path, "utf8")).not.toMatch(/^conversation:/m);
    commitPost(path, "Thread talk: post");
    expect(git("log", "-1", "--format=%B")).not.toMatch(/Conversation:/);
  });
});

describe("the post command", () => {
  it("stamps the host's conversation, and takes no flag for it", async () => {
    const thread = createThread("2026-12-08-talk", "Talk", space);
    appendPost(thread.path, { body: "Opening." });
    vi.stubEnv("IDEASPACES_CONVERSATION", "681348");
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const cwd = process.cwd();
    process.chdir(space);
    try { expect(await threadsCommand.run(["post", thread.path], { message: "Which one?", "reply-to": "latest" }, { json: true } as never)).toBe(0); }
    finally { process.chdir(cwd); printed.mockRestore(); out.mockRestore(); }
    const newest = readdirSync(thread.path).filter((name) => /msg_.*\.md$/.test(name)).sort().at(-1)!;
    expect(readFileSync(join(thread.path, newest), "utf8")).toMatch(/^conversation: "?681348"?$/m);
    expect(parseTrailers(git("log", "-1", "--format=%B")).conversation).toBe("681348");
  });
});
