/**
 * `connector.get` with `mode: npm`: a program from its publisher's official npm package, verified.
 *
 * Built once for any connector: nothing here names one. A connector declares `connector.get`
 * (package, publisher, other_publishers, lockfile, cooldown_days, run.entry), read by the protocol's
 * `readGetDeclaration`, and this reads only that. Each install and update checks:
 *
 *  1. The version: `latest` nominates; never a prerelease, a deprecated version or a downgrade, and
 *     nothing published less than `cooldown_days` ago. When `latest` is too young, the highest older
 *     stable version, labelled.
 *  2. The registry's signature over `name@version:integrity` for every package, with npm's keys as the
 *     CLI ships them (npm-trust.ts).
 *  3. The package's provenance: the Sigstore chain, DSSE and Rekor (sigstore.ts), the subject digest
 *     equal to the tarball's, and the publisher policy, read from the signing certificate: GitHub Actions,
 *     owner and repository by numeric id, workflow path and ref, a GitHub-hosted runner. A ref declared as any
 *     release tag needs a tag that ends in this very version, and is labelled.
 *  4. The versions from the publisher's own lockfile at the commit the certificate names, at an address
 *     that is still under that repository and commit once it is read as one: pnpm's
 *     `pnpm-lock.yaml` or npm's `package-lock.json`. Nothing is resolved fresh. An entry with a version
 *     and no hash takes the registry's signed one, labelled; a hash that disagrees with the registry's
 *     stops the install. No package may be newer than the tool.
 *  5. `other_publishers`: a package named there must match that publisher's own record.
 *  6. A dependency with no build record: an optional one is skipped, a required one is taken from the
 *     lockfile and labelled.
 *  7. Every tarball's sha512 against the signed integrity before it is opened, unpacked by our own
 *     reader: no links, no path outside the package.
 *  8. No install script runs, ever, and npm never runs. One the tool declares is labelled.
 *
 * What couldn't be checked is labelled. What was checked and failed stops the install, and the copy in
 * use stays.
 */

import { createHash, createPublicKey, verify } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, posix, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { parseAllDocuments } from "yaml";
import { buildRefMatches, type GetDeclaration, type PublisherPolicy } from "@ideaspaces/protocol/connector";
import { verifyBundle } from "./sigstore.js";
import { NPM_TRUST } from "./npm-trust.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;
export type { GetDeclaration };
export type Policy = PublisherPolicy;

export const REGISTRY = "https://registry.npmjs.org";
/** The only hosts the install reaches: the registry, and the publisher's repository host for its lockfile. */
export const HOLE_HOSTS = ["registry.npmjs.org", "raw.githubusercontent.com"] as const;
/** Fixed caps on what is fetched and unpacked. */
export const CAPS = { json: 64 * 1024 * 1024, tarball: 64 * 1024 * 1024, download: 256 * 1024 * 1024, unpacked: 1024 * 1024 * 1024, files: 60_000 };

export interface Fetcher { (url: string, as: "json" | "buf", cap: number): Promise<any> } // eslint-disable-line @typescript-eslint/no-explicit-any
export interface HoleDeps { get: Fetcher; now?: () => number; trust?: Obj; platform?: string; arch?: string }

/** Something a person sees beside the plan: what couldn't be checked, or what was chosen for them. */
export interface Label {
  code: "no_build_record" | "optional_skipped" | "hash_from_registry" | "version_held_back" | "install_scripts_not_run" | "not_run_before_use" | "release_tag" | "changed_copy_kept";
  package?: string;
  detail: string;
}

export interface PlannedPackage {
  name: string;
  version: string;
  integrity: string;
  optional: boolean;
  /** The package that needs it. */
  via: string;
  /** Where it goes in the install folder: `node_modules/<name>`, or nested under the package that needs it. */
  place: string;
  /** A package of the publisher's own workspace, published on its own. */
  workspace?: string;
  unpacked: number;
  scripts?: string[];
  provenance?: string | null;
  no_build_record?: boolean;
  hash_from_registry?: boolean;
  skip?: string;
}

