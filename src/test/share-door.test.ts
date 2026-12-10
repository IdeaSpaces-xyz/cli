import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shareCommand } from "../commands/share.js";

const item = "n_0123456789ab";
const flags = { json: true, quiet: false, yes: false, help: false };
const undo = "The person can shut the door in the Share card.";
const keeps = "Shutting the door stops new knocks and takes back access from everyone let in through it. Shares given directly stay. It can't take back what was already seen or copied.";
const fetch = vi.fn();
const out = vi.spyOn(process.stdout, "write");
const err = vi.spyOn(process.stderr, "write");
beforeEach(() => {
  vi.stubEnv("IDEASPACES_AUTH", ""); vi.stubEnv("IS_API_KEY", "test-key"); vi.stubEnv("IS_API_URL", "https://example.test");
  vi.stubGlobal("fetch", fetch.mockReset()); out.mockClear().mockImplementation(() => true); err.mockClear().mockImplementation(() => true);
});
afterEach(() => {vi.unstubAllEnvs(); vi.unstubAllGlobals();});
it.each([true, false])("opens only by id and reports the visitor's real preview (%s)", async hasStory => {
  fetch.mockResolvedValueOnce(Response.json({ target_node_id: item, name: "Live name" }))
    .mockResolvedValueOnce(hasStory ? Response.json({target_id: item, title:"Live name", story_line:"One line"}) : new Response(null, {status:404}))
    .mockResolvedValueOnce(Response.json({ target_id: item, open: true }));
  expect(await shareCommand.run(["door", "open", item], {}, flags)).toBe(0);
  expect(fetch.mock.calls.map(([url, opts]) => [url, opts.method])).toEqual([
    [`https://example.test/api/v1/content/${item}/tree`, "GET"], [`https://example.test/api/v1/share-stories/${item}`, "GET"], [`https://example.test/api/v1/content-doors/${item}`, "PUT"],
  ]);
  expect(fetch.mock.calls[2][1].body).toBeUndefined();
  expect(JSON.parse(String(out.mock.calls[0][0]))).toMatchObject({ name: "Live name", item, door:"open", shows: hasStory ? "name_and_line" : "owner_default", undo, keeps });
});
it("reports a service refusal without claiming the door opened", async () => {
  fetch.mockResolvedValueOnce(Response.json({ target_node_id: item, name: "Live" })).mockResolvedValueOnce(new Response(null,{status:404})).mockResolvedValueOnce(Response.json({detail:"A Desktop session is required"},{status:403}));
  expect(await shareCommand.run(["door", "open", item], {}, flags)).toBe(1);
  expect(err.mock.calls.flat().join("")).toContain("A Desktop session is required"); expect(out).not.toHaveBeenCalled();
});
it("rejects shut, preview overrides and a missing host token before any request", async () => {
  expect(await shareCommand.run(["door", "shut", item], {}, flags)).toBe(1);
  expect(await shareCommand.run(["door", "open", item], { name:"override" }, flags)).toBe(1);
  vi.stubEnv("IDEASPACES_AUTH", "host");
  expect(await shareCommand.run(["door", "open", item], {}, flags)).toBe(1); expect(fetch).not.toHaveBeenCalled();
});
