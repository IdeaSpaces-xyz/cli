import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GlobalFlags } from "../types.js";

const {
  loadConfigMock,
  fetchAuthMeMock,
  cloneRepoMock,
  saveSpaceMock,
  registerHelperMock,
  inspectRootIdentityMock,
} = vi.hoisted(() => ({
  loadConfigMock: vi.fn(),
  fetchAuthMeMock: vi.fn(),
  cloneRepoMock: vi.fn(),
  saveSpaceMock: vi.fn(),
  registerHelperMock: vi.fn(),
  inspectRootIdentityMock: vi.fn(),
}));

vi.mock("../auth/credentials.js", () => ({ loadConfig: loadConfigMock }));
vi.mock("../auth/api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/api.js")>();
  return { ...actual, fetchAuthMe: fetchAuthMeMock };
});
vi.mock("../git.js", () => ({ cloneRepo: cloneRepoMock }));
vi.mock("../auth/spaces.js", () => ({ saveSpace: saveSpaceMock }));
vi.mock("../root-identity.js", () => ({ inspectLocalRootIdentity: inspectRootIdentityMock }));
// Stub the credential-helper self-heal so the test doesn't run real
// `git config --global` against the developer's ~/.gitconfig.
vi.mock("../auth/git-credential-helper.js", () => ({ registerGitCredentialHelper: registerHelperMock }));

const { cloneCommand } = await import("../commands/clone.js");

const JSON_GLOBAL: GlobalFlags = { json: true, quiet: false, yes: false, help: false };

let stdoutChunks: string[];
let stderrChunks: string[];
let originalOut: typeof process.stdout.write;
let originalErr: typeof process.stderr.write;

beforeEach(() => {
  loadConfigMock.mockReset();
  fetchAuthMeMock.mockReset();
  cloneRepoMock.mockReset();
  saveSpaceMock.mockReset();
  registerHelperMock.mockReset();
  inspectRootIdentityMock.mockReset();
  inspectRootIdentityMock.mockReturnValue({
    state: "absent",
    root_node_id: null,
    declaration: { head: null, index: null, worktree: null, dirty: false },
  });
  stdoutChunks = [];
  stderrChunks = [];
  originalOut = process.stdout.write.bind(process.stdout);
  originalErr = process.stderr.write.bind(process.stderr);
  (process.stdout.write as unknown as (s: string) => boolean) = (chunk: string | Uint8Array) => {
    stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
    return true;
  };
  (process.stderr.write as unknown as (s: string) => boolean) = (chunk: string | Uint8Array) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
    return true;
  };
});

afterEach(() => {
  (process.stdout.write as unknown as typeof originalOut) = originalOut;
  (process.stderr.write as unknown as typeof originalErr) = originalErr;
});

const stdout = () => stdoutChunks.join("");
const stderr = () => stderrChunks.join("");

