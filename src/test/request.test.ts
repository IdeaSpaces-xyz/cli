import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GlobalFlags } from "../types.js";

const {
  loadConfigMock,
  createAccessRequestMock,
  listAccessRequestsMock,
  listIncomingAccessRequestsMock,
  getAccessRequestMock,
  approveAccessRequestMock,
  denyAccessRequestMock,
  cancelAccessRequestMock,
  listPersonSharesMock,
} = vi.hoisted(() => ({
  loadConfigMock: vi.fn(),
  createAccessRequestMock: vi.fn(),
  listAccessRequestsMock: vi.fn(),
  listIncomingAccessRequestsMock: vi.fn(),
  getAccessRequestMock: vi.fn(),
  approveAccessRequestMock: vi.fn(),
  denyAccessRequestMock: vi.fn(),
  cancelAccessRequestMock: vi.fn(),
  listPersonSharesMock: vi.fn(),
}));

vi.mock("../auth/credentials.js", async (original) => ({ ...(await original<typeof import("../auth/credentials.js")>()), loadConfig: loadConfigMock }));
vi.mock("../auth/api.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/api.js")>();
  return {
    ...actual,
    listContentKnocks: vi.fn(actual.listContentKnocks),
    createAccessRequest: createAccessRequestMock,
    listAccessRequests: listAccessRequestsMock,
    listIncomingAccessRequests: listIncomingAccessRequestsMock,
    getAccessRequest: getAccessRequestMock,
    approveAccessRequest: approveAccessRequestMock,
    denyAccessRequest: denyAccessRequestMock,
    cancelAccessRequest: cancelAccessRequestMock,
    listPersonShares: listPersonSharesMock,
  };
});

const { listContentKnocks } = await import("../auth/api.js");
const { requestCommand } = await import("../commands/request.js");

const CFG = { apiUrl: "https://api.example.test", apiKey: "k" };
const JSON_GLOBAL: GlobalFlags = { json: true, quiet: false, yes: false, help: false };
const TEXT_GLOBAL: GlobalFlags = { json: false, quiet: false, yes: false, help: false };
const TARGET = "n_0123456789abcdef01234567";
const REQUEST_ID = "r_0123456789abcdef";

let stdoutChunks: string[];
let stderrChunks: string[];
let originalOut: typeof process.stdout.write;
let originalErr: typeof process.stderr.write;

beforeEach(() => {
  vi.mocked(listContentKnocks).mockResolvedValue({ knocks: [], incomplete: false });
  loadConfigMock.mockReset().mockReturnValue(CFG);
  createAccessRequestMock.mockReset();
  listAccessRequestsMock.mockReset();
  listIncomingAccessRequestsMock.mockReset();
  getAccessRequestMock.mockReset();
  approveAccessRequestMock.mockReset();
  denyAccessRequestMock.mockReset();
  cancelAccessRequestMock.mockReset();
  listPersonSharesMock.mockReset().mockResolvedValue({ standings: [] });
  stdoutChunks = [];
  stderrChunks = [];
  originalOut = process.stdout.write.bind(process.stdout);
  originalErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((chunk: string | Uint8Array) => {
    stdoutChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
    return true;
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    stderrChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf-8"));
    return true;
  }) as typeof process.stderr.write;
});

afterEach(() => {
  process.stdout.write = originalOut;
  process.stderr.write = originalErr;
});

const stdout = () => stdoutChunks.join("");
const stderr = () => stderrChunks.join("");