export interface Plan {
  ok: boolean;
  package?: string;
  version?: string;
  commit?: string;
  lockfile?: string;
  why?: string;
  /** What stops the install: each was checked, and failed. */
  blockers: string[];
  /** What couldn't be checked, or was chosen: shown, not refused. */
  labels: Label[];
  notes: string[];
  packages: PlannedPackage[];
  skipped: PlannedPackage[];
  size_unpacked: number;
}

const trustOf = (deps: HoleDeps): Obj => deps.trust ?? NPM_TRUST;

/** Fetch, by the install's hosts only, by https, never past a cap, never following a redirect. */
export function fetcher(fetchImpl: typeof fetch = fetch): Fetcher {
  return async (url, as, cap) => {
    const u = new URL(url);
    if (u.protocol !== "https:" || !(HOLE_HOSTS as readonly string[]).includes(u.hostname)) throw new Error(`${u.hostname} isn't a host the install reaches`);
    const r = await fetchImpl(url, { redirect: "error" });
    if (!r.ok) throw new Error(`${u.hostname} answered ${r.status}`);
    const length = Number(r.headers.get("content-length") ?? "0");
    if (length > cap) throw new Error(`${u.hostname} sent more than the install takes`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > cap) throw new Error(`${u.hostname} sent more than the install takes`);
    return as === "json" ? JSON.parse(buf.toString("utf8")) : buf;
  };
}

const enc = (name: string): string => name.replace("/", "%2f");
const PACKAGE_NAME = /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/;

// ---- 1. Which version
export function pickVersion(doc: Obj, { cooldownDays, installed, now = Date.now(), wanted }: { cooldownDays: number; installed?: string; now?: number; wanted?: string }): { version: string | null; why: string; held_back?: boolean } {
  const ok = (v: string) => !!doc.versions?.[v] && !/-/.test(v) && !doc.versions[v].deprecated && now - Date.parse(doc.time?.[v]) >= cooldownDays * 864e5;
  const cmp = (a: string, b: string) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!; return 0; };
  if (wanted) return ok(wanted) ? { version: wanted, why: "asked for" } : { version: null, why: `${wanted} is a prerelease, deprecated, missing or younger than ${cooldownDays} days` };
  const latest: string | undefined = doc["dist-tags"]?.latest;
  if (latest && ok(latest)) return installed && cmp(latest, installed) < 0 ? { version: installed, why: "latest is older than what's installed: no downgrade" } : { version: latest, why: "the latest tag" };
  const older = Object.keys(doc.versions ?? {}).filter((v) => ok(v) && (!latest || cmp(v, latest) <= 0)).sort(cmp).pop();
  const why = `latest (${latest}) is ${latest && doc.time?.[latest] ? `younger than ${cooldownDays} days (${String(doc.time[latest]).slice(0, 10)})` : "not usable"}; the highest older stable one`;
  return installed && older && cmp(older, installed) <= 0
    ? { version: installed, why: `${why} is not newer than what's installed` }
    : { version: older ?? null, why, ...(older ? { held_back: true } : {}) };
}

// ---- 2. The registry's signature over name@version:integrity, for the package and version asked for
export function registrySigned(v: Obj, asked: { name: string; version: string }, publishedAt: string | undefined, trust: Obj = NPM_TRUST): boolean {
  // An answer may carry another package's signed record: it vouches for that one, not for this.
  if (v?.name !== asked.name || v.version !== asked.version) return false;
  // A key that has since expired still vouches for versions published before it expired.
  for (const s of v.dist?.signatures ?? []) {
    const k = trust.npm_registry_keys.find((x: Obj) => x.keyid === s.keyid && (!x.expires || Date.parse(x.expires) > Date.parse(publishedAt ?? new Date().toISOString())));
    if (!k) continue;
    try {
      const key = createPublicKey({ key: Buffer.from(k.key, "base64"), format: "der", type: "spki" });
      if (verify("sha256", Buffer.from(`${v.name}@${v.version}:${v.dist.integrity}`), key, Buffer.from(s.sig, "base64"))) return true;
    } catch { /* a malformed signature vouches for nothing */ }
  }
  return false;
}

// ---- 3. Provenance and the publisher policy
export interface Provenance { verified: boolean; why?: string | null; repository?: string; workflow?: string; ref?: string; owner_id?: string; repository_id?: string; hosted?: boolean; commit?: string; san?: string }

