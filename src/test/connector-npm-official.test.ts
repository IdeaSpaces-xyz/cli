import { afterEach, describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readInstallDeclaration } from "@ideaspaces/protocol/connector";
import { verifyBundle } from "../connector/sigstore.js";
import { NPM_TRUST } from "../connector/npm-trust.js";
import {
  CAPS, fetcher, matchesPolicy, npmTree, pickVersion, plan, registrySigned, untar, workspaceLock,
  type InstallDeclaration, type Plan,
} from "../connector/npm-official.js";
import { installTool, installedTool, verifyInstalled, type ToolParts } from "../connector/tools.js";

/* The npm_official install's parts, offline. The fixtures are npm's own published attestations and
 * registry signatures, saved 2026-12-22. */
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
    expect(matchesPolicy(good, policy)).toBeNull();
    expect(matchesPolicy({ ...good, repository_id: "1" }, policy)).toMatch(/another repository/);
    expect(matchesPolicy({ ...good, workflow: ".github/workflows/x.yml" }, policy)).toMatch(/another workflow/);
    expect(matchesPolicy({ ...good, hosted: false }, policy)).toMatch(/GitHub-hosted/);
    expect(matchesPolicy(null, policy)).toMatch(/no verified provenance/);
  });
  it("the registry's signature: the current key, a rotated key for older versions, and a changed integrity", () => {
    const w = fx("wrangler-4.176.2.dist.json"), ms = fx("ms-2.1.3.dist.json");
    expect(registrySigned(w, w.published)).toBe(true);
    expect(registrySigned(ms, ms.published)).toBe(true);
    expect(registrySigned(ms, "2026-12-22T00:00:00Z")).toBe(false);
    expect(registrySigned({ ...w, dist: { ...w.dist, integrity: w.dist.integrity.replace(/.$/, "A") } }, w.published)).toBe(false);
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
  const decl: InstallDeclaration = { hole: "npm_official", package: "wrangler", publisher: { repository: "https://github.com/cloudflare/workers-sdk", owner_id: "314135", repository_id: "426659329", workflow: ".github/workflows/changesets.yml", ref: "refs/heads/main" }, lockfile: { path: "pnpm-lock.yaml", importer: "packages/wrangler" }, cooldown_days: 3, run: { entry: "node_modules/wrangler/bin/wrangler.js" } };
  it("reads only a declaration it understands (the protocol's reader)", () => {
    expect(readInstallDeclaration(decl)).not.toBeNull();
    for (const bad of [{ ...decl, hole: "brew" }, { ...decl, run: { entry: "../../bin/sh" } }, { ...decl, run: { entry: "node_modules/../x" } }, { ...decl, publisher: { ...decl.publisher, repository: "https://evil.example/a/b" } }, { ...decl, package: "Wrangler; rm" }])
      expect(readInstallDeclaration(bad), JSON.stringify(bad).slice(0, 80)).toBeNull();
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
  it("stops past the file cap", async () => {
    const dir = await temp();
    expect(() => untar(tar([{ name: "package/a", body: "x" }]), join(dir, "d"), { files: CAPS.files, bytes: 0 })).toThrow(/more than the install takes/);
  });
});

describe("the tools folder: staged, run once, then switched; the old copy kept", () => {
  const decl = { hole: "npm_official", package: "tool", publisher: { repository: "https://github.com/a/b", owner_id: "1", repository_id: "2", workflow: "w.yml", ref: "refs/heads/main" }, lockfile: { path: "pnpm-lock.yaml", importer: "." }, run: { entry: "node_modules/tool/bin.js" } } as InstallDeclaration;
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

  it("installs, records the version, and the files are checked before a run", async () => {
    const root = await temp();
    expect(await installTool(root, "wrangler", decl, "1.0.0", deps, parts())).toMatchObject({ id: "wrangler", installed: "1.0.0", downloaded_bytes: 10, files: 1, scripts_run: 0, checked: "version" });
    expect(await installedTool(root, "wrangler")).toMatchObject({ version: "1.0.0", folder: `1.0.0-${process.platform}-${process.arch}` });
    expect(await verifyInstalled(root, "wrangler")).toMatchObject({ ok: true });
    // A changed byte, its time left as it was, is changed on disk.
    await writeFile(join(root, "wrangler", `1.0.0-${process.platform}-${process.arch}`, "node_modules", "tool", "bin.js"), "console.log('1.0.1')");
    expect(await verifyInstalled(root, "wrangler")).toEqual({ ok: false, why: "changed_on_disk" });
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
    const slot = (v: string) => `${v}-${process.platform}-${process.arch}`;
    expect(readdirSync(join(root, "wrangler")).sort()).toEqual(["current.json", slot("1.1.0"), slot("1.2.0")].sort());
    expect(JSON.parse(await readFile(join(root, "wrangler", "current.json"), "utf8"))).toMatchObject({ version: "1.2.0" });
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
