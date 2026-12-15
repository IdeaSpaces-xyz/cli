import { describe, expect, it } from "vitest";
import { syncCommand } from "../commands/sync.js";

describe("sync help names who sets --expect", () => {
  it("says the app sets it inside Idea Explorer and an agent there can't pass it", () => {
    expect(syncCommand.usage).toContain("--expect <root_node_id|new>");
    expect(syncCommand.usage).toMatch(/In Idea Explorer the app sets --expect itself, from what the person allowed; an agent there can't pass it/);
  });
});