export function provenanceFromAttestations(attestations: Obj, v: Obj, trust: Obj): Provenance | null {
  const slsa = attestations?.attestations?.find((x: Obj) => x.predicateType === "https://slsa.dev/provenance/v1");
  if (!slsa) return null;
  const r = verifyBundle(slsa.bundle, trust.sigstore_trusted_root);
  if (!r.ok) return { verified: false, why: r.why };
  try {
    const st = r.statement, pd = st.predicate.buildDefinition;
    // A scoped name is URL-encoded in the subject: pkg:npm/%40scope/name@version
    const subject = st.subject?.find((s: Obj) => decodeURIComponent(s.name) === `pkg:npm/${v.name}@${v.version}`);
    const integrityHex = Buffer.from(String(v.dist.integrity).replace(/^sha512-/, ""), "base64").toString("hex");
    const same = subject?.digest?.sha512 === integrityHex;
    // Who built it is Fulcio's word in the certificate. The record's own text is written by the build itself.
    const id = r.identity;
    const github = id.issuer === "https://token.actions.githubusercontent.com";
    return {
      verified: same && github, why: !same ? "the provenance is for other bytes" : github ? null : "the certificate isn't for a GitHub Actions build",
      repository: pd.externalParameters.workflow.repository, workflow: pd.externalParameters.workflow.path, ref: pd.externalParameters.workflow.ref,
      ...(id.owner_id ? { owner_id: id.owner_id } : {}), ...(id.repository_id ? { repository_id: id.repository_id } : {}),
      hosted: id.runner === "github-hosted", ...(id.commit ? { commit: id.commit } : {}), ...(r.san ? { san: r.san } : {}),
    };
  } catch {
    return { verified: false, why: "the provenance doesn't say who built it" };
  }
}

/** Why a build isn't the publisher's for this version, or null when it is. */
export function matchesPolicy(p: Provenance | null | undefined, policy: Policy, version: string): string | null {
  if (!p?.verified) return `no verified provenance${p?.why ? `: ${p.why}` : ""}`;
  if (p.owner_id !== String(policy.owner_id) || p.repository_id !== String(policy.repository_id)) return `built in another repository (ids ${p.owner_id}/${p.repository_id})`;
  if (p.workflow !== policy.workflow || typeof p.ref !== "string" || !buildRefMatches(policy.ref, p.ref, version)) return `built by another workflow (${p.workflow}@${p.ref})`;
  if (p.san !== `URI:${policy.repository}/${policy.workflow}@${p.ref}`) return "the certificate names another workflow";
  if (!p.hosted) return "not built on a GitHub-hosted runner";
  return null;
}

const policyFor = (install: GetDeclaration, name: string): Policy => {
  for (const o of install.other_publishers ?? []) if (o.packages.some((g) => (g.endsWith("*") ? name.startsWith(g.slice(0, -1)) : name === g))) return o;
  return install.publisher;
};

// ---- 4. The tree from the publisher's lockfile at the provenance commit

/** One package a lockfile names for the tree: its version, its hash if the lockfile has one, and where it goes. */
export interface LockEntry { name: string; version: string; integrity?: string; optional: boolean; via: string; place: string; workspace?: string }
interface Tree { entries: LockEntry[]; problems: string[] }
type Packument = (name: string) => Promise<Obj>;

/** The platform is the host's, never the connector's. A package that names a libc is Linux's; on Linux it isn't placed either. */
const fitsPlatform = (p: Obj, platform: string, arch: string): boolean => {
  const allows = (list: unknown, value: string) => {
    if (!Array.isArray(list) || list.length === 0) return true;
    const denied = list.filter((x) => typeof x === "string" && x.startsWith("!")).map((x) => x.slice(1));
    const allowed = list.filter((x) => typeof x === "string" && !x.startsWith("!"));
    return !denied.includes(value) && (allowed.length === 0 || allowed.includes(value));
  };
  return allows(p.os, platform) && allows(p.cpu, arch) && !p.libc;
};

