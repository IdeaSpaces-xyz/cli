import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readGetDeclaration } from "@ideaspaces/protocol/connector";
import { verifyBundle } from "../connector/sigstore.js";
import { NPM_TRUST } from "../connector/npm-trust.js";
import {
  CAPS, fetcher, lockfileAddress, matchesPolicy, npmTree, pickVersion, plan, provenanceFromAttestations, registrySigned, untar, workspaceLock,
  type GetDeclaration, type Plan,
} from "../connector/get-npm.js";
import { installTool, installedTool, verifyInstalled, type ToolParts } from "../connector/tools.js";

/* `connector.get` with `mode: npm`, its parts, offline. The fixtures are npm's own published attestations and
 * registry signatures, saved 2026-12-22 (nanoid's 2026-12-24). */
const here = dirname(fileURLToPath(import.meta.url));
const fx = (f: string) => JSON.parse(readFileSync(join(here, "fixtures", "connector-npm", f), "utf8"));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const slsa = (f: string) => fx(f).attestations.find((a: any) => a.predicateType === "https://slsa.dev/provenance/v1").bundle;

describe("Sigstore", () => {
  it("wrangler 4.176.2's provenance verifies, and names Cloudflare's workflow", () => {
    const r = verifyBundle(slsa("wrangler-4.176.2.attestations.json"), NPM_TRUST.sigstore_trusted_root);
    expect(r.ok, r.ok ? "" : r.why).toBe(true);
    if (!r.ok) return;
    expect(r.san).toBe("URI:https://github.com/cloudflare/workers-sdk/.github/workflows/changesets.yml@refs/heads/main");
    expect(r.statement.predicate.buildDefinition.internalParameters.github.repository_id).toBe("426659329");
  });
  it("an older bundle (v0.2, a Rekor intoto entry) verifies too", () => {
    expect(verifyBundle(slsa("speed-highlight-core-1.2.7.attestations.json"), NPM_TRUST.sigstore_trusted_root).ok).toBe(true);
  });
  it("a changed payload, a broken proof, another root or garbage fail, and never throw", () => {
    const b = slsa("wrangler-4.176.2.attestations.json");
    const p = structuredClone(b);
    p.dsseEnvelope.payload = Buffer.from(Buffer.from(p.dsseEnvelope.payload, "base64").toString().replace("workers-sdk", "workers-sdx")).toString("base64");
    expect(verifyBundle(p, NPM_TRUST.sigstore_trusted_root)).toMatchObject({ ok: false, why: expect.stringMatching(/DSSE signature/) });
    const q = structuredClone(b);
    q.verificationMaterial.tlogEntries[0].inclusionProof.hashes[0] = Buffer.alloc(32).toString("base64");
    expect(verifyBundle(q, NPM_TRUST.sigstore_trusted_root)).toMatchObject({ ok: false, why: expect.stringMatching(/inclusion proof/) });
    const root = structuredClone(NPM_TRUST.sigstore_trusted_root);
    root.certificateAuthorities = root.certificateAuthorities.slice(0, 1);
    expect(verifyBundle(b, root)).toMatchObject({ ok: false, why: expect.stringMatching(/doesn't chain/) });
    expect(verifyBundle({ verificationMaterial: { certificate: { rawBytes: "bm90IGEgY2VydA==" } } }, NPM_TRUST.sigstore_trusted_root).ok).toBe(false);
  });
});

describe("the publisher policy, the registry's signature and the version", () => {
  const policy = { repository: "https://github.com/cloudflare/workers-sdk", owner_id: "314135", repository_id: "426659329", workflow: ".github/workflows/changesets.yml", ref: "refs/heads/main" };
  const good = { verified: true, repository: policy.repository, workflow: policy.workflow, ref: policy.ref, owner_id: "314135", repository_id: "426659329", hosted: true, san: `URI:${policy.repository}/${policy.workflow}@${policy.ref}` };
  it("refuses another repository, another workflow, a self-hosted runner, or none", () => {
    expect(matchesPolicy(good, policy, "4.176.2")).toBeNull();
    expect(matchesPolicy({ ...good, repository_id: "1" }, policy, "4.176.2")).toMatch(/another repository/);
    expect(matchesPolicy({ ...good, workflow: ".github/workflows/x.yml" }, policy, "4.176.2")).toMatch(/another workflow/);
    expect(matchesPolicy({ ...good, hosted: false }, policy, "4.176.2")).toMatch(/GitHub-hosted/);
    expect(matchesPolicy(null, policy, "4.176.2")).toMatch(/no verified provenance/);
  });
  it("takes any release tag only when the connector declares it, for this version, and the certificate names that very tag", () => {
    const built = (ref: string) => ({ ...good, ref, san: `URI:${policy.repository}/${policy.workflow}@${ref}` });
    const any = { ...policy, ref: "refs/tags/v*" };
    expect(matchesPolicy(built("refs/tags/v4.176.2"), any, "4.176.2")).toBeNull();
    expect(matchesPolicy(built("refs/tags/v4.176.2"), policy, "4.176.2")).toMatch(/another workflow/);
    for (const ref of ["refs/tags/v4.176.1", "refs/tags/v14.176.2", "refs/tags/x4.176.2", "refs/heads/v4.176.2", "refs/heads/main"]) expect(matchesPolicy(built(ref), any, "4.176.2"), ref).toMatch(/another workflow/);
    expect(matchesPolicy({ ...built("refs/tags/v4.176.2"), san: built("refs/tags/v4.176.1").san }, any, "4.176.2")).toMatch(/certificate names another/);
    expect(matchesPolicy({ ...built("refs/tags/v4.176.2"), repository_id: "1" }, any, "4.176.2")).toMatch(/another repository/);
  });
  it("the registry's signature: the current key, a rotated key for older versions, and a changed integrity", () => {
    const w = fx("wrangler-4.176.2.dist.json"), ms = fx("ms-2.1.3.dist.json");
    const W = { name: "wrangler", version: "4.176.2" }, MS = { name: "ms", version: "2.1.3" };
    expect(registrySigned(w, W, w.published)).toBe(true);
    expect(registrySigned(ms, MS, ms.published)).toBe(true);
    expect(registrySigned(ms, MS, "2026-12-22T00:00:00Z")).toBe(false);
    expect(registrySigned({ ...w, dist: { ...w.dist, integrity: w.dist.integrity.replace(/.$/, "A") } }, W, w.published)).toBe(false);
    // A true signature, for another package or version than the one asked for.
    expect(registrySigned(ms, { name: "undici", version: "2.1.3" }, ms.published)).toBe(false);
    expect(registrySigned(ms, { name: "ms", version: "2.1.2" }, ms.published)).toBe(false);
  });
  it("who built it is the certificate's word, not the record's own", () => {
    const w = fx("wrangler-4.176.2.dist.json"), att = fx("wrangler-4.176.2.attestations.json");
    const bundle = verifyBundle(slsa("wrangler-4.176.2.attestations.json"), NPM_TRUST.sigstore_trusted_root);
    expect(bundle.ok && bundle.identity).toMatchObject({ issuer: "https://token.actions.githubusercontent.com", runner: "github-hosted", owner_id: "314135", repository_id: "426659329", repository: "https://github.com/cloudflare/workers-sdk", ref: "refs/heads/main", commit: expect.stringMatching(/^[0-9a-f]{40}$/) });
    const p = provenanceFromAttestations(att, w, NPM_TRUST)!;
    expect(p).toMatchObject({ verified: true, owner_id: "314135", repository_id: "426659329", hosted: true });
    expect(matchesPolicy({ ...p, owner_id: undefined }, policy, "4.176.2")).toMatch(/another repository/);
    const old = slsa("speed-highlight-core-1.2.7.attestations.json");
    const older = verifyBundle(old, NPM_TRUST.sigstore_trusted_root);
    expect(older.ok && older.identity.runner).toBe("github-hosted");
  });
  it("latest after the cooldown; otherwise the highest older stable one, held back; no downgrade; no prerelease", () => {
    const now = Date.parse("2026-12-22T12:00:00Z");
    const doc = { "dist-tags": { latest: "4.176.2" }, time: { "4.175.0": "2026-12-10T00:00:00Z", "4.176.0": "2026-12-17T21:07:35Z", "4.176.1-beta.0": "2026-12-18T00:00:00Z", "4.176.2": "2026-12-21T18:21:26Z" }, versions: { "4.175.0": {}, "4.176.0": {}, "4.176.1-beta.0": {}, "4.176.2": {} } };
    expect(pickVersion(doc, { cooldownDays: 3, now })).toMatchObject({ version: "4.176.0", held_back: true });
    expect(pickVersion(doc, { cooldownDays: 3, now: now + 3 * 864e5 }).version).toBe("4.176.2");
    expect(pickVersion(doc, { cooldownDays: 3, now, installed: "4.176.0" }).version).toBe("4.176.0");
    expect(pickVersion({ ...doc, versions: { ...doc.versions, "4.176.0": { deprecated: "x" } } }, { cooldownDays: 3, now }).version).toBe("4.175.0");
    expect(pickVersion(doc, { cooldownDays: 3, now, wanted: "4.176.1-beta.0" }).version).toBeNull();
  });
});

describe("the declaration and the network", () => {
  const decl: GetDeclaration = { mode: "npm", package: "wrangler", publisher: { repository: "https://github.com/cloudflare/workers-sdk", owner_id: "314135", repository_id: "426659329", workflow: ".github/workflows/changesets.yml", ref: "refs/heads/main" }, lockfile: { path: "pnpm-lock.yaml", importer: "packages/wrangler" }, cooldown_days: 3, run: { entry: "node_modules/wrangler/bin/wrangler.js" } };
  it("reads only a declaration it understands (the protocol's reader)", () => {
    expect(readGetDeclaration(decl)).not.toBeNull();
    for (const bad of [{ ...decl, mode: "found" }, { ...decl, run: { entry: "../../bin/sh" } }, { ...decl, run: { entry: "node_modules/../x" } }, { ...decl, publisher: { ...decl.publisher, repository: "https://evil.example/a/b" } }, { ...decl, package: "Wrangler; rm" }])
      expect(readGetDeclaration(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
  });
  it("reaches only the registry and the publisher's repository host, by https, never past a cap", async () => {
    const seen: string[] = [];
    const fake = (async (url: string) => { seen.push(url); return new Response("x".repeat(10)); }) as unknown as typeof fetch;
    const get = fetcher(fake);
    await expect(get("https://evil.example/x", "buf", 100)).rejects.toThrow(/isn't a host/);
    await expect(get("http://registry.npmjs.org/x", "buf", 100)).rejects.toThrow(/isn't a host/);
    await expect(get("https://registry.npmjs.org/x", "buf", 5)).rejects.toThrow(/more than the install takes/);
    expect((await get("https://raw.githubusercontent.com/a/b/c", "buf", 100)).length).toBe(10);
    expect(seen).toEqual(["https://registry.npmjs.org/x", "https://raw.githubusercontent.com/a/b/c"]);
  });
  it("a plan that can't reach the registry blocks, and never throws", async () => {
    const p = await plan(decl, { get: async () => { throw new Error("offline"); } });
    expect(p).toMatchObject({ ok: false, blockers: [expect.stringMatching(/couldn't verify the release: offline/)] });
  });
  it("a dependency answered with another package's signed record blocks the plan", async () => {
    const w0 = fx("wrangler-4.176.2.dist.json"), ms = fx("ms-2.1.3.dist.json");
    const w = { ...w0, dependencies: { undici: "7.0.0" }, dist: { ...w0.dist, attestations: { url: "https://registry.npmjs.org/-/npm/v1/attestations/wrangler@4.176.2" } } };
    const get = async (url: string) => url.includes("raw.") ? Buffer.from(JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/undici": { version: "7.0.0" } } }))
      : url.endsWith("/wrangler") ? { "dist-tags": { latest: "4.176.2" }, time: { "4.176.2": w0.published }, versions: { "4.176.2": w } }
        : url.endsWith("/undici") ? { time: { "7.0.0": ms.published }, versions: { "7.0.0": ms } } : fx("wrangler-4.176.2.attestations.json");
    const p = await plan({ ...decl, lockfile: { path: "package-lock.json", importer: ".", format: "npm" } }, { get, now: () => Date.parse("2026-12-30T00:00:00Z"), platform: "darwin", arch: "arm64" });
    expect(p.ok).toBe(false);
    expect(p.blockers).toEqual(["undici@7.0.0: the registry's signature doesn't verify"]);
  });
  it("a declaration that takes only release tags doesn't take a build from a branch", async () => {
    // wrangler is built from its main branch, so a declaration that takes only tags doesn't take it.
    const w0 = fx("wrangler-4.176.2.dist.json");
    const w = { ...w0, dist: { ...w0.dist, attestations: { url: "https://registry.npmjs.org/-/npm/v1/attestations/wrangler@4.176.2" } } };
    const get = async (url: string) => url.endsWith("/wrangler") ? { "dist-tags": { latest: "4.176.2" }, time: { "4.176.2": w0.published }, versions: { "4.176.2": w } } : url.includes("raw.") ? Buffer.from(JSON.stringify({ lockfileVersion: 3, packages: { "": {} } })) : fx("wrangler-4.176.2.attestations.json");
    const p = await plan({ ...decl, publisher: { ...decl.publisher, ref: "refs/tags/*" } }, { get, now: () => Date.parse("2026-12-30T00:00:00Z") });
    expect([p.ok, p.blockers]).toEqual([false, [expect.stringMatching(/built by another workflow \(.*@refs\/heads\/main\)/)]]);
  });
  it("takes nanoid 6.0.2, really built from its own release tag, and says once what a declared `refs/tags/*` allows", async () => {
    const n0 = fx("nanoid-6.0.2.dist.json");
    const n = { ...n0, dist: { ...n0.dist, attestations: { url: "https://registry.npmjs.org/-/npm/v1/attestations/nanoid@6.0.2" } } };
    const get = async (url: string) => url.endsWith("/nanoid") ? { "dist-tags": { latest: "6.0.2" }, time: { "6.0.2": n0.published }, versions: { "6.0.2": n } }
      : url.includes("raw.") ? Buffer.from(JSON.stringify({ lockfileVersion: 3, packages: { "": {} } })) : fx("nanoid-6.0.2.attestations.json");
    const planned = (ref: string) => plan({ mode: "npm", package: "nanoid", publisher: { repository: "https://github.com/ai/nanoid", owner_id: "19343", repository_id: "99401299", workflow: ".github/workflows/release.yml", ref }, lockfile: { path: "package-lock.json", importer: ".", format: "npm" } }, { get, now: () => Date.parse("2026-12-30T00:00:00Z") });
    const any = await planned("refs/tags/*");
    expect([any.ok, any.blockers]).toEqual([true, []]);
    expect(any.labels.filter((l) => l.code === "release_tag")).toEqual([{ code: "release_tag", package: "nanoid@6.0.2", detail: "Built from a release tag: anyone who can push a tag to https://github.com/ai/nanoid can release." }]);
    // Named exactly, it needs no label; another start, or a branch, isn't this release.
    const exact = await planned("refs/tags/6.0.2");
    expect([exact.ok, exact.labels.some((l) => l.code === "release_tag")]).toEqual([true, false]);
    for (const ref of ["refs/tags/v*", "refs/heads/main"]) expect((await planned(ref)).blockers, ref).toEqual([expect.stringMatching(/built by another workflow \(.*@refs\/tags\/6\.0\.2\)/)]);
  });
  it("reads the lockfile only at an address inside the publisher's repository and commit", () => {
    const at = "a".repeat(40);
    expect(lockfileAddress("cloudflare/workers-sdk", at, "packages/a/pnpm-lock.yaml")).toBe(`https://raw.githubusercontent.com/cloudflare/workers-sdk/${at}/packages/a/pnpm-lock.yaml`);
    // The reader refuses these before; the address is checked by itself too.
    for (const path of ["%2e%2e/%2e%2e/%2e%2e/x/y/main/package-lock.json", "..\\..\\..\\x\\y\\main\\package-lock.json", "../../../x/y/main/package-lock.json", "a?b", "a#b", "a/./b"]) {
      expect(() => lockfileAddress("cloudflare/workers-sdk", at, path), path).toThrow(/leads out of the publisher's repository/);
      expect(readGetDeclaration({ ...decl, lockfile: { ...decl.lockfile, path } }), path).toBeNull();
    }
    expect(readGetDeclaration({ ...decl, publisher: { ...decl.publisher, repository: "https://github.com/../x" } })).toBeNull();
  });
  it("a plan whose package has no build record from its publisher blocks", async () => {
    const w = fx("wrangler-4.176.2.dist.json");
    const doc = { "dist-tags": { latest: "4.176.2" }, time: { "4.176.2": "2026-12-01T00:00:00Z" }, versions: { "4.176.2": { ...w, dist: { ...w.dist, attestations: undefined } } } };
    const p = await plan(decl, { get: async () => doc, now: () => Date.parse("2026-12-22T00:00:00Z") });
    expect(p.ok).toBe(false);
    expect(p.blockers.join(" ")).toMatch(/no verified provenance/);
  });
});

describe("the pnpm lockfile: the workspace document, no alias expanded", () => {
  it("finds the importers, keys with colons, quoted keys and flow maps", () => {
    const text = "---\nlockfileVersion: '9.0'\nimporters:\n  .:\n    configDependencies: {}\n---\nlockfileVersion: '9.0'\n\nimporters:\n\n  packages/tool:\n    dependencies:\n      left-pad:\n        specifier: ^1.3.0\n        version: 1.3.0\n\npackages:\n\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-AAAA==}\n    os: [darwin, linux]\n\n  '@scope/x@1.0.0':\n    resolution: {integrity: sha512-BBBB==}\n";
    const w = workspaceLock(text);
    expect(w.importers["packages/tool"].dependencies["left-pad"]).toEqual({ specifier: "^1.3.0", version: "1.3.0" });
    expect(w.packages["left-pad@1.3.0"]).toEqual({ resolution: { integrity: "sha512-AAAA==" }, os: ["darwin", "linux"] });
    expect(w.packages["@scope/x@1.0.0"].resolution.integrity).toBe("sha512-BBBB==");
    expect(() => workspaceLock("lockfileVersion: '9.0'\nimporters:\n  a: &x {b: 1}\n  c: *x\n")).toThrow();
  });
});

describe("the npm lockfile: versions from the lockfile, placed as Node finds them", () => {
  const R = "https://registry.npmjs.org";
  const lock = (packages: Record<string, unknown>) => JSON.stringify({ name: "tool", lockfileVersion: 3, packages });
  const noRegistry = async () => { throw new Error("no registry in this test"); };
  const root = { name: "tool", version: "1.0.0", dependencies: { a: "^1", b: "^2" }, optionalDependencies: { fsx: "^1" } };

  it("takes each version, keeps a nested one nested, and skips another platform's and a bundled one", async () => {
    const tree = await npmTree(lock({
      "": { name: "tool", version: "1.0.0", dependencies: { a: "^1", b: "^2" } },
      "node_modules/a": { version: "1.2.0", resolved: `${R}/a/-/a-1.2.0.tgz`, integrity: "sha512-A", dependencies: { c: "^1" } },
      "node_modules/a/node_modules/c": { version: "1.9.0", resolved: `${R}/c/-/c-1.9.0.tgz`, integrity: "sha512-C1" },
      "node_modules/b": { version: "2.0.0", dependencies: { c: "^2", d: "^1" } },
      "node_modules/b/node_modules/d": { version: "1.0.0", inBundle: true },
      "node_modules/c": { version: "2.1.0", resolved: `${R}/c/-/c-2.1.0.tgz`, integrity: "sha512-C2" },
      "node_modules/fsx": { version: "1.0.0", optional: true, os: ["aix"] },
      "node_modules/devonly": { version: "9.9.9", dev: true },
    }), ".", root, "darwin", "arm64", noRegistry);
    expect(tree.problems).toEqual([]);
    expect(tree.entries.map((e) => [e.place, e.name, e.version, e.integrity ?? null])).toEqual([
      ["node_modules/a", "a", "1.2.0", "sha512-A"],
      ["node_modules/a/node_modules/c", "c", "1.9.0", "sha512-C1"],
      ["node_modules/b", "b", "2.0.0", null],
      ["node_modules/c", "c", "2.1.0", "sha512-C2"],
    ]);
  });

  it("stops on an entry with no version, one from anywhere but the registry, and a dependency it can't place", async () => {
    const tree = await npmTree(lock({
      "": { name: "tool", version: "1.0.0" },
      "node_modules/a": { resolved: `${R}/a/-/a-1.0.0.tgz` },
      "node_modules/b": { version: "2.0.0", resolved: "https://evil.example/b-2.0.0.tgz", integrity: "sha512-B" },
    }), ".", { name: "tool", dependencies: { a: "1", b: "2", c: "3" } }, "darwin", "arm64", noRegistry);
    expect(tree.problems.join("\n")).toMatch(/a \(from tool\) has no version/);
    expect(tree.problems.join("\n")).toMatch(/b@2.0.0 comes from https:\/\/evil.example/);
    expect(tree.problems.join("\n")).toMatch(/tool needs c, which the lockfile doesn't place/);
  });

  it("places a workspace importer's own node_modules under the tool, and takes a workspace link from the registry", async () => {
    const tree = await npmTree(lock({
      "": { name: "repo", workspaces: ["packages/*"] },
      "packages/tool": { name: "tool", version: "1.0.0", dependencies: { x: "^1", shared: "1.0.0" } },
      "packages/tool/node_modules/x": { version: "1.0.0", integrity: "sha512-X1" },
      "node_modules/x": { version: "2.0.0", integrity: "sha512-X2" },
      "node_modules/shared": { resolved: "packages/shared", link: true },
      "packages/shared": { name: "shared", version: "1.0.0", dependencies: { y: "^1" } },
      "packages/shared/node_modules/y": { version: "1.0.0", integrity: "sha512-Y" },
      "node_modules/tool": { resolved: "packages/tool", link: true },
    }), "packages/tool", { name: "tool", version: "1.0.0", dependencies: { x: "^1", shared: "1.0.0" } }, "darwin", "arm64",
    async (name) => ({ versions: { "1.0.0": { name, version: "1.0.0", dist: { integrity: "sha512-S" }, dependencies: { y: "^1" } } } }));
    expect(tree.problems).toEqual([]);
    expect(tree.entries.map((e) => [e.place, e.version, e.workspace ?? null])).toEqual([
      ["node_modules/tool/node_modules/x", "1.0.0", null],
      ["node_modules/shared", "1.0.0", "packages/shared"],
      ["node_modules/shared/node_modules/y", "1.0.0", null],
    ]);
  });

  it("reads lockfile versions 2 and 3 only", async () => {
    await expect(npmTree(JSON.stringify({ lockfileVersion: 1, dependencies: {} }), ".", root, "darwin", "arm64", noRegistry)).rejects.toThrow(/reads 2 and 3/);
    await expect(npmTree("{", ".", root, "darwin", "arm64", noRegistry)).rejects.toThrow(/doesn't parse/);
  });
});

// The tar reader: a normal file lands; a link or a path that escapes is refused.
function tar(entries: Array<{ name: string; body?: string; type?: string }>): Buffer {
  const blocks: Buffer[] = [];
  for (const { name, body = "", type = "0" } of entries) {
    const h = Buffer.alloc(512);
    h.write(name, 0, "utf8"); h.write("0000644\0", 100); h.write("0000000\0", 108); h.write("0000000\0", 116);
    h.write(Buffer.byteLength(body).toString(8).padStart(11, "0") + "\0", 124); h.write("00000000000\0", 136); h.write(type, 156);
    h.write("ustar\0", 257); h.write("00", 263);
    h.fill(" ", 148, 156); let sum = 0; for (const b of h) sum += b; h.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
    blocks.push(h, Buffer.from(body), Buffer.alloc((512 - (Buffer.byteLength(body) % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const made: string[] = [];
afterEach(async () => { await Promise.all(made.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });
const temp = async () => { const d = await mkdtemp(join(tmpdir(), "install-hole-")); made.push(d); return d; };

describe("unpacking: our own reader, nothing run", () => {
  it("unpacks a file, and refuses a link, a hard link or a path out of the package", async () => {
    const dir = await temp();
    expect(untar(tar([{ name: "package/index.js", body: "x" }]), join(dir, "a"))).toBe(1);
    expect(existsSync(join(dir, "a", "index.js"))).toBe(true);
    expect(() => untar(tar([{ name: "package/evil", type: "2" }]), join(dir, "b"))).toThrow(/symbolic link/);
    expect(() => untar(tar([{ name: "package/evil", type: "1" }]), join(dir, "b"))).toThrow(/hard link/);
    expect(() => untar(tar([{ name: "package/../../escape.js", body: "x" }]), join(dir, "c"))).toThrow(/outside the package/);
    expect(readdirSync(dir).includes("escape.js")).toBe(false);
  });
  it("keeps the last of a file one package lists twice, and never writes over another package's", async () => {
    const dir = await temp();
    untar(tar([{ name: "package/index.js", body: "first, and longer" }, { name: "package/index.js", body: "last" }]), join(dir, "a"));
    expect(readFileSync(join(dir, "a", "index.js"), "utf8")).toBe("last");
    expect(() => untar(tar([{ name: "package/index.js", body: "other" }]), join(dir, "a"))).toThrow(/EEXIST/);
    expect(readFileSync(join(dir, "a", "index.js"), "utf8")).toBe("last");
  });
  it("stops past the file cap", async () => {
    const dir = await temp();
    expect(() => untar(tar([{ name: "package/a", body: "x" }]), join(dir, "d"), { files: CAPS.files, bytes: 0 })).toThrow(/more than the install takes/);
  });
});

describe("the tools folder: staged, run once, then switched; the old copy kept", () => {
  const decl = { mode: "npm", package: "tool", publisher: { repository: "https://github.com/a/b", owner_id: "1", repository_id: "2", workflow: "w.yml", ref: "refs/heads/main" }, lockfile: { path: "pnpm-lock.yaml", importer: "." }, run: { entry: "node_modules/tool/bin.js" } } as GetDeclaration;
  const okPlan = (version: string): Plan => ({ ok: true, version, blockers: [], labels: [], notes: [], packages: [], skipped: [], size_unpacked: 0 });
  const parts = (over: Partial<ToolParts> = {}): ToolParts => ({
    plan: async (_d, _deps, opts) => okPlan(opts?.wanted ?? "1.0.0"),
    installInto: async (_p, into) => {
      await mkdir(join(into, "node_modules", "tool"), { recursive: true });
      await writeFile(join(into, "node_modules", "tool", "bin.js"), "console.log('1.0.0')");
      return { packages: 1, downloaded_bytes: 10, files: 1, scripts_run: 0 as const };
    },
    smoke: async () => true,
    ...over,
  });
  const deps = { get: async () => { throw new Error("no network in this test"); } };
  const slot = (v: string) => `${v}-${process.platform}-${process.arch}`;
  const NOT_OURS = /already holds files, and nothing there says this command made them, so nothing was installed there and nothing was touched/;

  it("installs, records the version, and the files are checked before a run", async () => {
    const root = await temp();
    expect(await installTool(root, "wrangler", decl, "1.0.0", deps, parts())).toMatchObject({ tool: "wrangler", installed: "1.0.0", downloaded_bytes: 10, files: 1, scripts_run: 0, checked: "version" });
    expect(await installedTool(root, "wrangler")).toMatchObject({ version: "1.0.0", folder: `1.0.0-${process.platform}-${process.arch}` });
    expect(await verifyInstalled(root, "wrangler", decl)).toMatchObject({ ok: true });
    // A changed byte, its time left as it was, is changed on disk.
    await writeFile(join(root, "wrangler", `1.0.0-${process.platform}-${process.arch}`, "node_modules", "tool", "bin.js"), "console.log('1.0.1')");
    expect(await verifyInstalled(root, "wrangler", decl)).toEqual({ ok: false, why: "changed_on_disk" });
  });

  it("keeps the working copy when a new one doesn't verify, doesn't run, or isn't the version shown", async () => {
    const root = await temp();
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    await expect(installTool(root, "wrangler", decl, "1.1.0", deps, parts({ plan: async () => ({ ...okPlan("1.1.0"), ok: false, blockers: ["the registry's signature doesn't verify"] }) })))
      .rejects.toThrow(/Couldn't verify the release, so nothing was installed: the registry's signature/);
    await expect(installTool(root, "wrangler", decl, "1.1.0", deps, parts({ smoke: async () => false }))).rejects.toThrow(/didn't answer with 1.1.0/);
    await expect(installTool(root, "wrangler", decl, "1.1.0", deps, parts({ plan: async () => okPlan("1.2.0") }))).rejects.toThrow(/nothing was installed/);
    expect((await installedTool(root, "wrangler"))?.version).toBe("1.0.0");
    expect(readdirSync(join(root, "wrangler")).filter((n) => n.startsWith(".staging-"))).toEqual([]);
  });

  it("switches to a new version and keeps the one before, and no older", async () => {
    const root = await temp();
    for (const v of ["1.0.0", "1.1.0", "1.2.0"]) await installTool(root, "wrangler", decl, v, deps, parts());
    expect(readdirSync(join(root, "wrangler")).sort()).toEqual(["current.json", slot("1.1.0"), slot("1.2.0")].sort());
    expect(JSON.parse(await readFile(join(root, "wrangler", "current.json"), "utf8"))).toMatchObject({ version: "1.2.0" });
  });

  it("installs nothing into a folder with somebody's files in it, and touches none of them", async () => {
    const root = await temp(), mine = join(root, "wrangler");
    await mkdir(join(mine, ".git"), { recursive: true });
    await writeFile(join(mine, "notes.md"), "mine");
    await expect(installTool(root, "wrangler", decl, "1.0.0", deps, parts())).rejects.toThrow(NOT_OURS);
    expect(readdirSync(mine).sort()).toEqual([".git", "notes.md"]);
  });
  it("never takes a folder's name for its own: folders named like versions, staging or a record keep every file", async () => {
    const names = [...new Set(["1.0.0-darwin-arm64", "1.1.0-linux-x64", slot("1.0.0"), ".staging-0123456789ab", ".old-0123456789ab"])];
    for (const only of [names, ...names.map((n) => [n])]) {
      const root = await temp(), base = join(root, "wrangler");
      for (const n of only) { await mkdir(join(base, n), { recursive: true }); await writeFile(join(base, n, "mine.md"), "mine"); }
      await expect(installTool(root, "wrangler", decl, "1.0.0", deps, parts()), only.join()).rejects.toThrow(NOT_OURS);
      for (const n of only) expect(await readFile(join(base, n, "mine.md"), "utf8")).toBe("mine");
      expect(readdirSync(base).sort()).toEqual([...only].sort());
    }
    for (const record of ["{}", '{"name":"mine"}', JSON.stringify({ version: "1.0.0", at: 1, files: 1, folder: slot("1.0.0") })]) {
      const root = await temp();
      await mkdir(join(root, "wrangler"));
      await writeFile(join(root, "wrangler", "current.json"), record);
      await expect(installTool(root, "wrangler", decl, "1.0.0", deps, parts())).rejects.toThrow(NOT_OURS);
      expect(await readFile(join(root, "wrangler", "current.json"), "utf8")).toBe(record);
    }
  });
  it("beside its own versions too, keeps a folder it didn't make, and a copy that changed since", async () => {
    const root = await temp(), base = join(root, "wrangler");
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    // Named like ours; one even has a list of files, which isn't true of it.
    for (const n of ["0.9.0-darwin-arm64", ".old-0123456789ab", ".staging-0123456789ab"]) { await mkdir(join(base, n)); await writeFile(join(base, n, "mine.md"), "mine"); }
    await writeFile(join(base, "0.9.0-darwin-arm64", ".files.json"), "{}");
    await writeFile(join(base, slot("1.0.0"), "added.md"), "mine");
    for (const v of ["1.1.0", "1.2.0", "1.3.0"]) await installTool(root, "wrangler", decl, v, deps, parts());
    expect(readdirSync(base).sort()).toEqual([".old-0123456789ab", ".staging-0123456789ab", "0.9.0-darwin-arm64", slot("1.0.0"), slot("1.2.0"), slot("1.3.0"), "current.json"].sort());
    expect(await readFile(join(base, slot("1.0.0"), "added.md"), "utf8")).toBe("mine");
    // Asked for again, the version whose folder isn't as installed is refused before anything is fetched.
    await expect(installTool(root, "wrangler", decl, "1.0.0", deps, parts({ plan: async () => { throw new Error("fetched"); } }))).rejects.toThrow(/isn't as this command installed it, so nothing was installed and nothing was touched/);
  });
  it("gets a changed copy in use again, sets the changed one aside, and says where", async () => {
    const root = await temp(), base = join(root, "wrangler");
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    await writeFile(join(base, slot("1.0.0"), "notes.md"), "mine");
    const r = await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    const aside = readdirSync(base).find((n) => n.startsWith(".old-"))!;
    expect(await readFile(join(base, aside, "notes.md"), "utf8")).toBe("mine");
    expect(r.plan.labels).toContainEqual(expect.objectContaining({ code: "changed_copy_kept", detail: expect.stringContaining(aside) }));
    expect(await verifyInstalled(root, "wrangler", decl)).toMatchObject({ ok: true });
    // Unchanged, the one replaced is removed.
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    expect(readdirSync(base).filter((n) => n.startsWith(".old-"))).toEqual([aside]);
  });
  it("removes only what it made: a file somebody put beside its versions stays", async () => {
    const root = await temp();
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    await writeFile(join(root, "wrangler", "notes.md"), "mine");
    for (const v of ["1.1.0", "1.2.0"]) await installTool(root, "wrangler", decl, v, deps, parts());
    expect(readdirSync(join(root, "wrangler"))).toContain("notes.md");
    expect(readdirSync(join(root, "wrangler"))).not.toContain(`1.0.0-${process.platform}-${process.arch}`);
  });
  it("starts again after an install that was cut off, and never replaces another connector's program", async () => {
    const root = await temp();
    // What a killed install leaves: its staging folder, as it was made.
    let left = "";
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts({ smoke: async (_e, cwd) => { left = join(root, "copy"); await cp(dirname(cwd), left, { recursive: true }); return false; } })).catch(() => undefined);
    await cp(left, join(root, "wrangler", ".staging-0123456789ab"), { recursive: true });
    await installTool(root, "wrangler", decl, "1.0.0", deps, parts());
    expect(readdirSync(join(root, "wrangler")).sort()).toEqual([slot("1.0.0"), "current.json"].sort());
    expect(await installedTool(root, "wrangler")).toMatchObject({ program: { package: "tool", repository: "https://github.com/a/b", owner_id: "1", repository_id: "2" } });
    const other = { ...decl, package: "another" };
    await expect(installTool(root, "wrangler", other, "1.0.0", deps, parts())).rejects.toThrow(/holds tool from https:\/\/github\.com\/a\/b, so nothing was installed there/);
    expect(await verifyInstalled(root, "wrangler", other)).toMatchObject({ ok: false, why: "another_program" });
  });

  it("takes only a plain id and an exact version", async () => {
    await expect(installTool(await temp(), "../x", decl, "1.0.0", deps, parts())).rejects.toThrow(/isn't a tool id/);
    await expect(installTool(await temp(), "wrangler", decl, "latest", deps, parts())).rejects.toThrow(/isn't a version to install/);
  });

  it("runs nothing before switching when the connector says none, or names a check it doesn't know, and labels it", async () => {
    const never = async (): Promise<boolean> => { throw new Error("ran"); };
    for (const check of ["none", "mcp_initialize"]) {
      const r = await installTool(await temp(), "server", { ...decl, run: { ...decl.run, check } }, "1.0.0", deps, parts({ smoke: never }));
      expect(r.checked).toBe("none");
      expect(r.plan.labels).toContainEqual(expect.objectContaining({ code: "not_run_before_use" }));
    }
  });
});
