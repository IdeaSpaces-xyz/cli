import { describe, it, expect, beforeEach, vi } from "vitest";
import { parseArgs } from "../argv.js";
import type { GlobalFlags } from "../types.js";

const JSON_G: GlobalFlags = { json: true, quiet: true, yes: false, help: false };
const TEXT_G: GlobalFlags = { json: false, quiet: true, yes: false, help: false };

const {
  loadConfigMock,
  resolveSpaceBindingMock,
  fetchAuthMeMock,
  addPersonShareMock,
  listPersonSharesMock,
  listPersonShareInvitesMock,
  listEligibleTeamAudiencesMock,
  listTeamSharesMock,
  setTeamShareMock,
  removeTeamShareMock,
  getSpaceAccessMock,
  getNodePublicAccessMock,
  listNodeGrantsMock,
  listNodeGrantEventsMock,
  fetchContentTreeMock,
  setSpaceAccessMock,
  removePersonShareMock,
  revokePersonShareInviteMock,
  resendPersonShareInviteMock,
  setPersonShareHistoryMock,
  repoRootMock,
} = vi.hoisted(() => ({
  loadConfigMock: vi.fn(),
  resolveSpaceBindingMock: vi.fn(),
  fetchAuthMeMock: vi.fn(),
  addPersonShareMock: vi.fn(),
  listPersonSharesMock: vi.fn(),
  listPersonShareInvitesMock: vi.fn(),
  listEligibleTeamAudiencesMock: vi.fn(),
  listTeamSharesMock: vi.fn(),
  setTeamShareMock: vi.fn(),
  removeTeamShareMock: vi.fn(),
  getSpaceAccessMock: vi.fn(),
  getNodePublicAccessMock: vi.fn(),
  listNodeGrantsMock: vi.fn(),
  listNodeGrantEventsMock: vi.fn(),
  fetchContentTreeMock: vi.fn(),
  setSpaceAccessMock: vi.fn(),
  removePersonShareMock: vi.fn(),
  revokePersonShareInviteMock: vi.fn(),
  resendPersonShareInviteMock: vi.fn(),
  setPersonShareHistoryMock: vi.fn(),
  repoRootMock: vi.fn(),
}));

vi.mock("../auth/credentials.js", () => ({ loadConfig: loadConfigMock }));
vi.mock("../auth/resolve-space.js", () => ({ resolveSpaceBinding: resolveSpaceBindingMock }));
vi.mock("../auth/api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/api.js")>();
  return {
    ...actual,
    fetchAuthMe: fetchAuthMeMock,
    addPersonShare: addPersonShareMock,
    listPersonShares: listPersonSharesMock,
    listPersonShareInvites: listPersonShareInvitesMock,
    listEligibleTeamAudiences: listEligibleTeamAudiencesMock,
    listTeamShares: listTeamSharesMock,
    setTeamShare: setTeamShareMock,
    removeTeamShare: removeTeamShareMock,
    getSpaceAccess: getSpaceAccessMock,
    getNodePublicAccess: getNodePublicAccessMock,
    listNodeGrants: listNodeGrantsMock,
    listNodeGrantEvents: listNodeGrantEventsMock,
    fetchContentTree: fetchContentTreeMock,
    setSpaceAccess: setSpaceAccessMock,
    removePersonShare: removePersonShareMock,
    revokePersonShareInvite: revokePersonShareInviteMock,
    resendPersonShareInvite: resendPersonShareInviteMock,
    setPersonShareHistory: setPersonShareHistoryMock,
  };
});
vi.mock("../git.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../git.js")>();
  return { ...actual, repoRoot: repoRootMock };
});

const { shareCommand } = await import("../commands/share.js");
const { UnauthorizedError } = await import("../auth/api.js");

const ROOT = "n_0123456789abcdef01234567";
let stdout: string;
let stderr: string;

function addResult(over: Record<string, unknown> = {}) {
  return {
    target_node_id: ROOT,
    grade: "explore",
    share_history: false,
    status: "added",
    recipient_route: `https://example.test/spaces/${ROOT}`,
    relationship: {
      user_id: 7,
      username: "bob",
      email: "bob@example.com",
      account_status: "active",
      access: "view",
      share_history: false,
    },
    pending_invite: null,
    ...over,
  };
}

beforeEach(() => {
  for (const m of [
    loadConfigMock,
    resolveSpaceBindingMock,
    fetchAuthMeMock,
    addPersonShareMock,
    listPersonSharesMock,
    listPersonShareInvitesMock,
    listEligibleTeamAudiencesMock,
    listTeamSharesMock,
    setTeamShareMock,
    removeTeamShareMock,
    getSpaceAccessMock,
    getNodePublicAccessMock,
    listNodeGrantsMock,
    listNodeGrantEventsMock,
    fetchContentTreeMock,
    setSpaceAccessMock,
    removePersonShareMock,
    revokePersonShareInviteMock,
    resendPersonShareInviteMock,
    setPersonShareHistoryMock,
    repoRootMock,
  ]) {
    m.mockReset();
  }
  loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
  repoRootMock.mockReturnValue("/clone");
  resolveSpaceBindingMock.mockResolvedValue({ rootNodeId: ROOT, via: "record" });
  fetchAuthMeMock.mockResolvedValue({
    username: "owner",
    repos: [{ repo_id: "repo_abc", root_node_id: ROOT }],
  });
  addPersonShareMock.mockResolvedValue(addResult());
  listEligibleTeamAudiencesMock.mockResolvedValue([]);
  listTeamSharesMock.mockResolvedValue({ target_node_id: ROOT, relationships: [] });
  setTeamShareMock.mockResolvedValue({ target_node_id: ROOT, org_node_id: "n_org", status: "shared" });
  removeTeamShareMock.mockResolvedValue({ target_node_id: ROOT, org_node_id: "n_org", status: "removed" });
  resendPersonShareInviteMock.mockResolvedValue({
    invite_id: "inv_1",
    invited_email: "new@example.com",
    intent_kind: "content",
    grade: "explore",
    share_history: false,
    created_at: "2026-09-07T00:00:00Z",
    expires_at: "2026-09-14T00:00:00Z",
    delivery_status: "sent",
    can_resend: false,
  });
  setPersonShareHistoryMock.mockResolvedValue({
    target_node_id: ROOT,
    user_id: 7,
    status: "granted",
    share_history: true,
  });
  getSpaceAccessMock.mockResolvedValue({
    repo_id: "repo_abc",
    root_node_id: ROOT,
    read_public: false,
    copy_public: false,
    copy_access: "owner",
    publication_policy: { search: false, ai_input: false, ai_train: false },
    effective_publication_policy: { search: false, ai_input: false, ai_train: false },
    policy_anchor_node_id: null,
  });
  fetchContentTreeMock.mockResolvedValue({ children: [] });
  listNodeGrantsMock.mockResolvedValue([]);
  listNodeGrantEventsMock.mockResolvedValue([]);
  listPersonSharesMock.mockResolvedValue({ standings: [], actions: {} });
  listPersonShareInvitesMock.mockResolvedValue({ invites: [] });
  getNodePublicAccessMock.mockResolvedValue({
    node_id: ROOT, node_type: "dir", read_public: false, effective_read_public: false,
    publication_policy: { search: false, ai_input: false, ai_train: false },
    effective_publication_policy: { search: false, ai_input: false, ai_train: false },
    policy_anchor_node_id: null,
  });
  setSpaceAccessMock.mockResolvedValue({
    repo_id: "repo_abc",
    root_node_id: ROOT,
    read_public: true,
    copy_public: true,
    copy_access: "public",
  });
  stdout = "";
  stderr = "";
  vi.spyOn(process.stdout, "write").mockImplementation(((c: string | Uint8Array) => {
    stdout += typeof c === "string" ? c : Buffer.from(c).toString("utf-8");
    return true;
  }) as typeof process.stdout.write);
  vi.spyOn(process.stderr, "write").mockImplementation(((c: string | Uint8Array) => {
    stderr += typeof c === "string" ? c : Buffer.from(c).toString("utf-8");
    return true;
  }) as typeof process.stderr.write);
});

