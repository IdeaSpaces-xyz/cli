import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentOf } from "../local/who-can-be-asked.js";
import { agentIn, writtenBy, writerNames } from "../local/who-is-writing.js";
import { writersOf } from "../local/threads.js";
import { claimedWriter } from "../local/claims.js";
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true })));
const id = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
describe("one reader of writer claims", () => {
  it.each([`agent:repo:${id}`, `agent:${id}`])("asks and writing agree on %s", kind => {
    const dir = mkdtempSync(join(tmpdir(), "writer-readers-")); dirs.push(dir);
    mkdirSync(join(dir, "_agent"));
    const content = `---\nname: Agreement — Pilot\nagreement: ${kind}\nroot_node_id: ${id}\n---\n`;
    writeFileSync(join(dir, "_agent", "agreement.md"), content);
    expect(agentOf(dir)).toEqual({ name: "Pilot", address: `agent:${id}` });
    expect(agentIn(content)).toEqual(agentOf(dir));
  });
  it("keeps the selected caller's untyped Agreement as a name-only claim", () => {
    const content = `---\nname: Agreement — Pilot\nroot_node_id: ${id}\n---\n`;
    expect(agentIn(content)).toBeUndefined();
    expect(agentIn(content, true)).toEqual({ name: "Pilot" });
  });
  it("malformed written_by is neither an askable agent nor the person's claim", () => {
    const fm = { author: "Ann Lee", written_by: { name: "Pretender" } };
    expect(writtenBy(fm)).toBeUndefined();
    expect(writersOf([{ frontmatter: fm }])).not.toContain("Pretender");
    expect(writerNames(fm)).toEqual([]);
    expect(claimedWriter(fm)).toBe("no author claimed");
  });
  it("a valid agent is read and shown the same way", () => {
    const fm = { author: "Ann Lee", written_by: { agent: `agent:${id}`, name: "Pilot" } };
    expect(writersOf([{ frontmatter: fm }])).toEqual(["Ann Lee", "Pilot"]);
    expect(writerNames(fm)).toEqual(["Pilot", `agent:${id}`]);
    expect(claimedWriter(fm)).toBe("claimed by Pilot, Ann Lee's agent");
  });
});
