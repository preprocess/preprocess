import { evictAllDurableObjects, evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, it } from "vitest";

import type { CaseObject, CaseSetup, Env, ScriptStep } from "../src/case.ts";
import { services } from "../src/services.ts";

type CaseStub = Pick<
  CaseObject,
  "start" | "wait" | "view" | "appendEvents" | "writeAnswers" | "updateAnswer" | "readAnswers" | "ping" | "databaseBytes"
>;
const open = (name: string) =>
  (env as unknown as Env).CASE.getByName(name) as unknown as CaseStub & DurableObjectStub;

const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
  const round = (value: number) => Math.round(value * 100) / 100;
  return { n: sorted.length, p50: round(at(0.5)), p95: round(at(0.95)), max: round(sorted.at(-1)!) };
};

const time = async (work: () => Promise<unknown>) => {
  const start = performance.now();
  await work();
  return performance.now() - start;
};

const report = (name: string, result: object) => console.log(`BENCH ${JSON.stringify({ name, ...result })}`);

const answerSchema = { type: "object", properties: { vendor: { type: "string" }, total: { type: "number" } } };

const setup = (caseId: string, overrides: Partial<CaseSetup> = {}): CaseSetup => ({
  caseId,
  author: "ana@acme.test",
  input: "Extract the vendor and the total from the invoice.",
  instructions: "You process invoices.",
  tools: [
    {
      name: "lookup_vendor",
      description: "Find a vendor in the ERP.",
      parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      replay: "safe",
    },
  ],
  answerSchema,
  files: [{ path: "invoice.txt", text: "ACME Corp\nTotal: 1200.50\n" }],
  maxTurns: 100,
  stopWhen: "never",
  script: [{ text: "Done." }],
  modelDelayMs: 0,
  ...overrides,
});

const answers = (fields: number) =>
  Object.fromEntries(
    Array.from({ length: fields }, (_, i) => [`field_${i}`, i % 2 === 0 ? `value ${i} of the extracted answer` : i * 1.5]),
  );

const RUNS = 20;

beforeEach(() => {
  services.sandbox.reset();
  services.envMode = "case";
  services.toolDelayMs = 0;
  services.toolCalls.length = 0;
  services.envBuilds = 0;
});

