import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../argv.js";

/** `--history` as typed, through the real argv parser, to what is asked of the service. */
const ROOT = "n_0123456789abcdef01234567";
const REPO = `https://example.test/repos/${ROOT}`;
const sent: Array<Record<string, unknown>> = [];

vi.mock("../auth/credentials.js", () => ({ loadConfig: () => ({ apiUrl: "https://api.example.test", apiKey: "k" }) }));
vi.mock("../auth/api.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth/api.js")>()),
  listPersonShares: async () => ({ standings: [] }),
  addPersonShare: async (_c: unknown, _t: string, body: Record<string, unknown>) => { sent.push(body); return { status: "added", grade: body.grade, share_history: body.share_history, relationship: { user_id: 7, username: "bob" } }; },
  listEligibleTeamAudiences: async () => [{ audience: "org_members", hostname: "acme.com", org_node_id: "n_org", grantee: "g", label: "Acme", role: "OWNER" }],
  listTeamShares: async () => ({ relationships: [] }),
  setTeamShare: async (_c: unknown, _t: string, _o: string, grade: string) => { sent.push({ grade }); return { status: "shared" }; },
}));

const { shareCommand } = await import("../commands/share.js");

let stdout: string;
let stderr: string;
beforeEach(() => {
  sent.length = 0; stdout = ""; stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string) => { stdout += chunk; return true; }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(((chunk: string) => { stderr += chunk; return true; }) as typeof process.stderr.write);
});

async function share(line: string): Promise<number> {
  const parsed = parseArgs(["share", ...line.split(" "), "--repo", REPO]);
  return shareCommand.run(parsed.args, parsed.flags, { ...parsed.global, quiet: true });
}

describe("share person --history", () => {
  it.each(["--history off", "--history=off", "--history false", "--history=false", "--history no", "--history 0", "--history OFF"])("%s asks for no history", async (flag) => {
    expect(await share(`person @bob ${flag}`)).toBe(0);
    expect(sent).toEqual([expect.objectContaining({ share_history: false })]);
    expect(stdout).not.toContain("with the trail");
    expect(stderr).not.toContain("Git clone");
  });

  it.each(["--history", "--history on", "--history=true", "--history yes", "--history 1"])("%s asks for history", async (flag) => {
    expect(await share(`person @bob ${flag}`)).toBe(0);
    expect(sent).toEqual([expect.objectContaining({ share_history: true })]);
  });

  it("asks for none when the flag is absent", async () => {
    expect(await share("person @bob")).toBe(0);
    expect(sent).toEqual([expect.objectContaining({ share_history: false })]);
  });

  it.each(["--history maybe", "--history=", "--history nope"])("%s is refused, and nothing is sent", async (flag) => {
    expect(await share(`person @bob ${flag}`)).toBe(1);
    expect(stderr).toContain("--history takes on or off");
    expect(sent).toEqual([]);
  });

  it("refuses Collaborate with history off, which includes it, and sends nothing", async () => {
    expect(await share("person @bob --grade collaborate --history off")).toBe(1);
    expect(stderr).toContain("Collaborate includes version history");
    expect(sent).toEqual([]);
  });
});

describe("share team --history", () => {
  it("shares at Explore with history off", async () => {
    expect(await share("team acme.com --history off")).toBe(0);
    expect(sent).toEqual([{ grade: "explore" }]);
  });

  it("shares at Copy with history off, and at Collaborate when history isn't named", async () => {
    expect(await share("team acme.com --grade copy --history off")).toBe(0);
    expect(await share("team acme.com --grade collaborate")).toBe(0);
    expect(sent).toEqual([{ grade: "fork" }, { grade: "collaborate" }]);
  });

  it.each(["collaborate", "editor"])("refuses %s with history off, and nothing is sent", async (grade) => {
    expect(await share(`team acme.com --grade ${grade} --history off`)).toBe(1);
    expect(stderr).toBe("At Collaborate a team always gets every earlier version, so it can't be shared with history off. Choose Explore or Copy. Nothing was shared.\n");
    expect(sent).toEqual([]);
  });

  it.each(["--history", "--history on", "--grade copy --history", "--grade collaborate --history"])("refuses %s, and says which level has the earlier versions", async (flag) => {
    expect(await share(`team acme.com ${flag}`)).toBe(1);
    expect(stderr).toBe("A team gets every earlier version at Collaborate, and never at Explore or Copy. Leave out --history. Nothing was shared.\n");
    expect(sent).toEqual([]);
  });
});
