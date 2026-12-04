// Daily signed audit batches in R2: the org object writes one day's events
// (NDJSON) and a manifest signed with Ed25519; a verifier with only the public
// key checks the signature, the file hash and every link from the previous
// day's head. A second write of the same day is refused.
// env: C (300)
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { OWNER, ZERO_HASH, allAuditEvents, canonical, get, machine, now, orgDefinition, pool, post, save, sha256, verifyAudit } from "./lib.mjs";

const C = Number(process.env.C ?? 300);
const org = `org_audit_${Date.now()}`;
const def = orgDefinition(org);
await post(`/debug/orgs/${org}/setup`, def);
const H = { "x-user": OWNER };
await pool(20, Array.from({ length: C }, (_, i) => i), async (i) => {
  const r = await post(`/v1/orgs/${org}/cases`, { agentId: def.agents[i % def.agents.length].id, title: `Case ${i}` }, H);
  for (const c of [
    { kind: "approval.request", id: `apr_${i}`, level: "tool", target: "pay", group: "grp_01" },
    { kind: "approval.decide", id: `apr_${i}`, decision: "approved" },
    { kind: "status.set", status: "completed" },
  ]) assert.equal((await post(`/v1/orgs/${org}/cases/${r.data.id}/commands`, c, H)).status, 200);
});
await new Promise((r) => setTimeout(r, 500));
const events = await allAuditEvents(org);
const chain = verifyAudit(events);

const { publicKey, privateKey } = await webcrypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
const jwk = await webcrypto.subtle.exportKey("jwk", privateKey);
const day = new Date().toISOString().slice(0, 10);
const t = now();
const batch = (await post(`/debug/orgs/${org}/audit-batch`, { day, keyId: "spike-key-1", jwk })).data;
const batchMs = now() - t;
assert.equal(batch.written, true, JSON.stringify(batch));
const again = (await post(`/debug/orgs/${org}/audit-batch`, { day, keyId: "spike-key-1", jwk })).data;
assert.equal(again.written, false);

const prefix = `audit/${org}/${day.replaceAll("-", "/")}`;
const manifest = (await get(`/debug/r2?key=${encodeURIComponent(`${prefix}/manifest.json`)}`)).data;
const ndjson = await (await fetch(`${process.env.BASE ?? "http://localhost:8799"}/debug/r2?key=${encodeURIComponent(`${prefix}/events.ndjson`)}`)).text();
const { signature, ...unsigned } = manifest;
const ok = await webcrypto.subtle.verify({ name: "Ed25519" }, publicKey, Buffer.from(signature, "base64"), new TextEncoder().encode(canonical(unsigned)));
assert.ok(ok, "signature");
assert.equal(sha256(ndjson), manifest.eventsSha256);
const lines = ndjson.trim().split("\n").map((l) => JSON.parse(l));
assert.equal(lines.length, manifest.count);
const fromFile = verifyAudit(lines, { from: manifest.prevHash });
assert.equal(fromFile.head, manifest.headHash);
const forged = { ...unsigned, count: unsigned.count - 1 };
assert.equal(await webcrypto.subtle.verify({ name: "Ed25519" }, publicKey, Buffer.from(signature, "base64"), new TextEncoder().encode(canonical(forged))), false);

save("audit-batch", {
  bench: "audit-batch", machine: machine(), cases: C, chain,
  batch: { day, events: manifest.count, ndjsonBytes: ndjson.length, bytesPerEvent: Math.round(ndjson.length / manifest.count), buildAndWriteMs: Math.round(batchMs), firstSeq: manifest.firstSeq, lastSeq: manifest.lastSeq, prevHash: manifest.prevHash === ZERO_HASH ? "genesis" : manifest.prevHash },
  verified: { signature: true, fileHash: true, chainFromPrevHash: true, headMatches: true, forgedManifestRejected: true, secondWriteRefused: again.reason },
});
process.exit(0);
