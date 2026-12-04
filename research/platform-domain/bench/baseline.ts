import { stats } from "./lib.ts";

/** The same command mix as storage.ts, against the hand-rolled CaseObject. */
const BASE = process.env.BASELINE ?? "http://localhost:1338";
/** "cases" for the hand-rolled decide, "modelled" for the verified Case aggregate run through Aggregate.predict. */
const KIND = process.env.KIND ?? "cases";
const DOMAIN = process.env.URL ?? "http://localhost:1337";
const [org, n] = [process.argv[2]!, Number(process.argv[3])];
const caseId = `${org}.${n}`;
const token = (actor: object) => "Bearer " + btoa(JSON.stringify(actor));
const agent = token({ _tag: "Agent", orgId: org, agentId: "agent_a" });
const editor = token({ _tag: "Person", orgId: org, userId: "u_editor", role: "member", agents: ["agent_a"] });
const text = (i: number) => `Message ${i}: ` + "The customer's invoice lists two line items that don't match the purchase order; checking with finance. ".repeat(2);

const send = async (auth: string, cmd: object) => {
  const res = await fetch(`${BASE}/${KIND}/${encodeURIComponent(caseId)}`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const body = (await res.json()) as { ok: boolean; version?: number; error?: string };
  if (!body.ok && body.error !== "AnswerLocked") throw new Error(JSON.stringify(body));
  return body;
};

const lat: Record<string, Array<number>> = { PostMessage: [], ProposeAnswer: [], EnterAnswer: [], ChangeStatus: [] };
let version = (await send(agent, { _tag: "OpenCase", orgId: org, agentId: "agent_a", title: `Case with ${n} events` })).version!;
let i = 0;
while (version < n) {
  i++;
  const t0 = performance.now();
  let kind: string;
  let r;
  if (i % 20 === 0) {
    kind = "ProposeAnswer";
    r = await send(agent, { _tag: "ProposeAnswer", field: `field_${i % 40}`, value: `value ${i}` });
    if (!r.ok) r = await send(agent, { _tag: "PostMessage", text: text(i) });
  } else if (i % 47 === 0) {
    kind = "EnterAnswer";
    r = await send(editor, { _tag: "EnterAnswer", field: `field_${i % 40}`, value: `entered ${i}` });
  } else if (i % 31 === 0) {
    kind = "ChangeStatus";
    r = await send(agent, { _tag: "ChangeStatus", to: i % 62 === 0 ? "waiting" : "running" });
  } else {
    kind = "PostMessage";
    r = await send(i % 3 === 0 ? editor : agent, { _tag: "PostMessage", text: text(i) });
  }
  lat[kind]!.push(performance.now() - t0);
  version = r.version!;
}
const tr = performance.now();
let row: any = null;
for (let k = 0; k < 600; k++) {
  row = await (await fetch(`${DOMAIN}/admin/row?id=${encodeURIComponent(caseId)}`)).json();
  if (row && row.version >= version) break;
  await new Promise((r) => setTimeout(r, 20));
}
const rowWaitMs = performance.now() - tr;
const tt = performance.now();
await fetch(`${BASE}/${KIND}/${encodeURIComponent(caseId)}/thread?after=0`);
const threadPageMs = performance.now() - tt;
const bytes = await (await fetch(`${BASE}/${KIND}/${encodeURIComponent(caseId)}/bytes`)).json();
console.log(
  JSON.stringify({
    caseId,
    events: version,
    latency: Object.fromEntries(Object.entries(lat).filter(([, v]) => v.length).map(([k, v]) => [k, stats(v)])),
    rowWaitMs: +rowWaitMs.toFixed(1),
    threadPageMs: +threadPageMs.toFixed(1),
    row,
    bytes,
  }),
);