/** The pnpm lockfile's workspace document (pnpm 10 writes an environment document first). No YAML alias is expanded. */
export function workspaceLock(text: string): Obj {
  const docs = parseAllDocuments(text);
  const list = (Array.isArray(docs) ? docs : [docs]).map((d) => { if (d.errors.length) throw new Error("the lockfile doesn't parse"); return d.toJS({ maxAliasCount: 0 }) as Obj; });
  const doc = list.find((d) => d && d.importers && d.lockfileVersion !== undefined && Object.keys(d.importers).some((k) => k !== "."))
    ?? list.find((d) => d && d.importers && d.lockfileVersion !== undefined);
  if (!doc) throw new Error("no document with importers");
  if (!String(doc.lockfileVersion).startsWith("9")) throw new Error(`lockfileVersion ${doc.lockfileVersion}: this reader reads 9`);
  return doc;
}

async function pnpmTree(text: string, importerPath: string, root: Obj, platform: string, arch: string, packument: Packument): Promise<Tree> {
  const lock = workspaceLock(text);
  const out = new Map<string, LockEntry>();
  const problems: string[] = [];
  function snapshot(name: string, version: string, optional: boolean, via: string): void {
    const base = String(version).replace(/\(.*$/, "");
    const pkg = lock.packages?.[`${name}@${base}`];
    if (!pkg) { problems.push(`${name}@${base} (from ${via}) isn't in the lockfile's packages`); return; }
    if (!fitsPlatform(pkg, platform, arch)) return;
    const seen = out.get(name);
    if (seen) { if (seen.version !== base) problems.push(`two versions of ${name} (${seen.version}, ${base}): the flat layout can't place both`); return; }
    const integrity = pkg.resolution?.integrity;
    if (pkg.resolution?.tarball && !String(pkg.resolution.tarball).startsWith(`${REGISTRY}/`)) { problems.push(`${name}@${base} comes from ${pkg.resolution.tarball}, not the registry`); return; }
    out.set(name, { name, version: base, ...(typeof integrity === "string" ? { integrity } : {}), optional, via, place: `node_modules/${name}` });
    const snap = lock.snapshots?.[`${name}@${version}`] ?? {};
    for (const [n, v] of Object.entries(snap.dependencies ?? {})) snapshot(n, String(v), false, name);
    for (const [n, v] of Object.entries(snap.optionalDependencies ?? {})) snapshot(n, String(v), true, name);
  }
  async function importer(path: string, published: Obj, via: string): Promise<void> {
    const imp = lock.importers?.[path];
    if (!imp) { problems.push(`no importer ${path} in the lockfile`); return; }
    const all = { ...(published.dependencies ?? {}), ...(published.optionalDependencies ?? {}) };
    for (const name of Object.keys(all)) {
      const optional = name in (published.optionalDependencies ?? {});
      const e = imp.dependencies?.[name] ?? imp.optionalDependencies?.[name] ?? imp.devDependencies?.[name];
      if (!e) { problems.push(`${via} needs ${name}, which importer ${path} doesn't list`); continue; }
      if (String(e.version).startsWith("link:")) {
        // A package of the same workspace: published on its own, at the exact version the published package names.
        const target = posix.normalize(posix.join(path, String(e.version).slice(5)));
        const doc = await packument(name);
        const pv = doc.versions?.[all[name]];
        if (!pv) { problems.push(`${name}@${all[name]} (workspace ${target}) isn't on the registry`); continue; }
        if (!out.has(name)) {
          out.set(name, { name, version: pv.version, integrity: pv.dist.integrity, optional, via, place: `node_modules/${name}`, workspace: target });
          await importer(target, pv, name);
        }
      } else snapshot(name, String(e.version), optional, via);
    }
  }
  await importer(importerPath, root, root.name);
  return { entries: [...out.values()], problems };
}

/**
 * npm's `package-lock.json` (lockfileVersion 2 or 3, which carry `packages` by install path). The tree is
 * found the way Node finds a module: from the package that needs it, up through each `node_modules`, so a
 * nested version keeps its place. The importer's own folder becomes the tool's folder.
 */
export async function npmTree(text: string, importerPath: string, root: Obj, platform: string, arch: string, packument: Packument): Promise<Tree> {
  let lock: Obj;
  try { lock = JSON.parse(text); } catch { throw new Error("the lockfile doesn't parse"); }
  if (!lock || typeof lock !== "object" || ![2, 3].includes(lock.lockfileVersion) || !lock.packages || typeof lock.packages !== "object")
    throw new Error(`lockfileVersion ${lock?.lockfileVersion}: this reader reads 2 and 3`);
  const pkgs: Obj = lock.packages;
  const importerKey = importerPath === "." || importerPath === "" ? "" : posix.normalize(importerPath);
  if (!(importerKey in pkgs)) throw new Error(`no importer ${importerPath} in the lockfile`);
  /** A workspace folder of the publisher's repo, and where its package goes in the install folder. */
  const folders: Array<[folder: string, place: string]> = importerKey ? [[importerKey, `node_modules/${root.name}`]] : [];
  /** Where a lockfile path goes in the install folder: under a workspace folder is that package's own. */
  const placeOf = (key: string): string => {
    for (const [folder, place] of folders) if (key.startsWith(`${folder}/`)) return `${place}/${key.slice(folder.length + 1)}`;
    return key;
  };
  const nameAt = (key: string): string => key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  /** Node's lookup: `<from>/node_modules/<name>`, then from each folder above it. */
  const lookup = (from: string, name: string): string | null => {
    const parts = from ? from.split("/") : [];
    for (let i = parts.length; i >= 0; i--) {
      if (i > 0 && parts[i - 1] === "node_modules") continue;
      const dir = parts.slice(0, i).join("/");
      const key = dir ? `${dir}/node_modules/${name}` : `node_modules/${name}`;
      if (key in pkgs) return key;
    }
    return null;
  };
  const out = new Map<string, LockEntry>();
  const problems: string[] = [];
  const visit = async (from: string, deps: Obj, optionalDeps: Obj, via: string): Promise<void> => {
    for (const name of Object.keys({ ...deps, ...optionalDeps })) {
      const optional = name in optionalDeps;
      const key = lookup(from, name);
      if (!key) { if (!optional) problems.push(`${via} needs ${name}, which the lockfile doesn't place`); continue; }
      if (out.has(key)) continue;
      const entry = pkgs[key] as Obj;
      if (entry.link === true) {
        // A package of the same workspace: published on its own, at the exact version the published package names.
        const target = posix.normalize(String(entry.resolved ?? ""));
        if (!target || target.startsWith("..") || target.startsWith("/")) { problems.push(`${name}: a workspace link outside the repository`); continue; }
        const want = { ...deps, ...optionalDeps }[name];
        const doc = await packument(name);
        const pv = doc.versions?.[want];
        if (!pv) { problems.push(`${name}@${want} (workspace ${target}) isn't on the registry`); continue; }
        out.set(key, { name, version: pv.version, integrity: pv.dist.integrity, optional, via, place: `node_modules/${name}`, workspace: target });
        folders.push([target, `node_modules/${name}`]);
        await visit(target, pv.dependencies ?? {}, pv.optionalDependencies ?? {}, name);
        continue;
      }
      if (entry.inBundle) continue; // inside its parent's tarball
      if (!fitsPlatform(entry, platform, arch)) continue;
      const realName = typeof entry.name === "string" ? entry.name : nameAt(key);
      if (!PACKAGE_NAME.test(realName)) { problems.push(`${key}: a name this install doesn't read`); continue; }
      if (typeof entry.version !== "string" || !entry.version) { problems.push(`${realName} (from ${via}) has no version in the lockfile`); continue; }
      if (entry.resolved !== undefined && !String(entry.resolved).startsWith(`${REGISTRY}/${realName}/-/`)) {
        problems.push(`${realName}@${entry.version} comes from ${String(entry.resolved).slice(0, 120)}, not the registry`); continue;
      }
      out.set(key, { name: realName, version: entry.version, ...(typeof entry.integrity === "string" ? { integrity: entry.integrity } : {}), optional, via, place: placeOf(key) });
      await visit(key, entry.dependencies ?? {}, entry.optionalDependencies ?? {}, realName);
    }
  };
  await visit(importerKey, root.dependencies ?? {}, root.optionalDependencies ?? {}, root.name);
  return { entries: [...out.values()], problems };
}

/** The lockfile's address, refused when, read as an address, it isn't that very path in that repository at that commit. */
export function lockfileAddress(repoPath: string, commit: string, path: string): string {
  const want = `/${repoPath}/${commit}/${path}`;
  const url = new URL(`https://raw.githubusercontent.com${want}`);
  if (url.hostname !== "raw.githubusercontent.com" || url.pathname !== want || url.search || url.hash || url.pathname.includes("%")) throw new Error("the lockfile's path leads out of the publisher's repository");
  return url.href;
}

async function treeFromLockfile(install: GetDeclaration, root: Obj, commit: string, deps: HoleDeps, packument: Packument): Promise<Tree & { lockfile: string }> {
  const repoPath = new URL(install.publisher.repository).pathname.replace(/^\//, "");
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("the provenance names no commit");
  const text = (await deps.get(lockfileAddress(repoPath, commit, install.lockfile.path), "buf", CAPS.json) as Buffer).toString("utf8");
  const platform = deps.platform ?? process.platform, arch = deps.arch ?? process.arch;
  const format = install.lockfile.format ?? (install.lockfile.path.endsWith("package-lock.json") ? "npm" : "pnpm");
  const tree = format === "npm"
    ? await npmTree(text, install.lockfile.importer, root, platform, arch, packument)
    : await pnpmTree(text, install.lockfile.importer, root, platform, arch, packument);
  return { ...tree, lockfile: `${install.publisher.repository}/blob/${commit}/${install.lockfile.path}` };
}

const isScript = (k: string) => /^(pre|post)?install$/.test(k);

/** Everything that can be decided before a byte of a package is opened. Never throws: what can't be read is a blocker. */
export async function plan(install: GetDeclaration, deps: HoleDeps, { wanted, installed }: { wanted?: string; installed?: string } = {}): Promise<Plan> {
  const empty = (why: string, extra: Partial<Plan> = {}): Plan => ({ ok: false, package: install?.package, why, blockers: [why], labels: [], notes: [], packages: [], skipped: [], size_unpacked: 0, ...extra });
  try {
    const trust = trustOf(deps);
    const docs = new Map<string, Promise<Obj>>();
    const packument: Packument = (name) => { if (!docs.has(name)) docs.set(name, deps.get(`${REGISTRY}/${enc(name)}`, "json", CAPS.json)); return docs.get(name)!; };
    const doc = await packument(install.package);
    const pick = pickVersion(doc, { cooldownDays: install.cooldown_days ?? 3, ...(installed ? { installed } : {}), ...(wanted ? { wanted } : {}), now: (deps.now ?? Date.now)() });
    if (!pick.version) return empty(`no version can be installed: ${pick.why}`);
    const root = doc.versions[pick.version];
    const blockers: string[] = [];
    const labels: Label[] = [];
    const notes = [`version ${pick.version}: ${pick.why}`];
    if (pick.held_back) labels.push({ code: "version_held_back", package: install.package, detail: `${pick.version}: ${pick.why}` });
    if (!registrySigned(root, { name: install.package, version: pick.version }, doc.time[pick.version], trust)) blockers.push(`${install.package}@${pick.version}: the registry's signature doesn't verify`);
    const prov = root.dist?.attestations?.url ? provenanceFromAttestations(await deps.get(root.dist.attestations.url, "json", CAPS.json), root, trust) : null;
    const bad = matchesPolicy(prov, install.publisher, pick.version);
    if (bad) blockers.push(`${install.package}@${pick.version}: ${bad}`);
    if (blockers.length) return { ...empty(blockers[0]!), version: pick.version, blockers, labels, notes };
    const tagged = new Set<string>();
    const anyTag = (policy: Policy, pkg: string) => {
      if (!policy.ref.includes("*") || tagged.has(policy.repository)) return;
      tagged.add(policy.repository);
      labels.push({ code: "release_tag", package: pkg, detail: `Built from a release tag: anyone who can push a tag to ${policy.repository} can release.` });
    };
    anyTag(install.publisher, `${install.package}@${pick.version}`);
    const tree = await treeFromLockfile(install, root, prov!.commit ?? "", deps, packument);
    blockers.push(...tree.problems);
    const entries: LockEntry[] = [{ name: install.package, version: pick.version, integrity: root.dist.integrity, optional: false, via: "the connector", place: `node_modules/${install.package}` }, ...tree.entries];
    const rows: PlannedPackage[] = [];
    for (const e of entries) {
      const d = await packument(e.name);
      const v = d.versions?.[e.version];
      const row: PlannedPackage = { ...e, integrity: e.integrity ?? "", unpacked: Number(v?.dist?.unpackedSize ?? 0) };
      rows.push(row);
      if (!v) { blockers.push(`${e.name}@${e.version} isn't on the registry`); continue; }
      if (e.integrity === undefined) {
        row.integrity = v.dist.integrity;
        row.hash_from_registry = true;
        labels.push({ code: "hash_from_registry", package: `${e.name}@${e.version}`, detail: "version from the lockfile; hash from npm's signature, not from the lockfile" });
      } else if (v.dist.integrity !== e.integrity) { blockers.push(`${e.name}@${e.version}: the lockfile's hash isn't the registry's`); continue; }
      if (!registrySigned(v, { name: e.name, version: e.version }, d.time?.[e.version], trust)) { blockers.push(`${e.name}@${e.version}: the registry's signature doesn't verify`); continue; }
      if (Date.parse(d.time?.[e.version]) > Date.parse(doc.time[pick.version])) blockers.push(`${e.name}@${e.version} was published after ${install.package}`);
      row.scripts = Object.keys(v.scripts ?? {}).filter(isScript);
      const p = e.name === install.package ? prov : v.dist?.attestations?.url ? provenanceFromAttestations(await deps.get(v.dist.attestations.url, "json", CAPS.json), v, trust) : null;
      row.provenance = p?.verified ? `${p.repository} ${p.workflow}@${p.ref}` : null;
      const policy = policyFor(install, e.name);
      const ours = !!e.workspace || e.name === install.package || (install.other_publishers ?? []).some((o) => o === policy);
      if (ours) { const why = matchesPolicy(p, policy, e.version); if (why) blockers.push(`${e.name}@${e.version}: ${why}`); else anyTag(policy, `${e.name}@${e.version}`); }
      if (!p?.verified) {
        if (p && !p.verified) blockers.push(`${e.name}@${e.version}: its provenance doesn't verify: ${p.why}`);
        else if (e.optional) row.skip = "optional, with no build record";
        else if (!ours) {
          row.no_build_record = true;
          labels.push({ code: "no_build_record", package: `${e.name}@${e.version}`, detail: "no build record: taken from the publisher's lockfile" });
        }
      }
    }
    rows.sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0));
    const kept = rows.filter((r) => !r.skip);
    for (const r of rows.filter((x) => x.skip)) labels.push({ code: "optional_skipped", package: `${r.name}@${r.version}`, detail: r.skip! });
    const size = kept.reduce((a, r) => a + r.unpacked, 0);
    if (size > CAPS.unpacked) blockers.push("it is larger than the install takes");
    notes.push(`${kept.length} packages from ${tree.lockfile}; ${rows.length - kept.length} optional ones skipped (no build record); ${kept.filter((r) => r.no_build_record).length} required ones with no build record; ${kept.filter((r) => r.hash_from_registry).length} hashes from the registry`);
    for (const r of kept.filter((x) => x.scripts?.length))
      labels.push({ code: "install_scripts_not_run", package: `${r.name}@${r.version}`, detail: `declares ${r.scripts!.join(", ")}, which will not run` });
    return {
      ok: !blockers.length, package: install.package, version: pick.version, ...(prov!.commit ? { commit: prov!.commit } : {}), lockfile: tree.lockfile,
      blockers, labels, notes, packages: kept, skipped: rows.filter((r) => r.skip), size_unpacked: size,
    };
  } catch (error) {
    return empty(`couldn't verify the release: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`);
  }
}

