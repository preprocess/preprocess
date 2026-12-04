/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { stats } from "./lib.ts";

/** The probe in probe.ts, against the hand-rolled CaseObject. */
const BASE = process.env.BASELINE ?? "http://localhost:1338";
/** "cases" for the hand-rolled decide, "modelled" for the verified Case aggregate run through Aggregate.predict. */
const KIND = process.env.KIND ?? "cases";
const DOMAIN = process.env.URL ?? "http://localhost:1337";
const org = process.argv[2]!;
const n = Number(process.argv[3] ?? 60);
const caseId = `${org}.probe`;
const token = (actor: object) => "Bearer " + btoa(JSON.stringify(actor));
const agent = token({ _tag: "Agent", orgId: org, agentId: "agent_a" });
const editor = token({ _tag: "Person", orgId: org, userId: "u_editor", role: "member", agents: ["agent_a"] });
const text = (i: number) => `Message ${i}: ` + "The customer's invoice lists two line items that don't match the purchase order; checking with finance. ".repeat(2);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const workerdCpu = () => {
  let ticks = 0;
  for (const pid of readdirSync("/proc").filter((p: string) => /^\d+$/.test(p))) {
    try {
      if (readFileSync(`/proc/${pid}/comm`, "utf8").trim() !== "workerd") continue;
      const f = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1]!.split(" ");
      ticks += Number(f[11]) + Number(f[12]);
    } catch {}
  }
  return ticks * 10;
};

const send = async (auth: string, cmd: object) => {
  const res = await fetch(`${BASE}/${KIND}/${encodeURIComponent(caseId)}`, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const body = (await res.json()) as { ok: boolean };
  if (!body.ok) throw new Error(JSON.stringify(body));
};

const phase = async (label: string, gapMs: number, run: () => Promise<unknown>) => {
  await sleep(1000);
  const xs: Array<number> = [];
  const c0 = workerdCpu();
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await run();
    xs.push(performance.now() - t0);
    if (gapMs) await sleep(gapMs);
  }
  await sleep(1000);
  return [label, { ...stats(xs), workerdCpuMsPerCall: +((workerdCpu() - c0) / n).toFixed(1) }] as const;
};

await send(agent, { _tag: "OpenCase", orgId: org, agentId: "agent_a", title: "Probe" });
let k = 0;
const out = [
  await phase("PostMessage back to back", 0, () => send(agent, { _tag: "PostMessage", text: text(k++) })),
  await phase("PostMessage, 300 ms apart", 300, () => send(agent, { _tag: "PostMessage", text: text(k++) })),
  await phase("thread read", 0, async () => (await fetch(`${BASE}/${KIND}/${encodeURIComponent(caseId)}/thread?after=0`, { headers: { authorization: editor } })).text()),
  await phase("Worker route + D1 read", 0, async () => (await fetch(`${DOMAIN}/admin/row?id=${encodeURIComponent(caseId)}`)).text()),
];
console.log(JSON.stringify(Object.fromEntries(out)));
