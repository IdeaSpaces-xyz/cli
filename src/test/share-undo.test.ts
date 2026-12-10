import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../argv.js";

/**
 * Runs each named undo against a stand-in that applies grades as the service does, and compares the direct access it
 * leaves with what stood before, version history included.
 */
const ROOT = "n_0123456789abcdef01234567";
const REQUEST = "r_0123456789abcdef";
const ORDER = ["read", "write", "history", "space_copy", "git_fetch", "git_push"];
const GRADES = ["explore", "fork", "collaborate"] as const;
type Grade = (typeof GRADES)[number];

let person: Set<string>;
let team: Set<string>;
const sorted = (held: Set<string>) => ORDER.filter((capability) => held.has(capability));
const same = (a: Set<string>, b: Set<string>) => sorted(a).join() === sorted(b).join();
/** Who sees version history: Edit carries it, and so does a history right of its own. */
const seesHistory = (held: Set<string>) => held.has("write") || held.has("history") || held.has("git_fetch");

/** A person's grade is set: Edit and copy follow it, history and Git rows are only ever taken away. */
function applyPerson(grade: Grade): boolean {
  const before = new Set(person);
  if (grade !== "collaborate") person.delete("write");
  if (grade === "fork" || (grade === "explore" && before.has("write"))) person.delete("history");
  if (!person.has("read") && !person.has("write")) person.add("read");
  if (grade === "collaborate") person.add("write");
  if (grade === "explore") person.delete("space_copy"); else person.add("space_copy");
  person.delete("git_fetch"); person.delete("git_push");
  return !same(before, person);
}

/** A team's grade is exact, except that choosing Collaborate keeps history and Git it already holds. */
function applyTeam(grade: Grade): boolean {
  const desired = new Set(grade === "explore" ? ["read"] : grade === "fork" ? ["read", "space_copy"] : ["read", "write", "space_copy"]);
  if (grade === "collaborate" && team.has("history")) desired.add("history");
  if (grade === "collaborate" && (team.has("git_fetch") || team.has("git_push"))) ["history", "git_fetch", "git_push"].forEach((c) => desired.add(c));
  const changed = !same(desired, team);
  team = desired;
  return changed;
}

const standing = () => ({ user_id: 7, username: "bob", account_status: "active", direct_capabilities: sorted(person), effective_capabilities: sorted(person) });

vi.mock("../auth/credentials.js", () => ({ loadConfig: () => ({ apiUrl: "https://api.example.test", apiKey: "k" }) }));
vi.mock("../auth/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/api.js")>()),
  listPersonShares: async () => ({ standings: person.size ? [standing()] : [] }),
  addPersonShare: async (_c: unknown, target: string, body: { grade: Grade }) => {
    const changed = applyPerson(body.grade);
    return { target_node_id: target, grade: body.grade, share_history: false, status: changed ? "added" : "already_direct", recipient_route: "", relationship: { user_id: 7, username: "bob" } };
  },
  removePersonShare: async () => { person = new Set(); return { status: "removed" }; },
  listPersonShareInvites: async () => ({ invites: [] }),
  listEligibleTeamAudiences: async () => [{ audience: "org_members", hostname: "acme.com", org_node_id: "n_org", grantee: "g", label: "Acme", role: "OWNER" }],
  listTeamShares: async () => ({ relationships: team.size ? [{ org_node_id: "n_org", hostname: "acme.com", direct_capabilities: sorted(team), grade: null }] : [] }),
  setTeamShare: async (_c: unknown, _t: string, _o: string, grade: Grade) => ({ status: applyTeam(grade) ? "shared" : "already_shared" }),
  removeTeamShare: async () => { team = new Set(); return { status: "removed" }; },
  listIncomingAccessRequests: async () => ({ requests: [{ id: REQUEST, target_node_id: ROOT, requester: "person:user_7" }] }),
  approveAccessRequest: async (_c: unknown, id: string, body: { grade: Grade }) => ({ id, target_node_id: ROOT, requested_grade: body.grade, approved_grade: body.grade, changed: applyPerson(body.grade) }),
}));

const { shareCommand } = await import("../commands/share.js");
const { requestCommand } = await import("../commands/request.js");

let stdout: string;
beforeEach(() => {
  person = new Set(); team = new Set(); stdout = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => { stdout += chunk; return true; }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation((() => true) as typeof process.stderr.write);
});

/** Run one `ideaspaces share|request …` command line as written. */
async function run(line: string): Promise<{ undo: string[] | null; undo_note?: string }> {
  stdout = "";
  const [, name, ...argv] = line.split(" ");
  const parsed = parseArgs([name, ...argv]);
  const command = name === "share" ? shareCommand : requestCommand;
  expect(await command.run(parsed.args, parsed.flags, { ...parsed.global, json: true, quiet: true }), line).toBe(0);
  return JSON.parse(stdout);
}

/** Everything someone can hold directly before a share: nothing, each grade, and older rights no grade writes. */
const BEFORE: Array<[string, string[], boolean]> = [
  ["nothing", [], true],
  ["Explore", ["read"], true],
  ["Copy", ["read", "space_copy"], true],
  ["Collaborate", ["read", "write", "space_copy"], true],
  ["Explore with history", ["read", "history"], false],
  ["Collaborate with a history row", ["read", "write", "history", "space_copy"], false],
  ["Git access", ["read", "git_fetch", "git_push"], false],
  ["Edit without copy", ["read", "write"], false],
];

const ACTS: Array<[string, (grade: Grade) => string, () => Set<string>, (held: Set<string>) => void]> = [
  ["share person", (grade) => `ideaspaces share person @bob --grade ${grade} --repo https://example.test/repos/${ROOT}`, () => person, (held) => { person = held; }],
  ["share team", (grade) => `ideaspaces share team acme.com --grade ${grade} --repo https://example.test/repos/${ROOT}`, () => team, (held) => { team = held; }],
  ["request approve", (grade) => `ideaspaces request approve ${REQUEST} --grade ${grade}`, () => person, (held) => { person = held; }],
];

describe.each(ACTS)("%s: what its undo gives back", (_act, line, held, set) => {
  for (const [name, capabilities, restorable] of BEFORE) {
    it.each(GRADES)(`from ${name}, at %s`, async (grade) => {
      set(new Set(capabilities));
      const before = new Set(held());
      const result = await run(line(grade));
      const changed = !same(before, held());
      if (!changed) { expect(result.undo).toEqual([]); return; }
      // Where no command can give it back, none is named, and the answer says why.
      if (!restorable) {
        expect(result.undo).toBeNull();
        expect(result.undo_note).toContain("no command gives back exactly that");
        return;
      }
      expect(result.undo).toHaveLength(1);
      await run(result.undo![0]);
      expect(sorted(held())).toEqual(sorted(before));
      expect(seesHistory(held())).toBe(seesHistory(before));
    });
  }
});
