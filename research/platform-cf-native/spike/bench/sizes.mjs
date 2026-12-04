// Storage per object, measured with ctx.storage.sql.databaseSize.
//   org per case: real cases through the API, each with the smoke flow
//     (create, approval request + decision, a person's answer, assign,
//     complete): list row, cursor, approval row and 6 audit events.
//   org per 1,000 list rows: seeded rows only.
//   org per audit event: seeded events with a 40-byte data field.
//   case objects: profiles at 50 / 300 / 2,000 runtime events of 1 KB.
// env: C (1000)
import assert from "node:assert/strict";
import { OWNER, get, machine, orgDefinition, pool, post, save, seedIndex } from "./lib.mjs";

const C = Number(process.env.C ?? 1000);
const bytes = async (org) => (await get(`/debug/orgs/${org}/stats`)).data.bytes;
const out = { bench: "sizes", machine: machine() };

// 1. Real cases through the API.
{
  const org = `org_size_flow_${Date.now()}`;
  const def = orgDefinition(org);
  await post(`/debug/orgs/${org}/setup`, def);
  const b0 = await bytes(org);
  const H = { "x-user": OWNER };
  await pool(20, Array.from({ length: C }, (_, i) => i), async (i) => {
    const r = await post(`/v1/orgs/${org}/cases`, { agentId: def.agents[i % def.agents.length].id, title: `Invoice INV-${100000 + i} from Vendor ${i % 997}` }, H);
    assert.equal(r.status, 201);
    const cmd = async (c) => assert.equal((await post(`/v1/orgs/${org}/cases/${r.data.id}/commands`, c, H)).status, 200);
    await cmd({ kind: "approval.request", id: `apr_${i}`, level: "tool", target: "pay_invoice", group: def.groups[i % def.groups.length].id });
    await cmd({ kind: "approval.decide", id: `apr_${i}`, decision: "approved" });
    await cmd({ kind: "answer.set", path: "invoice.total", value: 1000 + i });
    await cmd({ kind: "assign", userIds: [OWNER] });
    await cmd({ kind: "status.set", status: "completed" });
  });
  await new Promise((r) => setTimeout(r, 1000));
  const st = (await get(`/debug/orgs/${org}/stats`)).data;
  assert.equal(st.audit, 1 + 6 * C);
  out.orgSetupBytes = b0;
  out.orgBytesPerRealCase = Math.round((st.bytes - b0) / C);
  out.realCases = { cases: C, auditEvents: st.audit, approvals: st.approvals, bytes: st.bytes };
}

// 2. List rows alone, and audit events alone.
{
  const org = `org_size_rows_${Date.now()}`;
  const def = orgDefinition(org);
  await post(`/debug/orgs/${org}/setup`, def);
  const b0 = await bytes(org);
  const n = 100_000;
  const s = await seedIndex(org, def, n, { days: 365 });
  out.orgBytesPer1000ListRows = Math.round(((s.bytes - b0) / n) * 1000);
  const a = 100_000;
  for (let k = 0; k < a; k += 20_000) await post(`/debug/orgs/${org}/seed-audit`, { n: 20_000, dataBytes: 40 });
  out.orgBytesPerAuditEvent = Math.round(((await bytes(org)) - s.bytes) / a);
}

// 3. Case objects.
{
  const org = `org_size_cases_${Date.now()}`;
  const def = orgDefinition(org);
  await post(`/debug/orgs/${org}/setup`, def);
  const profiles = {
    small: { events: 50, eventBytes: 1000, threadMessages: 5, answers: 40, revisions: 20, revisionBytes: 200, approvals: 1, files: 1 },
    medium: { events: 300, eventBytes: 1000, threadMessages: 20, answers: 150, revisions: 100, revisionBytes: 200, approvals: 4, files: 4 },
    large: { events: 2000, eventBytes: 1000, threadMessages: 100, answers: 600, revisions: 500, revisionBytes: 200, approvals: 20, files: 20 },
  };
  out.caseProfiles = {};
  for (const [name, p] of Object.entries(profiles)) {
    const r = await post(`/v1/orgs/${org}/cases`, { agentId: def.agents[0].id, title: name }, { "x-user": OWNER });
    const s = (await post(`/debug/cases/${r.data.id}/seed`, p)).data;
    out.caseProfiles[name] = { ...p, bytesEmptyCase: s.before, bytes: s.after, MiB: Math.round((s.after / 2 ** 20) * 100) / 100 };
  }
}
save("sizes", out);
process.exit(0);
