/**
 * Verify a Sigstore bundle (v0.2 or v0.3: a DSSE envelope signed with a Fulcio certificate and logged in
 * Rekor) against a pinned trusted root, with Node's own crypto. It checks:
 *   1. the certificate chain: leaf, Fulcio intermediate, root, from the trusted root, at the time Rekor logged it;
 *   2. the DSSE signature over the payload, with the leaf's key;
 *   3. Rekor: the entry's body names this envelope and payload, its inclusion proof leads to the checkpoint's
 *      root, and the checkpoint is signed by the log's key from the trusted root.
 * It does not check the signed entry timestamp or a timestamp authority. Who built it is read from the
 * certificate, which Fulcio signed, and returned for the caller's identity policy, not judged here. It never throws: a bundle it can't read fails with why.
 */

import { createHash, createPublicKey, verify, X509Certificate } from "node:crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = Record<string, any>;

/** What Fulcio wrote into the certificate about the build, from the build's own sign-in to it. */
export interface Identity { issuer?: string; runner?: string; repository?: string; commit?: string; ref?: string; repository_id?: string; owner_id?: string }
export type BundleCheck = { ok: true; statement: Obj; san: string | undefined; identity: Identity; loggedAt: string } | { ok: false; why: string };

const sha256 = (...bufs: Buffer[]): Buffer => { const h = createHash("sha256"); for (const b of bufs) h.update(b); return h.digest(); };
const b64 = (s: string): Buffer => Buffer.from(s, "base64");

/** Fulcio's extensions (1.3.6.1.4.1.57264.1.<n>), those whose value is a DER UTF8String. */
const FULCIO = Buffer.from("2b0601040183bf3001", "hex");
const FULCIO_FIELDS: Record<number, keyof Identity> = { 8: "issuer", 11: "runner", 12: "repository", 13: "commit", 14: "ref", 15: "repository_id", 17: "owner_id" };

/** The DER values inside one, in order. Throws on a length that leaves the buffer. */
function der(buf: Buffer): Array<{ tag: number; body: Buffer }> {
  const out: Array<{ tag: number; body: Buffer }> = [];
  for (let at = 0; at < buf.length;) {
    const tag = buf[at]!;
    let size = buf[at + 1]!, start = at + 2;
    if (size === undefined || (tag & 0x1f) === 0x1f || size === 0x80 || size > 0x84) throw new Error("DER");
    if (size > 0x80) { const n = size - 0x80; size = buf.readUIntBE(start, n); start += n; }
    if (start + size > buf.length) throw new Error("DER");
    out.push({ tag, body: buf.subarray(start, start + size) });
    at = start + size;
  }
  return out;
}

/** The build's identity in a Fulcio certificate. A field it names twice, or not as text, is left out. */
export function identityOf(raw: Buffer): Identity {
  const [cert] = der(raw);
  const [tbs] = der(cert!.body);
  const wrapped = der(tbs!.body).find((x) => x.tag === 0xa3);
  const out: Identity = {}, twice = new Set<string>();
  if (!wrapped) return out;
  for (const extension of der(der(wrapped.body)[0]!.body)) {
    const parts = der(extension.body);
    const oid = parts[0]!, value = parts[parts.length - 1]!;
    if (oid.tag !== 0x06 || value.tag !== 0x04 || oid.body.length !== FULCIO.length + 1 || !oid.body.subarray(0, FULCIO.length).equals(FULCIO)) continue;
    const field = FULCIO_FIELDS[oid.body[FULCIO.length]!];
    if (!field) continue;
    const text = der(value.body);
    if (text.length !== 1 || text[0]!.tag !== 0x0c || field in out || twice.has(field)) { delete out[field]; twice.add(field); continue; }
    out[field] = text[0]!.body.toString("utf8");
  }
  return out;
}

function pae(type: string, payload: Buffer): Buffer {
  const t = Buffer.from(type, "utf8");
  return Buffer.concat([Buffer.from(`DSSEv1 ${t.length} `), t, Buffer.from(` ${payload.length} `), payload]);
}

/** RFC 6962 / 9162 inclusion proof: from the leaf hash and the audit path to the root. */
function rootFromProof(index: string | number, size: string | number, leafHash: Buffer, hashes: Buffer[]): Buffer | null {
  let fn = BigInt(index), sn = BigInt(size) - 1n, r = leafHash;
  for (const p of hashes) {
    if (sn === 0n) return null;
    if ((fn & 1n) === 1n || fn === sn) {
      r = sha256(Buffer.from([1]), p, r);
      while ((fn & 1n) === 0n && fn !== 0n) { fn >>= 1n; sn >>= 1n; }
    } else r = sha256(Buffer.from([1]), r, p);
    fn >>= 1n; sn >>= 1n;
  }
  return sn === 0n ? r : null;
}