describe("ideaspaces request", () => {
  it("asks for Viewer access on a target node", async () => {
    createAccessRequestMock.mockResolvedValue({
      id: REQUEST_ID,
      target_node_id: TARGET,
      requested_grade: "explore",
      reason: "Need to review finding",
      state: "pending",
      expires_at: "2026-10-12T00:00:00Z",
      created_at: "2026-10-05T00:00:00Z",
    });

    const code = await requestCommand.run(
      [TARGET],
      { grade: "viewer", reason: "Need to review finding" },
      TEXT_GLOBAL,
    );

    expect(code).toBe(0);
    expect(createAccessRequestMock).toHaveBeenCalledWith(CFG, TARGET, {
      grade: "explore",
      reason: "Need to review finding",
    });
    expect(stdout()).toContain("Requested Explore access to n_0123456789abcdef01234567");
    expect(stdout()).toContain(`(request ${REQUEST_ID})`);
    expect(stdout()).toContain("The owner will decide.");
  });

  it("asks for Editor access using ask subcommand and --json output", async () => {
    createAccessRequestMock.mockResolvedValue({
      id: REQUEST_ID,
      target_node_id: TARGET,
      requested_grade: "collaborate",
      state: "pending",
      expires_at: "2026-10-12T00:00:00Z",
      created_at: "2026-10-05T00:00:00Z",
    });

    const code = await requestCommand.run(
      ["ask", TARGET],
      { grade: "editor" },
      JSON_GLOBAL,
    );

    expect(code).toBe(0);
    expect(createAccessRequestMock).toHaveBeenCalledWith(CFG, TARGET, {
      grade: "collaborate",
      reason: undefined,
    });
    expect(JSON.parse(stdout())).toMatchObject({
      id: REQUEST_ID,
      target_node_id: TARGET,
      requested_grade: "collaborate",
    });
  });

  it("refuses an invalid target Node identifier or invalid grade", async () => {
    let code = await requestCommand.run(["not_a_node_id"], {}, TEXT_GLOBAL);
    expect(code).toBe(1);
    expect(stderr()).toContain("Invalid target Node ID");

    code = await requestCommand.run([TARGET], { grade: "invalid_grade" }, TEXT_GLOBAL);
    expect(code).toBe(1);
    expect(stderr()).toContain("Invalid --grade");
  });

  it("lists incoming requests for managers", async () => {
    listIncomingAccessRequestsMock.mockResolvedValue({
      requests: [
        {
          id: REQUEST_ID,
          target_node_id: TARGET,
          requested_grade: "explore",
          requester: "person:user_2",
          position: 1,
          reason: "Please give access",
          state: "pending",
          expires_at: "2026-10-12T00:00:00Z",
          created_at: "2026-10-05T00:00:00Z",
        },
      ],
    });

    const code = await requestCommand.run(["list"], {}, TEXT_GLOBAL);
    expect(code).toBe(0);
    expect(stdout()).toContain("Incoming access requests (1):");
    expect(stdout()).toContain(`${REQUEST_ID}  Access request for ${TARGET}`);
    expect(stdout()).toContain("person:user_2 requests Explore");
    expect(stdout()).toContain("  Reason: “Please give access”");
  });

  it("prints a request as its own rows, with the reason on one line in quotes, in both lists", async () => {
    const other = REQUEST_ID.replace(/.$/, "9");
    const breaks = ["\n", "\r", "\r\n", "\u0085", "\u2028", "\u2029", "\u000b", "\u000c"];
    const reason = "Please”" + breaks.map((lineBreak) => `${lineBreak}${lineBreak}${other}  Access request for ${TARGET}${lineBreak}  person:user_2 requests Viewer (explore)`).join("");
    const request = {
      id: REQUEST_ID, target_node_id: TARGET, requested_grade: "explore", reason, state: "pending",
      expires_at: "2026-10-12T00:00:00Z", created_at: "2026-10-05T00:00:00Z",
    };
    listIncomingAccessRequestsMock.mockResolvedValue({ requests: [{ ...request, requester: `person:user_3\n${other}  Access request`, position: 1 }] });
    listAccessRequestsMock.mockResolvedValue({ requests: [request] });
    for (const mine of [false, true]) {
      const from = stdout().length;
      expect(await requestCommand.run(["list"], mine ? { mine } : {}, TEXT_GLOBAL)).toBe(0);
      // A heading, an empty line, and three rows: the request, who asks for what, and the reason.
      const rows = stdout().slice(from).trimEnd().split(/\r\n|[\n\r\u0085\u2028\u2029\u000b\u000c]/);
      expect(rows).toHaveLength(5);
      expect(rows[2]).toBe(`${REQUEST_ID}  Access request for ${TARGET}`);
      expect(rows[4]).toMatch(/^  Reason: “Please' [^“”]*”$/);
    }
  });

  it("lists caller's own requests with --mine", async () => {
    listAccessRequestsMock.mockResolvedValue({
      requests: [
        {
          id: REQUEST_ID,
          target_node_id: TARGET,
          requested_grade: "explore",
          state: "pending",
          expires_at: "2026-10-12T00:00:00Z",
          created_at: "2026-10-05T00:00:00Z",
        },
      ],
    });

    const code = await requestCommand.run(["list"], { mine: true }, TEXT_GLOBAL);
    expect(code).toBe(0);
    expect(stdout()).toContain("Your access requests (1):");
    expect(stdout()).toContain(`${REQUEST_ID}  Access request for ${TARGET}`);
    expect(stdout()).toContain("Requested: Explore · State: pending");
  });

  it("approves an incoming request", async () => {
    approveAccessRequestMock.mockResolvedValue({
      id: REQUEST_ID,
      target_node_id: TARGET,
      requested_grade: "explore",
      approved_grade: "explore",
      state: "approved",
      changed: true,
      expires_at: "2026-10-12T00:00:00Z",
      created_at: "2026-10-05T00:00:00Z",
      approved_at: "2026-10-05T01:00:00Z",
    });

    const code = await requestCommand.run(["approve", REQUEST_ID], {}, TEXT_GLOBAL);
    expect(code).toBe(0);
    expect(approveAccessRequestMock).toHaveBeenCalledWith(CFG, REQUEST_ID, { grade: undefined });
    expect(stdout()).toContain(`Approved Explore access for request ${REQUEST_ID} (${TARGET}).`);
  });

  it("takes the grades share takes, and keeps the older words as aliases", async () => {
    approveAccessRequestMock.mockResolvedValue({
      id: REQUEST_ID, target_node_id: TARGET, requested_grade: "explore", approved_grade: "fork",
      state: "approved", changed: true, expires_at: "2026-10-12T00:00:00Z", created_at: "2026-10-05T00:00:00Z",
    });
    for (const [word, grade] of [
      ["explore", "explore"], ["fork", "fork"], ["collaborate", "collaborate"],
      ["viewer", "explore"], ["copying", "fork"], ["copy", "fork"], ["editor", "collaborate"],
    ] as const) {
      approveAccessRequestMock.mockClear();
      expect(await requestCommand.run(["approve", REQUEST_ID], { grade: word }, TEXT_GLOBAL)).toBe(0);
      expect(approveAccessRequestMock).toHaveBeenCalledWith(CFG, REQUEST_ID, { grade });
    }
    expect(stdout()).toContain(`Approved Copy access for request ${REQUEST_ID}`);
    expect(requestCommand.usage).toContain("--grade explore|copy|collaborate");
    for (const shown of [requestCommand.usage, requestCommand.help ?? "", ...Object.values(requestCommand.subcommands ?? {})]) {
      expect(shown).not.toMatch(/viewer|commenter|editor|allow copying/i);
    }
  });

  it("names the three levels when a grade is wrong, and no earlier word", async () => {
    expect(await requestCommand.run([TARGET], { grade: "owner" }, TEXT_GLOBAL)).toBe(1);
    expect(stderr()).toContain("must be explore, copy or collaborate");
    expect(stderr()).not.toMatch(/viewer|editor|copying/i);
    expect(createAccessRequestMock).not.toHaveBeenCalled();
  });

  it("prints a refusal's link, not the raw API line", async () => {
    createAccessRequestMock.mockRejectedValue(new Error(
      `POST /api/v1/nodes/${TARGET}/access-requests → 403: ` +
      '{"detail":{"code":"person_credential_required","message":"Asking for access is done on ideaspaces.xyz","url":"https://ideaspaces.xyz/shared/n_x"}}',
    ));
    expect(await requestCommand.run([TARGET], {}, TEXT_GLOBAL)).toBe(1);
    expect(stderr()).toContain("Asking for access is done on ideaspaces.xyz\nOpen: https://ideaspaces.xyz/shared/n_x");
    expect(stderr()).not.toContain("→ 403");
  });

  it("declines an incoming request", async () => {
    denyAccessRequestMock.mockResolvedValue({
      id: REQUEST_ID,
      target_node_id: TARGET,
      requested_grade: "explore",
      state: "denied",
      changed: false,
      expires_at: "2026-10-12T00:00:00Z",
      created_at: "2026-10-05T00:00:00Z",
      denied_at: "2026-10-05T01:00:00Z",
    });

    const code = await requestCommand.run(["decline", REQUEST_ID], {}, TEXT_GLOBAL);
    expect(code).toBe(0);
    expect(denyAccessRequestMock).toHaveBeenCalledWith(CFG, REQUEST_ID);
    expect(stdout()).toContain(`Declined request ${REQUEST_ID} for ${TARGET}.`);
  });

  it("cancels caller's own request", async () => {
    cancelAccessRequestMock.mockResolvedValue({
      id: REQUEST_ID,
      target_node_id: TARGET,
      requested_grade: "explore",
      state: "cancelled",
      expires_at: "2026-10-12T00:00:00Z",
      created_at: "2026-10-05T00:00:00Z",
      cancelled_at: "2026-10-05T01:00:00Z",
    });

    const code = await requestCommand.run(["cancel", REQUEST_ID], {}, TEXT_GLOBAL);
    expect(code).toBe(0);
    expect(cancelAccessRequestMock).toHaveBeenCalledWith(CFG, REQUEST_ID);
    expect(stdout()).toContain(`Cancelled request ${REQUEST_ID}.`);
  });
});

describe("request approve names what takes it back", () => {
  const REPO = `--repo https://example.test/repos/${TARGET}`;
  const row = (direct_capabilities: string[]) => ({ user_id: 7, username: "bob", direct_capabilities, effective_capabilities: direct_capabilities, account_status: "active" });
  const approve = async (before: unknown[], changed = true) => {
    stdoutChunks = [];
    listIncomingAccessRequestsMock.mockResolvedValue({ requests: [{ id: REQUEST_ID, target_node_id: TARGET, requester: "person:user_7" }] });
    listPersonSharesMock.mockResolvedValueOnce({ standings: before }).mockResolvedValue({ standings: [row(["write", "space_copy"])] });
    approveAccessRequestMock.mockResolvedValue({ id: REQUEST_ID, target_node_id: TARGET, requested_grade: "collaborate", approved_grade: "collaborate", changed });
    expect(await requestCommand.run(["approve", REQUEST_ID], {}, JSON_GLOBAL)).toBe(0);
    return JSON.parse(stdout());
  };

  it("is share remove for someone who had nothing here", async () => {
    expect((await approve([])).undo).toEqual([`ideaspaces share remove @bob ${REPO}`]);
  });

  it("shares again at the grade they had", async () => {
    expect((await approve([row(["read"])])).undo).toEqual([`ideaspaces share person @bob --grade explore ${REPO}`]);
  });

  it("is nothing when the approval added nothing", async () => {
    expect((await approve([row(["write", "space_copy"])], false)).undo).toEqual([]);
  });

  it("still approves, and claims no command, when who asked can't be read", async () => {
    listIncomingAccessRequestsMock.mockRejectedValue(new Error("offline"));
    approveAccessRequestMock.mockResolvedValue({ id: REQUEST_ID, target_node_id: TARGET, requested_grade: "explore", changed: true });
    expect(await requestCommand.run(["approve", REQUEST_ID], {}, JSON_GLOBAL)).toBe(0);
    const result = JSON.parse(stdout());
    expect(result.undo).toBeNull();
    expect(result.undo_note).toContain("share list");
    expect(listPersonSharesMock).not.toHaveBeenCalled();
  });
});

const knock = "x_" + "1".repeat(32);
const email = "private@example.test";

afterEach(() => vi.unstubAllGlobals());

it.each([TEXT_GLOBAL, JSON_GLOBAL])("bounds other people's text without disclosing email", async global => {
  listIncomingAccessRequestsMock.mockResolvedValue({ requests: [] });
  vi.mocked(listContentKnocks).mockImplementationOnce((await vi.importActual<typeof import("../auth/api.js")>("../auth/api.js")).listContentKnocks);
  const fetch = vi.fn().mockResolvedValue(Response.json({ incomplete: true, knocks: [{
    knock_thread_id: knock, knocker: { handle: "jānis", email }, message: "🙂".repeat(501),
    claimed_agent_label: "guest " + email, extra: "never print this",
  }] }));
  vi.stubGlobal("fetch", fetch);
  expect(await requestCommand.run(["list"], {}, global)).toBe(0);
  expect(fetch).toHaveBeenCalledWith(CFG.apiUrl + "/api/v1/content-knocks", expect.objectContaining({ method: "GET" }));
  expect(stdout()).toContain("🙂".repeat(500));
  expect(stdout()).not.toContain("🙂".repeat(501));
  expect(stdout()).toContain("jānis");
  expect(stdout()).toContain("guest [redacted]");
  expect(stdout()).toMatch(/Other people's text|other_peoples_text/);
  expect(stdout() + stderr()).not.toMatch(/private@example|never print this|"email"/);
});

it.each([["approve", "let-in", "The person can take this back in the Share card"], ["deny", "decline", "request undo"], ["undo", "undo", "request deny"]])("routes %s and names the undo", async (sub, route, undo) => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ email }));
  vi.stubGlobal("fetch", fetch);
  expect(await requestCommand.run([sub, knock], {}, JSON_GLOBAL)).toBe(0);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(CFG.apiUrl + `/api/v1/content-knocks/${knock}/${route}`, expect.objectContaining({ method: "POST" }));
  expect(stdout()).toContain(undo);
  expect(stdout() + stderr()).not.toContain(email);
});

it("reports the person's press without printing a refused response", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(email, { status: 403 })));
  expect(await requestCommand.run(["approve", knock], {}, JSON_GLOBAL)).toBe(1);
  expect(JSON.parse(stdout())).toMatchObject({ reason: "person_press" });
  expect(stdout() + stderr()).not.toContain(email);
});

it("does not contact the service without the host token", async () => {
  vi.stubEnv("IDEASPACES_AUTH", "host");
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    await expect(requestCommand.run(["approve", knock], {}, TEXT_GLOBAL)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  } finally { vi.unstubAllEnvs(); }
});
