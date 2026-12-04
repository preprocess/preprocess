// What a runtime schema costs on the Cases data, in Node:
// - decoding a sync snapshot of N cases at the socket with Effect Schema and
//   with zod (the backend's schema library, apps/api), against JSON.parse;
// - the checks Effect UI's Query runs on an optimistic patch of one entry that
//   holds every case (effect/src/ui/Query.ts:6557-6570, 6672-6698, 6726-6740): isSuccess on
//   the patched value, the success encoded before and after, and Equal.equals
//   over the two encodings.
//   npx tsx bench/schema-cost.ts
import { Equal, Schema } from "effect";
import { z } from "zod";

import { CaseSchema } from "../effect-ui/src/live-cases.ts";
import { CASE_STATUSES } from "../shared/case.ts";
import { generateCases } from "../shared/feed.ts";

const ZodCase = z.object({
  id: z.string(),
  agentId: z.string(),
  orgId: z.string(),
  title: z.string().nullable(),
  status: z.enum(CASE_STATUSES),
  awaiting: z.array(z.string()),
  assignees: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      email: z.string(),
      groups: z.array(z.string()),
    }),
  ),
  externalId: z.string().nullable(),
  costCents: z.number(),
  previewBranch: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const zodRows = z.array(ZodCase);

const success = Schema.ReadonlyMap(Schema.String, CaseSchema);
const json = Schema.toCodecJson(success);
const encode = Schema.encodeUnknownSync(json);
const isSuccess = Schema.is(success);
const decodeRows = Schema.decodeUnknownSync(Schema.Array(CaseSchema));

// Query's materialize (Query.ts:2122) copies an encoding into prototype-less
// records so Equal.equals compares data, not cached hashes; a deep copy stands in.
const copy = (u: unknown): unknown => {
  if (typeof u !== "object" || u === null) return u;
  if (Array.isArray(u)) return u.map(copy);
  const out: Record<string, unknown> = Object.create(null);
  for (const key of Object.keys(u))
    out[key] = copy((u as Record<string, unknown>)[key]);
  return out;
};

const REPS = 7;
const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const time = (setup: () => unknown, run: (input: any) => unknown) => {
  const samples: number[] = [];
  for (let i = 0; i < REPS; i++) {
    const input = setup();
    const t0 = performance.now();
    run(input);
    samples.push(performance.now() - t0);
  }
  return Math.round(median(samples) * 10) / 10;
};

for (const n of [10000, 50000, 100000]) {
  const rows = generateCases(n);
  const map = new Map(rows.map((row) => [row.id, row]));
  const text = JSON.stringify(rows);
  const jsonParse = time(
    () => text,
    (t) => JSON.parse(t),
  );
  const decodeSnapshot = time(
    () => JSON.parse(text),
    (wire) => decodeRows(wire),
  );
  const zodSnapshot = time(
    () => JSON.parse(text),
    (wire) => zodRows.parse(wire),
  );
  const isSuccessMs = time(
    () => map,
    (m) => isSuccess(m),
  );
  const encodeMs = time(
    () => map,
    (m) => copy(encode(m)),
  );
  const equalMs = time(
    () => [copy(encode(map)), copy(encode(map))],
    ([a, b]) => Equal.equals(a, b),
  );
  const equal = Equal.equals(copy(encode(map)), copy(encode(map)));
  console.log(
    JSON.stringify({
      n,
      snapshotMb: Math.round(text.length / 1e5) / 10,
      jsonParseMs: jsonParse,
      schemaDecodeSnapshotMs: decodeSnapshot,
      zodParseSnapshotMs: zodSnapshot,
      optimisticPatch: {
        isSuccessMs,
        encodeMs,
        equalMs,
        equal,
        totalMs: Math.round((isSuccessMs + 2 * encodeMs + equalMs) * 10) / 10,
      },
    }),
  );
}