function verifyCheckpoint(envelope: string, logKeys: Array<{ der: Buffer; details: string }>): { ok: true; size: bigint; root: Buffer } | { ok: false; why: string } {
  // A signed note: the body, a blank line, then "— <name> <base64(keyhint(4) + signature)>" lines.
  const at = envelope.indexOf("\n\n");
  if (at < 0) return { ok: false, why: "checkpoint has no signature block" };
  const body = envelope.slice(0, at + 1);
  const [, size, root] = body.split("\n");
  for (const line of envelope.slice(at + 2).split("\n").filter(Boolean)) {
    const m = /^— (\S+) (\S+)$/.exec(line);
    if (!m) continue;
    const raw = b64(m[2]!), hint = raw.subarray(0, 4), sig = raw.subarray(4);
    for (const k of logKeys) {
      if (!sha256(k.der).subarray(0, 4).equals(hint)) continue;
      const key = createPublicKey({ key: k.der, format: "der", type: "spki" });
      const ok = k.details.includes("ED25519") ? verify(null, Buffer.from(body), key, sig) : verify("sha256", Buffer.from(body), key, sig);
      if (ok) return { ok: true, size: BigInt(size!), root: b64(root!) };
    }
  }
  return { ok: false, why: "no checkpoint signature verifies with a log key in the trusted root" };
}

export function verifyBundle(bundle: Obj, trustedRoot: Obj): BundleCheck {
  try {
    return check(bundle, trustedRoot);
  } catch (error) {
    return { ok: false, why: `the bundle can't be read (${error instanceof Error ? error.message.slice(0, 120) : "unknown"})` };
  }
}

function check(bundle: Obj, trustedRoot: Obj): BundleCheck {
  const fail = (why: string): BundleCheck => ({ ok: false, why });
  const vm = bundle.verificationMaterial;
  // Bundle v0.3 carries `certificate`; v0.2 carries `x509CertificateChain`, the leaf first.
  const raw = vm?.certificate?.rawBytes ?? vm?.x509CertificateChain?.certificates?.[0]?.rawBytes;
  if (!raw) return fail("no Fulcio certificate in the bundle");
  const leaf = new X509Certificate(b64(raw));
  const entry = vm.tlogEntries?.[0];
  if (!entry?.inclusionProof) return fail("no Rekor inclusion proof");
  const at = new Date(Number(entry.integratedTime) * 1000);
  if (at < new Date(leaf.validFrom) || at > new Date(leaf.validTo)) return fail("Rekor logged it outside the certificate's lifetime");

  // 1. The chain, against a Fulcio CA valid at that time.
  let chained = false;
  for (const ca of trustedRoot.certificateAuthorities) {
    if (at < new Date(ca.validFor.start) || (ca.validFor.end && at > new Date(ca.validFor.end))) continue;
    const certs = ca.certChain.certificates.map((c: Obj) => new X509Certificate(b64(c.rawBytes)));
    let child = leaf, ok = true;
    for (const parent of certs) { if (!child.verify(parent.publicKey)) { ok = false; break; } child = parent; }
    if (ok && child.verify(child.publicKey)) { chained = true; break; }
  }
  if (!chained) return fail("the certificate doesn't chain to a Fulcio root in the trusted root");

  // 2. The DSSE signature.
  const env = bundle.dsseEnvelope;
  if (!env?.signatures?.length) return fail("no DSSE signature");
  const payload = b64(env.payload);
  if (!verify("sha256", pae(env.payloadType, payload), leaf.publicKey, b64(env.signatures[0].sig))) return fail("the DSSE signature doesn't verify with the certificate's key");

  // 3. Rekor: the body is this envelope, its leaf is in the tree, and the tree's checkpoint is signed by the log.
  const body = JSON.parse(b64(entry.canonicalizedBody).toString("utf8"));
  // Two kinds of entry say the same thing: dsse (0.0.1, newer) and intoto (0.0.2, older; its signature is base64 twice).
  const spec = body.kind === "dsse" ? { payloadHash: body.spec?.payloadHash?.value, sigs: (body.spec?.signatures ?? []).map((x: Obj) => x.signature) }
    : body.kind === "intoto" ? { payloadHash: body.spec?.content?.payloadHash?.value, sigs: (body.spec?.content?.envelope?.signatures ?? []).map((x: Obj) => b64(x.sig).toString("utf8")) }
    : null;
  if (!spec) return fail(`a Rekor entry of kind ${body.kind}`);
  if (spec.payloadHash !== sha256(payload).toString("hex")) return fail("Rekor's entry is for another payload");
  if (!spec.sigs.includes(env.signatures[0].sig)) return fail("Rekor's entry carries another signature");
  const p = entry.inclusionProof;
  const root = rootFromProof(p.logIndex, p.treeSize, sha256(Buffer.from([0]), b64(entry.canonicalizedBody)), p.hashes.map(b64));
  if (!root || !root.equals(b64(p.rootHash))) return fail("the inclusion proof doesn't lead to its root");
  const logKeys = trustedRoot.tlogs.map((t: Obj) => ({ der: b64(t.publicKey.rawBytes), details: t.publicKey.keyDetails }));
  const cp = verifyCheckpoint(p.checkpoint.envelope, logKeys);
  if (!cp.ok) return fail(cp.why);
  if (cp.size !== BigInt(p.treeSize) || !cp.root.equals(root)) return fail("the checkpoint is for another tree");

  return { ok: true, statement: JSON.parse(payload.toString("utf8")), san: leaf.subjectAltName, identity: identityOf(b64(raw)), loggedAt: at.toISOString() };
}