// ---- 7. Fetch each tarball, check it before opening, unpack with our own reader, run nothing
export function untar(buf: Buffer, into: string, budget: { files: number; bytes: number } = { files: 0, bytes: 0 }): number {
  let off = 0, longName: string | null = null, paxPath: string | null = null, files = 0;
  const base = normalize(into);
  // Some packages list one file twice, and npm keeps the last. Only a path this very package just wrote is written again.
  const written = new Set<string>();
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, b: number) => h.subarray(a, b).toString("utf8").replace(/\0[^]*$/, "");
    const size = parseInt(str(124, 136).trim() || "0", 8), type = String.fromCharCode(h[156] || 48);
    if (!Number.isFinite(size) || size < 0) throw new Error("a tar header with no size is refused");
    const prefix = str(345, 500), body = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === "L") { longName = body.toString("utf8").replace(/\0[^]*$/, ""); continue; }
    if (type === "x") { const m = /\d+ path=([^\n]*)\n/.exec(body.toString("utf8")); paxPath = m ? m[1]! : null; continue; }
    if (type === "g") continue;
    let name = paxPath ?? longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
    paxPath = longName = null;
    if (type === "5") continue;
    if (type !== "0" && type !== "\0" && type !== "7") throw new Error(`${name}: a ${type === "2" ? "symbolic link" : type === "1" ? "hard link" : `type ${type}`} entry is refused`);
    name = name.replace(/^[^/]+\//, ""); // npm tarballs wrap everything in one folder, usually package/
    const target = normalize(join(base, name));
    if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.includes("\\") || !target.startsWith(base + sep)) throw new Error(`${name}: a path outside the package is refused`);
    budget.files += 1; budget.bytes += size;
    if (budget.files > CAPS.files || budget.bytes > CAPS.unpacked) throw new Error("it unpacks to more than the install takes");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, body, { flag: written.has(target) ? "w" : "wx" });
    written.add(target);
    chmodSync(target, (parseInt(str(100, 108).trim() || "644", 8) & 0o111) ? 0o755 : 0o644);
    files++;
  }
  return files;
}