describe("clone", () => {
  it("clones a legacy Space URL through the root-addressed Git endpoint", async () => {
    const rootNodeId = "n_0123456789abcdef01234567";
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    inspectRootIdentityMock.mockReturnValue({
      state: "aligned",
      root_node_id: rootNodeId,
      declaration: { head: rootNodeId, index: rootNodeId, worktree: rootNodeId, dirty: false },
    });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      name: "Alice",
      repos: [
        {
          repo_id: "r1",
          root_node_id: rootNodeId,
          slug: "notes",
          hostname: null,
          receipt_classes: ["person_owner"],
          actions: ["open", "copy", "clone", "collaborate"],
          route_status: "resolved",
          route_namespace: "alice",
          route_slug: "notes",
          canonical_path: `/repos/${rootNodeId}`,
        },
      ],
    });

    const code = await cloneCommand.run(
      [`https://example.test/spaces/${rootNodeId}`, "./local-notes"],
      {},
      JSON_GLOBAL,
    );

    expect(code).toBe(0);
    expect(cloneRepoMock).toHaveBeenCalledWith(
      `https://git.example.test/repos/${rootNodeId}.git`,
      expect.stringContaining("local-notes"),
    );
    expect(saveSpaceMock).toHaveBeenCalledWith(expect.stringContaining("local-notes"), {
      repo_id: "r1",
      root_node_id: rootNodeId,
      slug: "notes",
      namespace: "alice",
      route_status: "resolved",
      route_namespace: "alice",
      route_slug: "notes",
      canonical_path: `/repos/${rootNodeId}`,
      bound_by: "clone",
    });
    expect(JSON.parse(stdout())).toMatchObject({
      root_node_id: rootNodeId,
      repo_url: `https://example.test/repos/${rootNodeId}`,
      space_url: `https://example.test/repos/${rootNodeId}`,
      remote_url: `https://git.example.test/repos/${rootNodeId}.git`,
    });
  });

  it("clones an exact repo URL that is absent from the account catalog", async () => {
    const rootNodeId = "n_0123456789abcdef01234567";
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({ username: "bob", name: "Bob", repos: [] });
    inspectRootIdentityMock.mockReturnValue({
      state: "aligned",
      root_node_id: rootNodeId,
      declaration: { head: rootNodeId, index: rootNodeId, worktree: rootNodeId, dirty: false },
    });

    const code = await cloneCommand.run(
      [`https://example.test/repos/${rootNodeId}`],
      {},
      JSON_GLOBAL,
    );

    expect(code).toBe(0);
    expect(cloneRepoMock).toHaveBeenCalledWith(
      `https://git.example.test/repos/${rootNodeId}.git`,
      expect.stringContaining(rootNodeId),
    );
    expect(saveSpaceMock).not.toHaveBeenCalled();
    expect(JSON.parse(stdout())).toMatchObject({
      repo_id: null,
      root_node_id: rootNodeId,
      slug: null,
      namespace: null,
      repo_url: `https://example.test/repos/${rootNodeId}`,
      space_url: `https://example.test/repos/${rootNodeId}`,
      remote_url: `https://git.example.test/repos/${rootNodeId}.git`,
    });
  });

  it("lets Git authority refuse an exact repo URL without fetch access", async () => {
    const rootNodeId = "n_0123456789abcdef01234567";
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      repos: [
        {
          repo_id: "r1",
          root_node_id: rootNodeId,
          name: "Shared thoughts",
          receipt_classes: ["direct_person"],
          actions: ["copy"],
          route_status: "resolved",
          route_namespace: "alice",
          route_slug: "thoughts",
        },
      ],
    });
    cloneRepoMock.mockImplementation(() => {
      throw new Error("remote: Repository not found");
    });

    const code = await cloneCommand.run(
      [`https://example.test/repos/${rootNodeId}`],
      {},
      JSON_GLOBAL,
    );

    expect(code).toBe(1);
    expect(stderr()).toContain("Repository not found");
    expect(cloneRepoMock).toHaveBeenCalledWith(
      `https://git.example.test/repos/${rootNodeId}.git`,
      expect.anything(),
    );
    expect(saveSpaceMock).not.toHaveBeenCalled();
  });

  it("rejects arbitrary URLs instead of handing them to Git", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({ username: "alice", repos: [] });

    const code = await cloneCommand.run(
      ["https://evil.test/spaces/n_0123456789abcdef01234567"],
      {},
      JSON_GLOBAL,
    );

    expect(code).toBe(1);
    expect(stderr()).toContain("configured host");
    expect(cloneRepoMock).not.toHaveBeenCalled();
  });

  it("resolves a space by slug, clones, and binds the folder", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      repos: [{ repo_id: "r1", slug: "notes", hostname: null, receipt_classes: ["person_owner"], actions: ["open", "copy", "clone", "collaborate"] }],
    });

    const code = await cloneCommand.run(["notes"], {}, JSON_GLOBAL);

    expect(code).toBe(0);
    // The credential helper is (re-)registered before the network clone.
    expect(registerHelperMock).toHaveBeenCalled();
    expect(cloneRepoMock).toHaveBeenCalledWith(
      expect.stringContaining("/alice/notes.git"),
      expect.stringContaining("notes"),
    );
    expect(saveSpaceMock).toHaveBeenCalledWith(expect.stringContaining("notes"), {
      repo_id: "r1",
      slug: "notes",
      namespace: "alice",
      bound_by: "clone",
    });
    expect(JSON.parse(stdout())).toMatchObject({ repo_id: "r1", slug: "notes", namespace: "alice" });
  });

  it("resolves an org space namespace from its hostname", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      repos: [{ repo_id: "r2", slug: "team", hostname: "acme.com", receipt_classes: ["organization_members"], actions: ["open", "clone", "collaborate"] }],
    });

    const code = await cloneCommand.run(["team"], {}, JSON_GLOBAL);

    expect(code).toBe(0);
    expect(cloneRepoMock).toHaveBeenCalledWith(
      expect.stringContaining("/acme.com/team.git"),
      expect.anything(),
    );
  });

  it("resolves a space by namespace/slug", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      repos: [{ repo_id: "r1", slug: "notes", hostname: null, receipt_classes: ["person_owner"], actions: ["open", "copy", "clone", "collaborate"] }],
    });

    const code = await cloneCommand.run(["alice/notes"], {}, JSON_GLOBAL);

    expect(code).toBe(0);
    expect(cloneRepoMock).toHaveBeenCalledWith(
      expect.stringContaining("/alice/notes.git"),
      expect.anything(),
    );
  });

  it("refuses an ambiguous target", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      repos: [
        { repo_id: "r1", slug: "notes", hostname: null, receipt_classes: ["person_owner"], actions: ["open", "copy", "clone", "collaborate"] },
        { repo_id: "r2", slug: "notes", hostname: "acme.com", receipt_classes: ["organization_members"], actions: ["open", "clone", "collaborate"] },
      ],
    });

    const code = await cloneCommand.run(["notes"], {}, JSON_GLOBAL);

    expect(code).toBe(1);
    expect(stderr()).toContain("more than one repo");
    expect(cloneRepoMock).not.toHaveBeenCalled();
  });

  it("propagates a clone failure and does not bind", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({
      username: "alice",
      repos: [{ repo_id: "r1", slug: "notes", hostname: null, receipt_classes: ["person_owner"], actions: ["open", "copy", "clone", "collaborate"] }],
    });
    cloneRepoMock.mockImplementation(() => {
      throw new Error("destination path 'notes' already exists");
    });

    const code = await cloneCommand.run(["notes"], {}, JSON_GLOBAL);

    expect(code).toBe(1);
    expect(stderr()).toContain("already exists");
    expect(saveSpaceMock).not.toHaveBeenCalled();
  });

  it("errors and does not clone when not logged in", async () => {
    loadConfigMock.mockReturnValue(null);

    const code = await cloneCommand.run(["notes"], {}, JSON_GLOBAL);

    expect(code).toBe(1);
    expect(stderr()).toContain("Not logged in");
    expect(cloneRepoMock).not.toHaveBeenCalled();
  });

  it("errors when no space matches", async () => {
    loadConfigMock.mockReturnValue({ apiUrl: "https://api.example.test", apiKey: "k" });
    fetchAuthMeMock.mockResolvedValue({ username: "alice", repos: [] });

    const code = await cloneCommand.run(["nope"], {}, JSON_GLOBAL);

    expect(code).toBe(1);
    expect(stderr()).toContain("No repo matches");
  });

  it("requires a target argument", async () => {
    const code = await cloneCommand.run([], {}, JSON_GLOBAL);

    expect(code).toBe(1);
    expect(stderr()).toContain("Usage");
  });
});