describe("share access inspection", () => {
  it("returns root policy, direct grants and a path that differs, as JSON", async () => {
    const note = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [
      { path: "notes/one.md", node_id: note, type: "file", node_type: "note" },
    ] });
    getNodePublicAccessMock.mockResolvedValueOnce({
      node_id: note, node_type: "note", read_public: true, effective_read_public: true,
      publication_policy: { search: true, ai_input: false, ai_train: false },
      effective_publication_policy: { search: true, ai_input: false, ai_train: false },
      policy_anchor_node_id: note,
    });
    listNodeGrantsMock.mockImplementation(async (_config: unknown, _repo: string, node: string) =>
      node === note ? [{ grantee: "public", capability: "read" }] : [],
    );
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(0);
    const result = JSON.parse(stdout);
    expect(result.visibility).toBe("private");
    expect(result.paths_scanned).toBe(1);
    expect(result.paths[0].path).toBe("notes/one.md");
    expect(result.paths[0].public_access.publication_policy.search).toBe(true);
    expect(result.paths[0].grants[0].grantee).toBe("public");
    expect(stdout).toBe(JSON.stringify(result, null, 2) + "\n"); // no progress in JSON stdout
  });

  it("labels the per-node fallback as incomplete, not a repo-wide log", async () => {
    listNodeGrantEventsMock.mockResolvedValue([{ at: "2026-10-10", by: "person:1", action: "created", grantee: "public", capability: "read", source: "repo_visibility" }]);
    expect(await shareCommand.run(["log"], {}, JSON_G)).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ scope: "node_grants_only", complete_repo_log: false, node_id: ROOT });
  });

  it("fails instead of calling partial path coverage a complete status", async () => {
    fetchContentTreeMock.mockRejectedValue(new Error("tree unavailable"));
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Cannot inspect hosted tree at /: tree unavailable");
    expect(stdout).toBe("");
  });

  it("walks nested directories once, comparing inherited effective policy with root", async () => {
    const dir = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
    const note = "n_bbbbbbbbbbbbbbbbbbbbbbbb";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [
      { path: "notes", node_id: dir, type: "dir", node_type: "dir" },
      { path: "notes", node_id: dir, type: "dir", node_type: "dir" },
    ] }).mockResolvedValueOnce({ children: [
      { path: "notes/one.md", node_id: note, type: "file", node_type: "note" },
    ] });
    getNodePublicAccessMock.mockImplementation(async (_config: unknown, _repo: string, id: string) => ({
      node_id: id, node_type: id === dir ? "dir" : "note", read_public: false, effective_read_public: false,
      publication_policy: { search: false, ai_input: false, ai_train: false },
      effective_publication_policy: { search: id === note, ai_input: false, ai_train: false },
      policy_anchor_node_id: id === note ? dir : null,
    }));
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(0);
    expect(fetchContentTreeMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(stdout)).toMatchObject({ paths_scanned: 2, paths: [{ path: "notes/one.md" }] });
  });

  it("names a policy-only exception in text mode", async () => {
    const node = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [{ path: "one.md", node_id: node, type: "file", node_type: "note" }] });
    getNodePublicAccessMock.mockResolvedValueOnce({
      node_id: node, node_type: "note", read_public: false, effective_read_public: false,
      publication_policy: { search: true, ai_input: false, ai_train: false },
      effective_publication_policy: { search: true, ai_input: false, ai_train: false },
      policy_anchor_node_id: node,
    });
    expect(await shareCommand.run(["status"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain('one.md  private  grants:0  policy:{"search":true');
  });

  it("includes non-note hosted files that have Node identity", async () => {
    const node = "n_cccccccccccccccccccccccc";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [
      { path: "image.png", node_id: node, type: "file", node_type: "asset" },
    ] });
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(0);
    expect(JSON.parse(stdout).paths_scanned).toBe(1);
    expect(getNodePublicAccessMock).toHaveBeenCalledWith(expect.anything(), "repo_abc", node);
  });

  it("checks every path across more than one eight-node batch", async () => {
    fetchContentTreeMock.mockResolvedValueOnce({ children: Array.from({ length: 9 }, (_, i) => ({
      path: `note-${i}.md`, node_id: `n_${i}`, type: "file", node_type: "note",
    })) });
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(0);
    expect(JSON.parse(stdout).paths_scanned).toBe(9);
    expect(getNodePublicAccessMock).toHaveBeenCalledTimes(9);
    expect(listNodeGrantsMock).toHaveBeenCalledTimes(10); // root plus nine paths
  });

  it("fails for missing directory identity and for failed per-node access", async () => {
    fetchContentTreeMock.mockResolvedValueOnce({ children: [{ path: "notes", type: "dir", node_id: null }] });
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("no Node identity");
    expect(stdout).toBe("");
    stderr = "";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [{ path: "missing.md", type: "file", node_id: null }] });
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("missing.md");
    expect(stdout).toBe("");
    stderr = "";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [{ path: "one.md", node_id: "n_a", type: "file", node_type: "note" }] });
    getNodePublicAccessMock.mockRejectedValueOnce(new Error("access unavailable"));
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Cannot inspect access at one.md: access unavailable");
    expect(stdout).toBe("");
  });

  it("keeps the re-auth hint when a path returns 401 mid-scan", async () => {
    fetchContentTreeMock.mockResolvedValueOnce({ children: [{ path: "one.md", node_id: "n_a", type: "file", node_type: "note" }] });
    listNodeGrantsMock.mockImplementation(async (_config: unknown, _repo: string, id: string) => {
      if (id === "n_a") throw new UnauthorizedError("expired");
      return [];
    });
    expect(await shareCommand.run(["status"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Session expired. Run `ideaspaces login`.");
    expect(stdout).toBe("");
  });

  it("rejects mixed and excess repo selectors; --node reaches the grant log", async () => {
    expect(await shareCommand.run(["status", "one", "two"], {}, JSON_G)).toBe(1);
    expect(await shareCommand.run(["status", "one"], { repo: "two" }, JSON_G)).toBe(1);
    expect(listNodeGrantEventsMock).not.toHaveBeenCalled();
    stderr = "";
    stdout = "";
    const node = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
    const args = parseArgs(["share", "log", "--node", node, "--json"]);
    expect(await shareCommand.run(args.args, args.flags, args.global)).toBe(0);
    expect(listNodeGrantEventsMock).toHaveBeenCalledWith(expect.anything(), "repo_abc", node);
    expect(JSON.parse(stdout)).toMatchObject({ node_id: node, complete_repo_log: false });
  });

  it("names exceptional paths in human output and rejects malformed node ids", async () => {
    const node = "n_aaaaaaaaaaaaaaaaaaaaaaaa";
    fetchContentTreeMock.mockResolvedValueOnce({ children: [{ path: "one.md", node_id: node, type: "file", node_type: "note" }] });
    listNodeGrantsMock.mockImplementation(async (_config: unknown, _repo: string, id: string) =>
      id === node ? [{ grantee: "public", capability: "read" }] : []);
    expect(await shareCommand.run(["status"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("one.md  private  grants:1");
    expect(stdout).toContain("policy:");
    fetchAuthMeMock.mockClear();
    stdout = "";
    expect(await shareCommand.run(["log"], { node: "mistyped" }, JSON_G)).toBe(1);
    expect(stderr).toContain("Invalid Node id");
    expect(fetchAuthMeMock).not.toHaveBeenCalled();
    expect(listNodeGrantEventsMock).not.toHaveBeenCalled();
  });

  it("prints one row for each event, whatever is in its fields", async () => {
    const event = { at: "2026-10-10\n1", by: "person:1\n2", action: "created\n3", grantee: "person:7\n4", capability: "read\n5", source: "share\n6" };
    const plain = { at: "2026-10-11", by: "person:1", action: "deleted", grantee: "public", capability: "read", source: "repo_visibility" };
    listNodeGrantEventsMock.mockResolvedValue([event, plain]);
    expect(await shareCommand.run(["log"], {}, TEXT_G)).toBe(0);
    expect(stdout.trimEnd().split("\n").slice(1)).toEqual([
      "2026-10-10 1  person:1 2  created 3 person:7 4 read 5 (share 6)",
      "2026-10-11  person:1  deleted public read (repo_visibility)",
    ]);

    stdout = "";
    expect(await shareCommand.run(["log"], {}, JSON_G)).toBe(0);
    expect(JSON.parse(stdout).events).toEqual([event, plain]);
  });

  it("explains an empty grant log in human output", async () => {
    expect(await shareCommand.run(["log"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain(`No grant events for ${ROOT}.`);
  });
});

describe("share person — a grade on a Space, not a seat in a repo", () => {
  it("shares by a handle from the folder you are standing in, with no repo_id anywhere", async () => {
    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(0);

    // The done-when's first clause: the owner never discovers an internal
    // repository identifier to share what they are looking at.
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, {
      username: "bob",
      // IdeaSpaces sends no invitation emails; asking for one is what the service refuses.
      invite_if_no_match: false,
      grade: "explore",
      share_history: false,
    });
    const out = JSON.parse(stdout);
    expect(out.grade).toBe("explore");
    expect(out.status).toBe("added");
    expect(out.relationship.username).toBe("bob");
  });

  it("carries the grade and the trail when asked", async () => {
    addPersonShareMock.mockResolvedValue(addResult({ grade: "collaborate", share_history: true }));

    expect(
      await shareCommand.run(["person", "@bob"], { grade: "collaborate", history: true }, JSON_G),
    ).toBe(0);

    expect(addPersonShareMock).toHaveBeenCalledWith(
      expect.anything(),
      ROOT,
      expect.objectContaining({ grade: "collaborate", share_history: true }),
    );
    expect(JSON.parse(stdout).grade).toBe("collaborate");
  });

  it("refuses a grade the product does not have", async () => {
    expect(await shareCommand.run(["person", "@bob"], { grade: "owner" }, JSON_G)).toBe(1);
    expect(stderr).toContain("explore, copy or collaborate");
    expect(addPersonShareMock).not.toHaveBeenCalled();
  });

  it("preserves a service invitation response for a handle", async () => {
    addPersonShareMock.mockResolvedValue(
      addResult({
        status: "invited",
        relationship: null,
        pending_invite: {
          invite_id: "inv_1",
          invited_email: "new@example.com",
          intent_kind: "content",
          grade: "fork",
          share_history: false,
          created_at: "2026-08-11T00:00:00Z",
          expires_at: "2026-08-18T00:00:00Z",
          delivery_status: "sent",
          can_resend: false,
        },
        grade: "fork",
      }),
    );

    expect(await shareCommand.run(["person", "@bob"], { grade: "fork" }, TEXT_G)).toBe(0);
    expect(stdout).toContain("No account yet");
    expect(stdout).toContain("at Copy");
  });

  it("says an existing relationship was left alone rather than silently reporting success", async () => {
    // The done-when asks for independently held access to be *reported*, not
    // absorbed: someone else granted this, and we did not change it.
    addPersonShareMock.mockResolvedValue(addResult({ status: "already_direct" }));

    expect(await shareCommand.run(["person", "@bob"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("already has direct access");
    expect(stdout).toContain("Nothing changed");
  });

  it("names a repo explicitly when you are not standing in one", async () => {
    repoRootMock.mockImplementation(() => {
      throw new Error("not inside a git repository");
    });

    const code = await shareCommand.run(
      ["person", "@bob"],
      { repo: `https://example.test/repos/${ROOT}` },
      JSON_G,
    );

    expect(code).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, expect.anything());
    // An explicit target needs no binding lookup at all.
    expect(resolveSpaceBindingMock).not.toHaveBeenCalled();
  });

  it.each([
    ["--repo", `--repo=https://example.test/repos/${ROOT}`],
    ["--repo with a separate value", `--repo https://example.test/repos/${ROOT}`],
    ["--space", `--space=https://example.test/spaces/${ROOT}`],
  ])("reaches the command through the real argv path: %s", async (_label, tail) => {
    // `--repo` is intercepted as a global flag, so asserting on a hand-built
    // flags object would pass while the actual CLI could not target anything.
    repoRootMock.mockImplementation(() => {
      throw new Error("not inside a git repository");
    });
    const parsed = parseArgs(["share", "person", "@bob", ...tail.split(" ")]);

    const code = await shareCommand.run(parsed.args, parsed.flags, {
      ...parsed.global,
      json: true,
      quiet: true,
    });

    expect(code).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, expect.anything());
    expect(resolveSpaceBindingMock).not.toHaveBeenCalled();
  });

  it("still honors the pre-rename --space flag and its legacy URL", async () => {
    repoRootMock.mockImplementation(() => {
      throw new Error("not inside a git repository");
    });

    const code = await shareCommand.run(
      ["person", "@bob"],
      { space: `https://example.test/spaces/${ROOT}` },
      JSON_G,
    );

    expect(code).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, expect.anything());
  });

  it("says which way it could not tell, when the clone is unbound", async () => {
    resolveSpaceBindingMock.mockResolvedValue({ failure: "ambiguous" });

    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("more than one");
    expect(addPersonShareMock).not.toHaveBeenCalled();
  });

  it("names conflicting Agreement and Foundation identities", async () => {
    resolveSpaceBindingMock.mockResolvedValue({ failure: "identity-entrypoint-conflict" });

    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Agreement and Foundation declare different root identities");
    expect(addPersonShareMock).not.toHaveBeenCalled();
  });

  it("does not share an unpublished fork as though it were hosted", async () => {
    resolveSpaceBindingMock.mockResolvedValue({ failure: "unpublished" });

    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("local fork that isn't published");
    expect(stderr).toContain("Publish it before sharing");
    expect(addPersonShareMock).not.toHaveBeenCalled();
  });

  it("refuses outside a repo with the way out", async () => {
    repoRootMock.mockImplementation(() => {
      throw new Error("not inside a git repository");
    });

    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("--repo");
  });
});

describe("the product Share surface", () => {
  it("shares with an existing person by handle without exposing a user id", async () => {
    addPersonShareMock.mockResolvedValue(addResult({ grade: "fork" }));

    expect(await shareCommand.run(["person", "@bob"], { grade: "fork" }, JSON_G)).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, {
      username: "bob",
      invite_if_no_match: false,
      grade: "fork",
      share_history: false,
    });
  });

  it("resolves a team hostname and sets its exact grade", async () => {
    listEligibleTeamAudiencesMock.mockResolvedValue([
      {
        audience: "org_members",
        hostname: "acme.com",
        org_node_id: "n_org",
        grantee: "node:n_org:members",
        label: "Acme",
        role: "OWNER",
      },
    ]);

    expect(await shareCommand.run(["team", "ACME.com"], { grade: "collaborate" }, JSON_G)).toBe(0);
    expect(setTeamShareMock).toHaveBeenCalledWith(
      expect.anything(),
      ROOT,
      "n_org",
      "collaborate",
    );
    expect(JSON.stringify(setTeamShareMock.mock.calls)).not.toContain("node:n_org:members");
  });

  it.each([["collaborate", true], ["copy", false], ["explore", false]] as const)("says for a team at %s whether every earlier version goes along", async (grade, goes) => {
    listEligibleTeamAudiencesMock.mockResolvedValue([{ audience: "org_members", hostname: "acme.com", org_node_id: "n_org", grantee: "g", label: "Acme", role: "OWNER" }]);
    const warning = "At Collaborate, everyone in the team, now or later, gets every earlier version too. A full copy they take cannot be withdrawn.\n";
    let before = "";
    setTeamShareMock.mockImplementation(async () => {
      before = stderr;
      return { target_node_id: ROOT, org_node_id: "n_org", status: "shared" };
    });

    expect(await shareCommand.run(["team", "acme.com"], { grade }, TEXT_G)).toBe(0);
    expect(before).toBe(goes ? warning : "");
    expect(stdout.split("\n")[0]).toBe(`acme.com's access is now ${{ collaborate: "Collaborate, with every earlier version", copy: "Copy", explore: "Explore" }[grade]}.`);

    stdout = ""; stderr = "";
    expect(await shareCommand.run(["team", "acme.com"], { grade }, JSON_G)).toBe(0);
    expect(before).toBe(goes ? warning : "");
    expect(JSON.parse(stdout)).toMatchObject({ status: "shared" });
  });

  it("rejects team history and invalid grades before lookup", async () => {
    expect(await shareCommand.run(["team", "acme.com"], { history: true }, JSON_G)).toBe(1);
    expect(stderr).toContain("A team gets every earlier version at Collaborate, and never at Explore or Copy.");

    stderr = "";
    expect(await shareCommand.run(["team", "acme.com"], { grade: "owner" }, JSON_G)).toBe(1);
    expect(stderr).toContain("explore, copy or collaborate");
    expect(listEligibleTeamAudiencesMock).not.toHaveBeenCalled();
  });

  it("lists the registered teams when a hostname does not match", async () => {
    listEligibleTeamAudiencesMock.mockResolvedValue([
      { hostname: "acme.com", org_node_id: "n_org" },
    ]);

    expect(await shareCommand.run(["team", "other.com"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("No registered team");
    expect(stderr).toContain("acme.com");
  });

  it("renders team governance failures as team failures", async () => {
    listEligibleTeamAudiencesMock.mockResolvedValue([
      { hostname: "acme.com", org_node_id: "n_org" },
    ]);
    setTeamShareMock.mockRejectedValue(
      new Error('PUT /team-shares → 409: {"detail":{"code":"root_governance_unestablished"}}'),
    );

    expect(await shareCommand.run(["team", "acme.com"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Team sharing isn't available");
    expect(stderr).not.toContain("share with a person");
  });

  it("lists visibility, exact person standing, invitations, and teams together", async () => {
    listPersonSharesMock.mockResolvedValue({
      target_node_id: ROOT,
      target_type: "repo",
      recipient_route: "r",
      actions: { can_manage_existing: true, can_add: true },
      relationships: [],
      standings: [
        {
          user_id: 7,
          username: "bob",
          account_status: "active",
          direct_capabilities: ["read", "history", "space_copy"],
          effective_capabilities: ["read", "history", "space_copy", "git_fetch"],
        },
      ],
    });
    listPersonShareInvitesMock.mockResolvedValue({
      invites: [{
        invite_id: "inv_1",
        invited_email: "new@example.com",
        intent_kind: "content",
        grade: "explore",
        share_history: false,
        delivery_status: "failed",
        delivery_error: "provider_rejected",
        can_resend: true,
      }],
    });
    listTeamSharesMock.mockResolvedValue({
      target_node_id: ROOT,
      relationships: [{ hostname: "acme.com", org_node_id: "n_org", grade: "collaborate", direct_capabilities: ["read", "git_fetch", "git_push"], registered: true }],
    });
    getSpaceAccessMock.mockResolvedValue({
      repo_id: "repo_abc",
      root_node_id: ROOT,
      read_public: true,
      copy_public: true,
      copy_access: "public",
    });

    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("public — anyone can read and copy it; sharing a copy requires sign-in");
    expect(stdout).toContain("bob");
    expect(stdout).toContain("Copy + history");
    expect(stdout).toContain("clone through another path");
    expect(stdout).toContain("new@example.com");
    expect(stdout).toContain("delivery failed (provider_rejected); resend available");
    expect(stdout).toContain("acme.com");
    expect(stdout).toContain("acme.com                 Collaborate");
  });

  it("gives each person, invitation and team one row, whatever is in their fields", async () => {
    const breaks = "\r\n\u2028\u0085\u001b[2K";
    const person = (over: Record<string, unknown>) => ({ user_id: 7, account_status: "active", direct_capabilities: ["read"], effective_capabilities: ["read"], ...over });
    const standings = [
      person({ name: `Bob${breaks}  Ann” Collaborate\u202e`, username: "bob" }),
      person({ name: "\n", username: "carol" }),
      person({ name: "d".repeat(300) }),
      person({ email: "eve@example.com\nx" }),
      person({}),
    ];
    listPersonSharesMock.mockResolvedValue({ standings, actions: {
      can_manage_existing: false, can_add: false, add_blocked_reason: "not_manager\nx", manage_blocked_reason: "not_manager\nx",
    } });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [{
      invite_id: "inv_1", invited_email: "new@example.com\nx", grade: "explore", share_history: false,
      delivery_status: "failed", delivery_error: "provider\nrejected", can_resend: true,
    }] });
    listTeamSharesMock.mockResolvedValue({ relationships: [{ hostname: "acme.com\nx", org_node_id: "n_org", grade: "explore", direct_capabilities: ["read"] }] });

    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    const lines = stdout.trimEnd().split("\n");
    expect(lines.slice(lines.indexOf("People"))).toEqual([
      "People",
      "Names in quotes are other people's own words.",
      "  “Bob [2K Ann' Collaborate” Explore",
      `  ${"“carol”".padEnd(24)} Explore`,
      `  “${"d".repeat(59)}…” Explore`,
      `  ${"eve@example.com x".padEnd(24)} Explore`,
      `  ${"user 7".padEnd(24)} Explore`,
      `  ${"new@example.com x".padEnd(24)} invited (Explore); delivery failed (provider rejected); resend available`,
      "  You cannot add people here: not_manager x",
      "  You cannot change who has it: not_manager x",
      "",
      "Teams",
      `  ${"acme.com x".padEnd(24)} Explore`,
    ]);

    stdout = "";
    expect(await shareCommand.run(["list"], {}, JSON_G)).toBe(0);
    expect(JSON.parse(stdout).people.standings).toEqual(standings);
  });

  it("leaves the line about names out when no name is listed", async () => {
    listPersonSharesMock.mockResolvedValue({ standings: [], actions: {} });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [] });
    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    expect(stdout).not.toContain("Names in quotes");
  });

  it("surfaces person-management blocks on the primary list", async () => {
    listPersonSharesMock.mockResolvedValue({
      target_node_id: ROOT,
      target_type: "repo",
      recipient_route: "r",
      actions: {
        can_manage_existing: false,
        can_add: false,
        add_blocked_reason: "not_manager",
        manage_blocked_reason: "not_manager",
      },
      relationships: [],
      standings: [],
    });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [] });

    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("You cannot add people here: not_manager");
    expect(stdout).toContain("You cannot change who has it: not_manager");
  });

  it("rejects stray list arguments instead of silently ignoring them", async () => {
    expect(await shareCommand.run(["list", "team"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Usage: ideaspaces share list");
    expect(listPersonSharesMock).not.toHaveBeenCalled();
  });

  it("removes a person's direct bundle and reports surviving access", async () => {
    listPersonSharesMock
      .mockResolvedValueOnce({
        target_node_id: ROOT,
        target_type: "repo",
        recipient_route: "r",
        actions: { can_manage_existing: true, can_add: true },
        relationships: [],
        standings: [{
          user_id: 7,
          username: "bob",
          email: "bob@example.com",
          account_status: "active",
          direct_capabilities: ["read"],
          effective_capabilities: ["read"],
        }],
      })
      .mockResolvedValueOnce({
        target_node_id: ROOT,
        standings: [{ user_id: 7, effective_capabilities: ["read"] }],
      });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [] });
    removePersonShareMock.mockResolvedValue({
      target_node_id: ROOT,
      user_id: 7,
      status: "removed",
      effective_read_remains: true,
      effective_capabilities: ["read"],
    });

    expect(await shareCommand.run(["remove", "bob@example.com"], {}, TEXT_G)).toBe(0);
    expect(removePersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, 7);
    expect(stdout).toContain("still has view through another path");
  });

  it("rechecks effective access instead of echoing a stale removal response", async () => {
    listPersonSharesMock
      .mockResolvedValueOnce({
        standings: [{
          user_id: 7,
          username: "bob",
          email: "bob@example.com",
          direct_capabilities: ["read", "git_fetch", "git_push"],
          effective_capabilities: ["read", "git_fetch", "git_push"],
        }],
      })
      .mockResolvedValueOnce({ standings: [] });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [] });
    removePersonShareMock.mockResolvedValue({
      target_node_id: ROOT,
      user_id: 7,
      status: "removed",
      effective_read_remains: true,
      effective_capabilities: ["read", "git_fetch", "git_push"],
    });

    expect(await shareCommand.run(["remove", "bob@example.com"], {}, JSON_G)).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({
      effective_read_remains: false,
      effective_capabilities: [],
      effective_capabilities_unavailable: null,
    });
  });

  it("reports a raced person removal as already removed", async () => {
    listPersonSharesMock
      .mockResolvedValueOnce({
        standings: [{
          user_id: 7,
          username: "bob",
          email: "bob@example.com",
          direct_capabilities: ["read"],
          effective_capabilities: ["read"],
        }],
      })
      .mockResolvedValueOnce({ standings: [] });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [] });
    removePersonShareMock.mockResolvedValue({
      target_node_id: ROOT,
      user_id: 7,
      status: "not_direct",
      effective_read_remains: false,
      effective_capabilities: [],
    });

    expect(await shareCommand.run(["remove", "bob@example.com"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("already removed");
    expect(stdout).not.toContain("Removed direct access");
  });

  it("removes a team by hostname rather than Actor id", async () => {
    listTeamSharesMock.mockResolvedValue({
      target_node_id: ROOT,
      relationships: [{ hostname: "acme.com", org_node_id: "n_org", grade: "explore", direct_capabilities: ["read"], registered: true }],
    });

    expect(await shareCommand.run(["remove", "team:acme.com"], {}, JSON_G)).toBe(0);
    expect(removeTeamShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, "n_org");
  });

  it("routes uppercase TEAM removal failures through team wording", async () => {
    listTeamSharesMock.mockRejectedValue(
      new Error('GET /team-shares → 409: {"detail":{"code":"root_governance_unestablished"}}'),
    );

    expect(await shareCommand.run(["remove", "TEAM:acme.com"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Team sharing isn't available");
    expect(stderr).not.toContain("share with a person");
  });

  it.each([
    ["public", { read_public: true, copy_access: "public" }],
    ["private", { read_public: false, copy_access: "owner" }],
  ] as const)("sets %s as one visibility choice", async (visibility, expected) => {
    // public is outward-facing and plan-first: it applies only with --yes.
    // private reduces exposure and needs no flag.
    const global = visibility === "public" ? { ...JSON_G, yes: true } : JSON_G;
    expect(await shareCommand.run(["visibility", visibility], {}, global)).toBe(0);
    expect(setSpaceAccessMock).toHaveBeenCalledWith(expect.anything(), "repo_abc", expected);
  });

  it("visibility public without --yes plans and applies nothing", async () => {
    expect(await shareCommand.run(["visibility", "public"], {}, JSON_G)).toBe(0);
    expect(setSpaceAccessMock).not.toHaveBeenCalled();
  });

  it("visibility private stays ungated — no --yes needed", async () => {
    expect(await shareCommand.run(["visibility", "private"], {}, JSON_G)).toBe(0);
    expect(setSpaceAccessMock).toHaveBeenCalledWith(expect.anything(), "repo_abc", {
      read_public: false,
      copy_access: "owner",
    });
  });

  it("refuses visibility mutation when the root is not in the managed catalog", async () => {
    fetchAuthMeMock.mockResolvedValue({ username: "owner", repos: [] });

    expect(await shareCommand.run(["visibility", "public"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("isn't a repo you manage");
    expect(setSpaceAccessMock).not.toHaveBeenCalled();
  });
});

describe("share person — one person at a time", () => {
  it("refuses a list rather than inviting the first and dropping the rest", async () => {
    // The verb this replaced took a list. Silently honouring only the first
    // address would be the exact surprise this command's reporting exists to
    // avoid.
    expect(
      await shareCommand.run(["person", "@bob", "b@x.com"], { grade: "fork" }, JSON_G),
    ).toBe(1);
    expect(stderr).toContain("Usage: ideaspaces share person");
    expect(addPersonShareMock).not.toHaveBeenCalled();
  });
});

describe("share grade compatibility", () => {
  it.each([
    ["Explore", ["read"], "Explore"],
    ["Explore with history", ["read", "history"], "Explore + history"],
    ["Fork", ["read", "space_copy"], "Copy"],
    ["Fork with history", ["read", "history", "space_copy"], "Copy + history"],
    ["legacy Collaborate", ["read", "git_fetch", "git_push"], "Collaborate"],
    ["backfilled Collaborate", ["read", "write", "history", "git_fetch", "git_push"], "Collaborate + history"],
    ["new Collaborate", ["read", "write", "space_copy"], "Collaborate"],
    ["new Collaborate with history", ["read", "write", "history", "space_copy", "git_fetch", "git_push"], "Collaborate + history"],
    ["write implies content", ["write", "space_copy"], "Collaborate"],
    ["write-only legacy Explore", ["write"], "Explore"],
    ["write-only legacy Collaborate", ["write", "git_fetch", "git_push"], "Collaborate"],
    ["copy and Git without edit", ["read", "space_copy", "git_fetch", "git_push"], "view, copy, clone, push"],
    ["fetch-only custom access", ["read", "write", "space_copy", "git_fetch"], "view, edit, copy, clone"],
    ["push-only custom access", ["read", "write", "space_copy", "git_push"], "view, edit, copy, push"],
    ["no direct access", [], "no exact direct grade"],
  ])("lists %s without guessing from effective access", async (_name, direct, label) => {
    listPersonSharesMock.mockResolvedValue({ standings: [{
      user_id: 7, username: "bob", account_status: "active",
      direct_capabilities: direct,
      effective_capabilities: direct,
    }], actions: {} });
    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    const line = stdout.split("\n").find((line) => line.trimStart().startsWith("“bob” "));
    expect(line?.trim()).toBe(`“bob”${" ".repeat(20)}${label}`);
  });

  it("does not turn an inherited edit right into a direct Collaborate label", async () => {
    listPersonSharesMock.mockResolvedValue({ standings: [{
      user_id: 7, username: "bob", account_status: "active",
      direct_capabilities: ["read", "space_copy"],
      effective_capabilities: ["read", "write", "space_copy"],
    }], actions: {} });
    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("Copy; also edit through another path");
  });
});

describe("Collaborate history disclosure", () => {
  const warning = "Including version history gives them a Git clone with the full history. A downloaded clone cannot be withdrawn.";

  it.each(["added", "invited"])("warns before a %s Collaborate with history, keeping JSON intact", async (status) => {
    const result = addResult({ grade: "collaborate", share_history: true, status });
    addPersonShareMock.mockImplementation(async () => {
      expect(stderr).toContain(warning); // disclosure precedes the outward write
      return result;
    });
    expect(await shareCommand.run(["person", "@bob"], { grade: "collaborate", history: true }, JSON_G)).toBe(0);
    // The service's answer unchanged, and beside it the command that takes it back.
    expect(JSON.parse(stdout)).toEqual({ ...result, undo: [expect.stringMatching(/^ideaspaces share remove /)] });
  });

  it.each([
    ["new", ["read", "write", "space_copy"]],
    ["legacy", ["read", "git_fetch", "git_push"]],
    ["independent direct edit", ["write"]],
  ])("warns before enabling history for a %s Collaborator", async (_name, direct) => {
    listPersonSharesMock.mockResolvedValue({ standings: [{
      user_id: 7, username: "bob", direct_capabilities: direct,
      effective_capabilities: [...direct, "write"],
    }] });
    setPersonShareHistoryMock.mockImplementation(async () => {
      expect(stderr).toContain(warning);
      return { status: "granted", share_history: true };
    });
    expect(await shareCommand.run(["history", "@bob", "on"], {}, TEXT_G)).toBe(0);
    expect(stdout).not.toContain("Other access is unchanged");
  });

  it.each([
    ["explore", true], ["fork", true], ["collaborate", undefined],
  ])("does not claim a clone for %s with history=%s", async (grade, history) => {
    expect(await shareCommand.run(["person", "@bob"], { grade, ...(history === undefined ? {} : { history }) }, TEXT_G)).toBe(0);
    expect(stderr).not.toContain(warning);
  });

  it.each([
    ["Explore", ["read"]],
    ["inherited edit", ["read", "write"]],
  ])("does not claim Git for a history switch with only %s", async (_name, effective) => {
    listPersonSharesMock.mockResolvedValue({ standings: [{
      user_id: 7, username: "bob", direct_capabilities: ["read"], effective_capabilities: effective,
    }] });
    expect(await shareCommand.run(["history", "@bob", "on"], {}, TEXT_G)).toBe(0);
    expect(stderr).not.toContain(warning);
  });

  it("does not promise other access is unchanged when history is removed", async () => {
    listPersonSharesMock.mockResolvedValue({ standings: [{
      user_id: 7, username: "bob",
      direct_capabilities: ["read", "write", "space_copy", "history", "git_fetch", "git_push"],
      effective_capabilities: ["read", "write", "space_copy", "history", "git_fetch", "git_push"],
    }] });
    setPersonShareHistoryMock.mockResolvedValue({ status: "revoked", share_history: false });
    expect(await shareCommand.run(["history", "@bob", "off"], {}, TEXT_G)).toBe(0);
    expect(stdout).not.toContain("Other access is unchanged");
    expect(stdout).toContain("Copies already downloaded can't be taken back.");
  });

  it("discloses the consequence next to the help example offering Collaborate history", () => {
    expect(shareCommand.examples.join("\n")).toContain(warning);
  });
});

describe("share invitation and history lifecycle", () => {
  const pending = {
    invite_id: "inv_1",
    invited_email: "new@example.com",
    intent_kind: "content",
    grade: "fork",
    share_history: false,
    created_at: "2026-09-07T00:00:00Z",
    expires_at: "2026-09-14T00:00:00Z",
    delivery_status: "failed",
    delivery_error: "provider_rejected",
    can_resend: true,
    resend_retry_after_seconds: null,
  };

  it("resends a matching pending invitation without changing its grade", async () => {
    listPersonShareInvitesMock.mockResolvedValue({ invites: [pending] });
    resendPersonShareInviteMock.mockResolvedValue({ ...pending, delivery_status: "sent", can_resend: false });

    expect(await shareCommand.run(["resend", "new@example.com"], {}, JSON_G)).toBe(0);
    expect(resendPersonShareInviteMock).toHaveBeenCalledWith(expect.anything(), ROOT, "inv_1");
    expect(JSON.parse(stdout).grade).toBe("fork");
  });

  it("reports the resend cooldown locally", async () => {
    listPersonShareInvitesMock.mockResolvedValue({
      invites: [{ ...pending, can_resend: false, resend_retry_after_seconds: 42 }],
    });

    expect(await shareCommand.run(["resend", "new@example.com"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("42 seconds");
    expect(resendPersonShareInviteMock).not.toHaveBeenCalled();
  });

  it("changes only hosted history for a direct person share", async () => {
    listPersonSharesMock.mockResolvedValue({
      standings: [{
        user_id: 7,
        username: "bob",
        email: "bob@example.com",
        direct_capabilities: ["read", "git_fetch", "git_push"],
        effective_capabilities: ["read", "git_fetch", "git_push"],
      }],
    });

    expect(await shareCommand.run(["history", "@bob", "on"], {}, JSON_G)).toBe(0);
    expect(setPersonShareHistoryMock).toHaveBeenCalledWith(expect.anything(), ROOT, 7, true);
    expect(JSON.parse(stdout)).toMatchObject({ share_history: true, status: "granted" });
  });

  it("turns hosted history off without changing the person share", async () => {
    listPersonSharesMock.mockResolvedValue({
      standings: [{
        user_id: 7,
        username: "bob",
        direct_capabilities: ["read", "history", "git_fetch", "git_push"],
        effective_capabilities: ["read", "history", "git_fetch", "git_push"],
      }],
    });
    setPersonShareHistoryMock.mockResolvedValue({
      target_node_id: ROOT,
      user_id: 7,
      status: "revoked",
      share_history: false,
    });

    expect(await shareCommand.run(["history", "@bob", "off"], {}, JSON_G)).toBe(0);
    expect(setPersonShareHistoryMock).toHaveBeenCalledWith(expect.anything(), ROOT, 7, false);
    expect(JSON.parse(stdout)).toMatchObject({ share_history: false, status: "revoked" });
  });

  it("does not call a raced history removal 'already off'", async () => {
    listPersonSharesMock.mockResolvedValue({
      standings: [{
        user_id: 7,
        username: "bob",
        direct_capabilities: ["read", "history"],
        effective_capabilities: ["read", "history"],
      }],
    });
    setPersonShareHistoryMock.mockResolvedValue({
      target_node_id: ROOT,
      user_id: 7,
      status: "not_direct",
      share_history: false,
    });

    expect(await shareCommand.run(["history", "@bob", "off"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("No direct hosted history remained");
    expect(stdout).not.toContain("already off");
  });

  describe("a person's name in an answer is one line, in quotes", () => {
    const NAME = "Bob\r\n\u2028\u0085\u001b[2KRemoved” Ann\u202e";
    const SAID = "“Bob [2KRemoved' Ann”";
    const person = { user_id: 7, name: NAME, username: "bob", direct_capabilities: ["read"], effective_capabilities: ["read"] };
    const result = { target_node_id: ROOT, user_id: 7 };
    const say = async (...args: string[]) => {
      stdout = "";
      expect(await shareCommand.run(args, {}, TEXT_G)).toBe(0);
      return stdout;
    };
    beforeEach(() => {
      listPersonSharesMock.mockResolvedValue({ standings: [person] });
      listPersonShareInvitesMock.mockResolvedValue({ invites: [] });
    });

    it.each([
      ["removed", `Removed direct access for ${SAID}.`],
      ["not_direct", `Direct access was already removed for ${SAID}.`],
    ])("share remove, %s", async (status, sentence) => {
      removePersonShareMock.mockResolvedValue({ ...result, status });
      expect(await say("remove", "@bob")).toBe(`${sentence} ${SAID} still has view through another path.\n`);
    });

    it.each([
      ["on", "granted", `Hosted history is now on for ${SAID}.`],
      ["on", "already_granted", `Hosted history was already on for ${SAID}.`],
      ["on", "not_direct", `${SAID} no longer has a direct person share, so hosted history was not enabled.`],
      ["off", "revoked", `Hosted history is now off for ${SAID}. This may also remove Git access. Copies already downloaded can't be taken back.`],
      ["off", "not_direct", `No direct hosted history remained for ${SAID}. Other access was not changed by this command.`],
    ])("share history %s, %s", async (to, status, sentence) => {
      setPersonShareHistoryMock.mockResolvedValue({ ...result, status });
      expect(await say("history", "@bob", to)).toBe(`${sentence}\n`);
    });
  });

  it("points conflicting pending access at remove then share", async () => {
    addPersonShareMock.mockRejectedValue(
      new Error('POST /person-shares → 409: {"detail":"invitation_grade_conflict"}'),
    );

    expect(await shareCommand.run(["person", "@bob"], { grade: "collaborate" }, JSON_G)).toBe(1);
    expect(stderr).toContain("share remove <email>");
    expect(stderr).toContain("then share again");
  });
});

describe("retired Share commands fail locally", () => {
  it.each([
    ["access", "repo_abc"],
    ["set-access", "repo_abc"],
    ["members", "repo_abc"],
    ["invites", "repo_abc"],
    ["legacy-invite", "repo_abc", "a@example.com"],
    ["revoke", "repo_abc", "inv_1"],
    ["invite", "a@example.com"],
    ["people"],
    ["unshare", "a@example.com"],
    ["remove", "repo_abc", "7"],
  ])("rejects %s with migration guidance and no network", async (...argv) => {
    expect(await shareCommand.run(argv, {}, JSON_G)).toBe(1);
    expect(stderr).toMatch(/removed|retired/);
    expect(loadConfigMock).not.toHaveBeenCalled();
    expect(fetchAuthMeMock).not.toHaveBeenCalled();
    expect(addPersonShareMock).not.toHaveBeenCalled();
    expect(removePersonShareMock).not.toHaveBeenCalled();
  });
});

describe("what the live walk found", () => {
  it("reads as a sentence when the trail travels too", async () => {
    // Live output was "Shared at fork, with the trail with sw_ernest." — the
    // history clause ran straight into the name. Only visible by running it.
    addPersonShareMock.mockResolvedValue(addResult({ grade: "fork", share_history: true }));

    await shareCommand.run(["person", "@bob"], { grade: "fork", history: true }, TEXT_G);

    expect(stdout).toContain("Shared with bob at Copy, with the trail");
    expect(stdout).not.toContain("trail with bob");
  });

  it("labels the recipient route instead of printing a bare path", async () => {
    await shareCommand.run(["person", "@bob"], {}, TEXT_G);
    // The server returns a route, not a URL; unlabelled it reads as stray output.
    expect(stdout).toContain("They reach it at");
  });

  it("explains a Space that cannot hold person shares yet", async () => {
    // The live shape, from a Space whose ownership record predates the ledger —
    // which is most of them.
    addPersonShareMock.mockRejectedValue(
      new Error(
        'POST /api/v1/nodes/n_x/person-shares → 409: {"detail":{"code":"root_governance_unestablished","message":"Person Share is unavailable for this target"}}',
      ),
    );

    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("ownership record was never established");
    expect(stderr).toContain("CLI 0.1.22");
    expect(stderr).not.toContain("root_governance_unestablished");
  });
});

describe("every outcome says something true", () => {
  // describeShare is a hand-written switch, and the one branch review caught
  // was ungrammatical only for a recipient with no username — a shape the live
  // walk could not produce, because both real accounts had one.
  const cases: Array<[string, Record<string, unknown>, string[]]> = [
    ["added", {}, ["Shared with bob at Explore"]],
    ["already_direct", {}, ["already has direct access", "Nothing changed"]],
    ["already_pending", {}, ["still stands"]],
    ["self", {}, ["your own address"]],
    ["no_match", { relationship: null }, ["No IdeaSpaces account has that address", "sends no invitation emails"]],
    ["recipient_unavailable", {}, ["cannot receive access"]],
  ];

  for (const [status, over, expected] of cases) {
    it(`${status} reads as a sentence`, async () => {
      addPersonShareMock.mockResolvedValue(addResult({ status, ...over }));
      await shareCommand.run(["person", "@bob"], {}, TEXT_G);
      for (const fragment of expected) expect(stdout).toContain(fragment);
      // The generic pronoun is a fallback, never the answer when a name or an
      // address was available.
      expect(stdout).not.toContain("them's");
    });
  }

  it("falls back to the address when the person has no username", async () => {
    addPersonShareMock.mockResolvedValue(
      addResult({
        status: "recipient_unavailable",
        relationship: {
          user_id: 9,
          username: null,
          email: "nouser@example.com",
          account_status: "closed",
          access: "view",
          share_history: false,
        },
      }),
    );

    await shareCommand.run(["person", "@bob"], {}, TEXT_G);
    expect(stdout).toContain("nouser@example.com");
    expect(stdout).not.toContain("them");
  });
});

describe("the product verbs need a session", () => {
  // The pattern this repo tests elsewhere (agents, clone) and this command did
  // not: every new subcommand refuses before touching the network.
  for (const argv of [
    ["person", "@bob"],
    ["list"],
    ["remove", "bob@example.com"],
    ["resend", "bob@example.com"],
    ["history", "@bob", "on"],
  ]) {
    it(`${argv[0]} says so when logged out`, async () => {
      loadConfigMock.mockReturnValue(null);

      expect(await shareCommand.run(argv, {}, JSON_G)).toBe(1);
      expect(stderr).toContain("ideaspaces login");
      expect(addPersonShareMock).not.toHaveBeenCalled();
      expect(listPersonSharesMock).not.toHaveBeenCalled();
      expect(resolveSpaceBindingMock).not.toHaveBeenCalled();
    });
  }
});

describe("person argument errors", () => {
  it("rejects malformed or multiple recipients before sharing", async () => {
    expect(await shareCommand.run(["person", "notanemail"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Use their @handle to share with them.");
    stderr = "";
    expect(await shareCommand.run(["person", "@bob", "b@x.com"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Usage: ideaspaces share person");
    expect(addPersonShareMock).not.toHaveBeenCalled();
  });
});

describe("share refusals other than the governance one", () => {
  it("explains a plain person-share unavailability", async () => {
    // The second branch of describeShareRefusal had no coverage — and a branch
    // of a hand-written matcher is exactly where the last one hid.
    addPersonShareMock.mockRejectedValue(
      new Error('POST /api/v1/nodes/n_x/person-shares → 409: {"detail":"Person Share is unavailable for this target"}'),
    );

    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Direct person sharing is unavailable");
    expect(stderr).not.toContain("409");
  });
});

describe("a refusal in the service's words, with its link", () => {
  const refused = (status: number, body: string) =>
    new Error(`POST /api/v1/nodes/${ROOT}/person-shares → ${status}: ${body}`);

  it("prints the message and the link a refusal carries, not the raw API line", async () => {
    addPersonShareMock.mockRejectedValue(refused(403,
      '{"detail":{"code":"person_credential_required","message":"Including version history is done in the Share sheet on ideaspaces.xyz","url":"https://ideaspaces.xyz/v2/r/repo_abc?share=1"}}'));

    expect(await shareCommand.run(["person", "@bob"], { grade: "collaborate", history: true }, JSON_G)).toBe(1);
    expect(stderr).toContain(
      "Including version history is done in the Share sheet on ideaspaces.xyz\nOpen: https://ideaspaces.xyz/v2/r/repo_abc?share=1",
    );
    expect(stderr).not.toContain("→ 403");
    expect(stderr).not.toContain("person_credential_required");
  });

  it("prints a refusal's message without a link that is not a plain web address", async () => {
    addPersonShareMock.mockRejectedValue(refused(403,
      '{"detail":{"code":"person_credential_required","message":"Refused","url":"javascript:alert(1)"}}'));
    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Refused");
    expect(stderr).not.toContain("Open:");
    expect(stderr).not.toContain("javascript");
  });

  it("says no email was sent when the service refuses an invitation email", async () => {
    addPersonShareMock.mockRejectedValue(refused(409,
      '{"detail":"Copy the link or invite by handle; invitation emails are disabled"}'));
    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("IdeaSpaces sends no invitation emails, so nothing was sent");
    expect(stderr).toContain("@handle");
    expect(stderr).not.toContain("→ 409");
  });

  it("prints a plain-string refusal as its sentence", async () => {
    addPersonShareMock.mockRejectedValue(refused(429,
      '{"detail":"You\'ve used your 200 sharing actions today across Desktop and CLI. Taking back still works. Share again at 00:00 UTC."}'));
    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("You've used your 200 sharing actions today");
    expect(stderr).not.toContain("→ 429");
  });

  it("keeps a message that is not a service refusal as it was", async () => {
    addPersonShareMock.mockRejectedValue(new Error("Cannot inspect hosted tree at /: GET /x → 500: boom"));
    expect(await shareCommand.run(["person", "@bob"], {}, JSON_G)).toBe(1);
    expect(stderr).toContain("Cannot inspect hosted tree at /: GET /x → 500: boom");
  });
});

describe("handle responses and help", () => {
  it("preserves the service no-match answer and Space link for a handle", async () => {
    addPersonShareMock.mockResolvedValue(addResult({ status: "no_match", relationship: null }));
    expect(await shareCommand.run(["person", "@bob"], {}, TEXT_G)).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT,
      expect.objectContaining({ username: "bob", invite_if_no_match: false }));
    expect(stdout).toContain("No IdeaSpaces account has that address, so nothing was shared");
    expect(stdout).toContain(`https://example.test/repos/${ROOT}`);
  });

  it("leads its help examples with an @handle", () => {
    const firstPerson = shareCommand.examples?.find((line) => line.includes("share person"));
    expect(firstPerson).toContain("share person @someone");
    expect(shareCommand.examples?.join("\n")).not.toContain("existing account's email");
  });
});

describe("one set of grade words", () => {
  for (const [word, grade] of [["copy", "fork"], ["copying", "fork"], ["viewer", "explore"], ["editor", "collaborate"]] as const) {
    it(`takes ${word} as ${grade}, for a person and for a team`, async () => {
      expect(await shareCommand.run(["person", "@bob"], { grade: word }, JSON_G)).toBe(0);
      expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, expect.objectContaining({ grade }));
      listEligibleTeamAudiencesMock.mockResolvedValue([
        { audience: "org_members", hostname: "acme.com", org_node_id: "n_org", grantee: "g", label: "Acme", role: "MEMBER" },
      ]);
      expect(await shareCommand.run(["team", "acme.com"], { grade: word }, JSON_G)).toBe(0);
      expect(setTeamShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, "n_org", grade);
    });
  }

  it("names the three levels and the --json values in --help, and no earlier word", () => {
    expect(shareCommand.help).toContain("explore");
    expect(shareCommand.help).toContain("Copy (take your own copy to change, without its earlier versions)");
    expect(shareCommand.help).toContain("--json carries the service's values explore, fork and collaborate");
    expect(shareCommand.help).not.toMatch(/viewer|editor|copying/i);
  });
});

describe("what people actually type", () => {
  it("takes a grade in any case", async () => {
    expect(await shareCommand.run(["person", "@bob"], { grade: "Fork" }, JSON_G)).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(
      expect.anything(),
      ROOT,
      expect.objectContaining({ grade: "fork" }),
    );
  });

});

describe("people says what you may not do, before you find out by refusal", () => {
  it("surfaces a manage block, not only an add block", async () => {
    listPersonSharesMock.mockResolvedValue({
      target_node_id: ROOT,
      target_type: "repo",
      recipient_route: "r",
      actions: {
        can_manage_existing: false,
        can_add: false,
        add_blocked_reason: "not_owner",
        manage_blocked_reason: "not_owner",
      },
      relationships: [
        { user_id: 7, username: "bob", account_status: "active", access: "view", share_history: false },
      ],
      standings: [],
    });
    listPersonShareInvitesMock.mockResolvedValue({ invites: [] });

    expect(await shareCommand.run(["list"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain("You cannot add people here");
    // The one that was missing: without it, the first sign is a 403 from unshare.
    expect(stdout).toContain("You cannot change who has it");
  });
});

describe("the level words: Explore, Copy, Collaborate", () => {
  it("takes copy, sends the service's fork, and prints Copy; --json keeps fork", async () => {
    addPersonShareMock.mockResolvedValue(addResult({ grade: "fork" }));
    expect(await shareCommand.run(["person", "@bob"], { grade: "copy" }, TEXT_G)).toBe(0);
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, expect.objectContaining({ grade: "fork" }));
    expect(stdout).toContain("Shared with bob at Copy.");

    stdout = "";
    expect(await shareCommand.run(["person", "@bob"], { grade: "fork" }, JSON_G)).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ grade: "fork" });
  });

  it("shows no earlier word in its help, usage or a refusal, and still reads one", async () => {
    for (const shown of [shareCommand.usage, shareCommand.help ?? "", ...Object.values(shareCommand.subcommands ?? {}), ...(shareCommand.examples ?? [])]) {
      expect(shown).not.toMatch(/viewer|commenter|editor|allow copying/i);
    }
    expect(shareCommand.subcommands?.person).toContain("--grade explore|copy|collaborate");

    expect(await shareCommand.run(["person", "@bob"], { grade: "owner" }, TEXT_G)).toBe(1);
    expect(stderr).toContain("must be explore, copy or collaborate");
    expect(stderr).not.toMatch(/viewer|editor|copying/i);

    addPersonShareMock.mockResolvedValue(addResult({ grade: "collaborate" }));
    expect(await shareCommand.run(["person", "@bob"], { grade: "editor" }, TEXT_G)).toBe(0);
    expect(addPersonShareMock).toHaveBeenLastCalledWith(expect.anything(), ROOT, expect.objectContaining({ grade: "collaborate" }));
    expect(stdout).toContain("at Collaborate");
  });
});

describe("local email refusal", () => {
  it.each(["bob@example.com", "new@example.com", "Me@Example.COM", " bob@example.com ", "@bob@example.com"])("refuses %s before config, resolution or any request", async recipient => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No request allowed"));
    try {
      for (const mode of [TEXT_G, JSON_G]) {
        stdout = ""; stderr = "";
        expect(await shareCommand.run(["person", recipient], { grade: "copy" }, mode)).toBe(1);
        if (mode.json) expect(JSON.parse(stdout)).toEqual({ status: "refused", reason: "email_not_supported", sent: false, next: { command: "ideaspaces share person", recipient: "<@handle>" } });
        else expect(stdout.trim()).toBe("Sharing by email is unavailable; use their @handle instead.");
        expect(stdout + stderr).not.toContain(recipient);
      }
      expect(loadConfigMock).not.toHaveBeenCalled();
      expect(repoRootMock).not.toHaveBeenCalled();
      expect(resolveSpaceBindingMock).not.toHaveBeenCalled();
      expect(addPersonShareMock).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it.each(["copy", "fork"])("shows Copy for %s but preserves the service's grade", async grade => {
    addPersonShareMock.mockResolvedValue(addResult({ grade: "fork" }));
    expect(await shareCommand.run(["person", "@bob"], { grade }, TEXT_G)).toBe(0);
    expect(stdout).toContain("at Copy");
    expect(addPersonShareMock).toHaveBeenCalledWith(expect.anything(), ROOT, expect.objectContaining({ username: "bob", grade: "fork" }));
    stdout = "";
    expect(await shareCommand.run(["person", "@bob"], { grade }, JSON_G)).toBe(0);
    expect(JSON.parse(stdout).grade).toBe("fork");
  });
  it("teaches handles and Copy in help", () => {
    expect(shareCommand.subcommands!.person).toContain("<@handle>");
    expect(shareCommand.subcommands!.person).toContain("explore|copy|collaborate");
    expect(shareCommand.help).toContain("Copy (take your own copy to change, without its earlier versions)");
    expect(shareCommand.examples!.some(line => line.includes("share person") && line.includes("@example.com"))).toBe(false);
  });
});

describe("a share's result names what takes it back", () => {
  const REPO = `--repo https://example.test/repos/${ROOT}`;
  type Standing = { user_id: number; username: string; direct_capabilities: string[]; effective_capabilities: string[]; account_status: "active" };
  const standing = (user_id: number, username: string): Standing => ({ user_id, username, direct_capabilities: ["read"], effective_capabilities: ["read"], account_status: "active" });
  const run = async (command: string) => {
    stdout = "";
    const parsed = parseArgs(command.replace(/^ideaspaces share /, "share ").split(" "));
    expect(await shareCommand.run(parsed.args, parsed.flags, { ...JSON_G, ...parsed.global, json: true, quiet: true })).toBe(0);
    return JSON.parse(stdout);
  };

  it("names share remove for a new person share, and running it restores the list", async () => {
    let standings = [standing(1, "ann")];
    listPersonSharesMock.mockImplementation(async () => ({ standings, actions: {} }));
    addPersonShareMock.mockImplementation(async () => { standings = [...standings, standing(7, "bob")]; return addResult(); });
    removePersonShareMock.mockImplementation(async (_c, _t, id) => { standings = standings.filter((row) => row.user_id !== id); return { status: "removed" }; });
    const shared = await run("ideaspaces share person @bob");
    expect(shared.undo).toEqual([`ideaspaces share remove @bob ${REPO}`]);
    await run(shared.undo[0]);
    expect(standings).toEqual([standing(1, "ann")]);
  });

  it("says it in the words too, and names nothing when the call changed nothing", async () => {
    expect(await shareCommand.run(["person", "@bob"], {}, TEXT_G)).toBe(0);
    expect(stdout).toContain(`Undo: ideaspaces share remove @bob ${REPO}`);
    for (const status of ["already_direct", "already_pending", "self", "no_match", "recipient_unavailable"]) {
      addPersonShareMock.mockResolvedValue(addResult({ status }));
      expect((await run("ideaspaces share person @bob")).undo, status).toEqual([]);
    }
  });

  it("removes a team that had nothing, and sets back the grade one had", async () => {
    listEligibleTeamAudiencesMock.mockResolvedValue([{ audience: "org_members", hostname: "acme.com", org_node_id: "n_org", grantee: "g", label: "Acme", role: "OWNER" }]);
    expect((await run("ideaspaces share team acme.com")).undo).toEqual([`ideaspaces share remove team:acme.com ${REPO}`]);
    listTeamSharesMock.mockResolvedValue({ target_node_id: ROOT, relationships: [{ org_node_id: "n_org", hostname: "acme.com", registered: true, direct_capabilities: ["read", "space_copy"], grade: "fork" }] });
    expect((await run("ideaspaces share team acme.com --grade collaborate")).undo).toEqual([`ideaspaces share team acme.com --grade copy ${REPO}`]);
    setTeamShareMock.mockResolvedValue({ target_node_id: ROOT, org_node_id: "n_org", status: "already_shared" });
    expect((await run("ideaspaces share team acme.com --grade copy")).undo).toEqual([]);
    setTeamShareMock.mockResolvedValue({ target_node_id: ROOT, org_node_id: "n_org", status: "shared" });
    listTeamSharesMock.mockRejectedValue(new Error("offline"));
    const unread = await run("ideaspaces share team acme.com");
    expect(unread.undo).toBeNull();
    expect(unread.undo_note).toContain("couldn't be read");
  });
});