export interface Installed { packages: number; downloaded_bytes: number; files: number; scripts_run: 0 }

/** Fetch, check and unpack every package of a plan into an empty folder. Runs nothing. Throws at the first thing that doesn't check. */
export async function installInto(p: Plan, into: string, deps: HoleDeps): Promise<Installed> {
  if (!p.ok) throw new Error(`not installed: ${p.blockers.join("; ")}`);
  if (existsSync(into) && readdirSync(into).length) throw new Error("the folder to install into isn't empty");
  let bytes = 0, files = 0;
  const budget = { files: 0, bytes: 0 };
  for (const e of p.packages) {
    if (!e.place.startsWith("node_modules/") || e.place.split("/").includes("..")) throw new Error(`${e.name}: a place outside node_modules is refused`);
    const v = (await deps.get(`${REGISTRY}/${enc(e.name)}`, "json", CAPS.json)).versions?.[e.version];
    if (!v?.dist?.tarball || new URL(v.dist.tarball).hostname !== "registry.npmjs.org") throw new Error(`${e.name}@${e.version}: no tarball on the registry`);
    const tgz: Buffer = await deps.get(v.dist.tarball, "buf", CAPS.tarball);
    const want = Buffer.from(e.integrity.replace(/^sha512-/, ""), "base64");
    if (!createHash("sha512").update(tgz).digest().equals(want)) throw new Error(`${e.name}@${e.version}: the tarball's sha512 isn't the signed integrity; nothing more is unpacked`);
    bytes += tgz.length;
    if (bytes > CAPS.download) throw new Error("it downloads more than the install takes");
    files += untar(gunzipSync(tgz, { maxOutputLength: CAPS.tarball * 8 }), join(into, ...e.place.split("/")), budget);
  }
  return { packages: p.packages.length, downloaded_bytes: bytes, files, scripts_run: 0 };
}

/** The provenance of one published version, read for a builder to copy into `publisher`. */
export async function provenanceOf(name: string, version: string | undefined, deps: HoleDeps): Promise<{ package: string; version: string; provenance: Provenance | null; registry_signed: boolean }> {
  if (!PACKAGE_NAME.test(name)) throw new Error(`${name} isn't an npm package name`);
  const doc = await deps.get(`${REGISTRY}/${enc(name)}`, "json", CAPS.json);
  const v = version ?? doc["dist-tags"]?.latest;
  const pv = doc.versions?.[v];
  if (!pv) throw new Error(`${name}@${v} isn't on the registry`);
  const trust = trustOf(deps);
  const provenance = pv.dist?.attestations?.url ? provenanceFromAttestations(await deps.get(pv.dist.attestations.url, "json", CAPS.json), pv, trust) : null;
  return { package: name, version: v, provenance, registry_signed: registrySigned(pv, { name, version: v }, doc.time?.[v], trust) };
}
