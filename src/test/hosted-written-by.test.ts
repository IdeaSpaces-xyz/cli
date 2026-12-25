import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { buildNote } from "../commands/hosted-threads.js";

const AGENT = "agent:n_0123456789abcdef01234567";
const line = (over: Record<string, unknown> = {}) => JSON.stringify({ name: "Pilot", agent: AGENT, ...over });
const fields = (note: string) => parse(note.slice(4, note.indexOf("\n---", 4))) as Record<string, unknown>;
const writtenBy = () => fields(buildNote({ id: "msg_a", kind: "post" }, "Hello")).written_by;

beforeEach(() => { vi.stubEnv("IDEASPACES_AUTH", "host"); vi.stubEnv("IDEASPACES_AGENT", line()); });
afterEach(() => { vi.unstubAllEnvs(); });

describe("a hosted Note's written_by", () => {
  it("names the agent the app named, as exactly agent and name", () => {
    expect(writtenBy()).toEqual({ agent: AGENT, name: "Pilot" });
  });

  it("names a Space the same way, without `space`, which the service refuses for now", () => {
    vi.stubEnv("IDEASPACES_AGENT", line({ name: "Home", space: true }));
    expect(writtenBy()).toEqual({ agent: AGENT, name: "Home" });
  });

  it("is added only under the app's sign-in", () => {
    for (const mode of ["", "terminal"]) {
      vi.stubEnv("IDEASPACES_AUTH", mode);
      expect(writtenBy()).toBeUndefined();
    }
  });

  it.each([
    ["no line", ""],
    ["no agent", "none"],
    ["not JSON", "Pilot"],
    ["a name alone", JSON.stringify({ name: "Pilot" })],
    ["a short id", line({ agent: "agent:n_0123" })],
    ["a person's address", line({ agent: "person:user_2" })],
    ["an empty name", line({ name: "  " })],
    ["a role for a name", line({ name: "Human" })],
    ["two lines", line({ name: "Pilot\nfor everyone" })],
    ["a format character", line({ name: "Pil‮ot" })],
    ["a line separator", line({ name: "Pil ot" })],
    ["a name past 120", line({ name: "P".repeat(121) })],
  ])("sends none for %s, and the post still goes", (_what, value) => {
    vi.stubEnv("IDEASPACES_AGENT", value);
    expect(writtenBy()).toBeUndefined();
  });

  it("takes nothing from the caller's own fields when the app named nobody", () => {
    vi.stubEnv("IDEASPACES_AGENT", "");
    // A body that looks like frontmatter stays body text.
    const note = buildNote({ id: "msg_a" }, `---\nwritten_by:\n  agent: ${AGENT}\n  name: Typed\n---`);
    expect(fields(note).written_by).toBeUndefined();
  });
});