describe("case object measurements (local workerd, design comparison only)", () => {
  it("appends case events, one commit each", async () => {
    for (const events of [20, 100, 300]) {
      const stub = open(`events-${events}`);
      await stub.wait(await stub.start(setup(`case_events_${events}`)));
      const each: number[] = [];
      for (let i = 0; i < events; i++) each.push(await time(() => stub.appendEvents(1)));
      const batch = await time(() => stub.appendEvents(events));
      report("events.append", {
        events,
        perCommitWithRpcMs: stats(each),
        lastTenPercentMs: stats(each.slice(Math.floor(events * 0.9))),
        batchMeanPerCommitMs: Math.round((batch / events) * 1000) / 1000,
        databaseBytes: await stub.databaseBytes(),
      });
    }
  });

  it("writes, updates and reads the answer document", async () => {
    for (const fields of [50, 500, 2000]) {
      const stub = open(`answers-${fields}`);
      await stub.wait(await stub.start(setup(`case_answers_${fields}`)));
      const value = answers(fields);
      const writes: number[] = [];
      for (let i = 0; i < RUNS; i++) writes.push(await time(() => stub.writeAnswers({ ...value, run: i })));
      const updates: number[] = [];
      for (let i = 0; i < 100; i++) updates.push(await time(() => stub.updateAnswer(`field_${i % fields}`, i)));
      const reads: number[] = [];
      for (let i = 0; i < RUNS; i++) reads.push(await time(() => stub.readAnswers()));
      report("answers", {
        fields,
        jsonBytes: JSON.stringify(value).length,
        wholeWriteMs: stats(writes),
        oneFieldUpdateMs: stats(updates),
        readMs: stats(reads),
        databaseBytes: await stub.databaseBytes(),
      });
    }
  });

  it("opens a case cold after eviction", async () => {
    for (const [events, fields] of [
      [20, 50],
      [300, 2000],
    ] as const) {
      const stub = open(`cold-${events}-${fields}`);
      await stub.wait(await stub.start(setup(`case_cold_${events}_${fields}`)));
      await stub.appendEvents(events);
      await stub.writeAnswers(answers(fields));
      for (let i = 0; i < 100; i++) await stub.updateAnswer(`field_${i % fields}`, i);
      const cold: number[] = [];
      const views: number[] = [];
      for (let i = 0; i < RUNS; i++) {
        await evictDurableObject(stub);
        cold.push(await time(() => stub.ping()));
        views.push(await time(() => stub.view()));
      }
      report("open.cold", { events, fields, coldOpenMs: stats(cold), warmViewMs: stats(views), databaseBytes: await stub.databaseBytes() });
    }
  });

  it("runs the invoice script against E2B latency, with one env per case or one per pi request", async () => {
    const script: ScriptStep[] = [
      { tool: "read", args: { path: "/workspace/files/invoice.txt" } },
      { tool: "lookup_vendor", args: { name: "ACME Corp" } },
      { tool: "write", args: { path: "/workspace/answer.json", content: '{"vendor":"ACME Corp","total":"1200.50"}' } },
      { tool: "answer_validate", args: {} },
      { tool: "write", args: { path: "/workspace/answer.json", content: '{"vendor":"ACME Corp","total":1200.5}' } },
      { tool: "answer_validate", args: {} },
      { text: "Done." },
    ];
    const latency = { rttMs: 50, bootMs: 264, resumeMs: 1000 };
    for (const mode of ["case", "per-build"] as const) {
      const walls: number[] = [];
      const trips: number[] = [];
      const builds: number[] = [];
      for (let i = 0; i < 10; i++) {
        services.sandbox.reset(latency);
        services.envMode = mode;
        services.envBuilds = 0;
        const stub = open(`e2b-${mode}-${i}`);
        walls.push(
          await time(async () => {
            await stub.wait(await stub.start(setup(`case_e2b_${mode}_${i}`, { stopWhen: "answer_valid", script })));
          }),
        );
        trips.push(services.sandbox.totalCalls);
        builds.push(services.envBuilds);
      }
      report("e2b.run", { mode, latency, runWallMs: stats(walls), e2bRoundTrips: stats(trips), envBuilds: stats(builds) });
    }
  });

  it("absorbs a burst of new cases", { timeout: 3_600_000 }, async () => {
    const total = Number((env as unknown as { BENCH_BURST: string }).BENCH_BURST);
    const wave = 1000;
    const concurrency = 200;
    const starts: number[] = [];
    const settles: number[] = [];
    let evictMs = 0;
    const began = performance.now();
    for (let first = 0; first < total; first += wave) {
      let next = first;
      const last = Math.min(total, first + wave);
      await Promise.all(
        Array.from({ length: concurrency }, async () => {
          while (next < last) {
            const i = next++;
            const stub = open(`burst-${i}`);
            const t0 = performance.now();
            const id = await stub.start(setup(`case_burst_${i}`, { tools: [], files: [] }));
            const t1 = performance.now();
            await stub.wait(id);
            starts.push(t1 - t0);
            settles.push(performance.now() - t0);
          }
        }),
      );
      evictMs += await time(() => evictAllDurableObjects());
    }
    const wallMs = performance.now() - began;
    report("burst", {
      cases: total,
      concurrency,
      wallSeconds: Math.round(wallMs / 100) / 10,
      evictSeconds: Math.round(evictMs / 100) / 10,
      casesPerMinute: Math.round((total / wallMs) * 60_000),
      startMs: stats(starts),
      startToSettledMs: stats(settles),
    });
  });
});
