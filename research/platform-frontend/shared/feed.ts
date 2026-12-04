// A synthetic organization and its live case feed, shared by both spikes.
// Deterministic: the same n and seed give the same rows and the same frames.
// Frames look like the sync's (upserts and deletes per frame), arriving every
// FRAME_MS at a chosen rate of operations per second.
import {
  CASE_GROUPS,
  type Case,
  type CaseAssignee,
  type CaseStatus,
} from "./case";
import { AWAITING_NONE, UNASSIGNED_ANY } from "./search";
import type { CaseListOptions } from "./list";

export const LIST_OPTIONS: CaseListOptions = {
  awaiting: [AWAITING_NONE, ...CASE_GROUPS],
  assignment: [UNASSIGNED_ANY, ...CASE_GROUPS],
};

export const FRAME_MS = 100;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const AGENTS = [
  "support-triage",
  "contract-review",
  "refund-desk",
  "kyc-check",
  "invoice-match",
  "vendor-onboarding",
  "claims-intake",
  "policy-qa",
  "renewals",
  "fraud-screen",
  "procurement",
  "access-requests",
] as const;

const FIRST = [
  "Ada",
  "Theo",
  "Maya",
  "Jonah",
  "Priya",
  "Lena",
  "Omar",
  "Sofia",
  "Kai",
  "Nora",
  "Ravi",
  "Iris",
  "Felix",
  "Hana",
  "Leo",
  "Zara",
  "Eli",
  "Mina",
  "Ivan",
  "Tess",
];
const LAST = [
  "Park",
  "Grant",
  "Okafor",
  "Silva",
  "Novak",
  "Reyes",
  "Chen",
  "Haddad",
  "Larsen",
  "Moreau",
];

const NOUNS = [
  "Refund",
  "Contract",
  "Invoice",
  "Renewal",
  "Access",
  "Claim",
  "Vendor",
  "Policy",
  "Chargeback",
  "Onboarding",
  "Dispute",
  "Audit",
];
const DETAILS = [
  "for Acme Corp",
  "over $5,000",
  "missing signature",
  "with mismatched totals",
  "for EU entity",
  "needs approval",
  "from enterprise customer",
  "flagged by rules",
  "past due",
  "with duplicate line items",
  "for new region",
  "awaiting documents",
];

export const PEOPLE: readonly CaseAssignee[] = Array.from(
  { length: 40 },
  (_, i) => {
    const first = FIRST[i % FIRST.length]!;
    const last = LAST[(i * 7) % LAST.length]!;
    const g1 = CASE_GROUPS[i % CASE_GROUPS.length]!;
    const g2 = CASE_GROUPS[(i * 5 + 3) % CASE_GROUPS.length]!;
    return {
      id: `user_${String(i).padStart(3, "0")}`,
      name: `${first} ${last}`,
      email: `${first.toLowerCase()}.${last.toLowerCase()}@example.com`,
      groups: i % 3 === 0 ? [g1, g2] : [g1],
    };
  },
);

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const YEAR_MS = 365 * 24 * 3600 * 1000;

type Rng = () => number;
const pick = <T>(rng: Rng, list: readonly T[]): T =>
  list[Math.floor(rng() * list.length)]!;

function pickStatus(rng: Rng): CaseStatus {
  const r = rng();
  return r < 0.25 ? "Waiting" : r < 0.5 ? "Active" : "Done";
}

function pickAwaiting(rng: Rng, status: CaseStatus): string[] {
  if (status !== "Waiting") return [];
  const first = pick(rng, CASE_GROUPS);
  if (rng() < 0.75) return [first];
  const second = pick(rng, CASE_GROUPS);
  return second === first ? [first] : [first, second];
}

function pickAssignees(rng: Rng): CaseAssignee[] {
  const r = rng();
  const count = r < 0.3 ? 0 : r < 0.75 ? 1 : r < 0.92 ? 2 : r < 0.97 ? 3 : 5;
  const out: CaseAssignee[] = [];
  for (let i = 0; i < count; i++) {
    const person = pick(rng, PEOPLE);
    if (!out.includes(person)) out.push(person);
  }
  return out;
}

function makeCase(rng: Rng, index: number, updatedAt?: number): Case {
  const status = pickStatus(rng);
  const created = NOW - Math.floor(rng() * YEAR_MS);
  const updated = updatedAt ?? created + Math.floor(rng() * (NOW - created));
  return {
    id: `case_${index.toString(36).padStart(6, "0")}`,
    agentId: pick(rng, AGENTS),
    orgId: "org_spike",
    title: rng() < 0.7 ? `${pick(rng, NOUNS)} ${pick(rng, DETAILS)}` : null,
    status,
    awaiting: pickAwaiting(rng, status),
    assignees: pickAssignees(rng),
    externalId: rng() < 0.4 ? `ZD-${10000 + Math.floor(rng() * 89999)}` : null,
    costCents: Math.floor(rng() * 5000),
    previewBranch:
      rng() < 0.03
        ? `feat/${pick(rng, ["retry", "ocr", "routing", "limits"])}`
        : null,
    createdAt: new Date(created).toISOString(),
    updatedAt: new Date(updated).toISOString(),
  };
}

export function generateCases(n: number, seed = 1): Case[] {
  const rng = mulberry32(seed);
  const out = new Array<Case>(n);
  for (let i = 0; i < n; i++) out[i] = makeCase(rng, i);
  return out;
}

export type Frame = {
  readonly upserts: readonly Case[];
  readonly deletes: readonly string[];
};

/**
 * Live changes to a set of cases. Of each operation, 70% update a case
 * (status, assignees or cost, and updatedAt to now), 20% insert one, 10%
 * delete one.
 */
export function createFeed(initial: readonly Case[], seed = 7) {
  const rng = mulberry32(seed);
  const byId = new Map(initial.map((item) => [item.id, item] as const));
  const ids = initial.map((item) => item.id);
  let next = initial.length;
  let clock = NOW;

  function frame(ops: number): Frame {
    const upserts = new Map<string, Case>();
    const deletes: string[] = [];
    for (let i = 0; i < ops; i++) {
      clock += 1000;
      const r = rng();
      if (r < 0.2 || ids.length === 0) {
        const created = makeCase(rng, next++, clock);
        const item = { ...created, createdAt: new Date(clock).toISOString() };
        byId.set(item.id, item);
        ids.push(item.id);
        upserts.set(item.id, item);
      } else if (r < 0.3) {
        const at = Math.floor(rng() * ids.length);
        const id = ids[at]!;
        ids[at] = ids[ids.length - 1]!;
        ids.pop();
        byId.delete(id);
        upserts.delete(id);
        deletes.push(id);
      } else {
        const id = ids[Math.floor(rng() * ids.length)]!;
        const current = byId.get(id)!;
        const kind = rng();
        let item: Case;
        if (kind < 0.4) {
          const status =
            current.status === "Done"
              ? "Active"
              : current.status === "Active"
                ? "Waiting"
                : "Done";
          item = { ...current, status, awaiting: pickAwaiting(rng, status) };
        } else if (kind < 0.7) {
          item = { ...current, assignees: pickAssignees(rng) };
        } else {
          item = {
            ...current,
            costCents: current.costCents + Math.floor(rng() * 50),
          };
        }
        item = { ...item, updatedAt: new Date(clock).toISOString() };
        byId.set(id, item);
        upserts.set(id, item);
      }
    }
    return { upserts: [...upserts.values()], deletes };
  }

  return { frame, size: () => ids.length };
}

/** Read ?n= and ?seed= from the page URL. */
export function datasetFromUrl(): { n: number; seed: number } {
  const params = new URLSearchParams(location.search);
  return {
    n: Number(params.get("n") ?? 10000),
    seed: Number(params.get("seed") ?? 1),
  };
}

/**
 * Starts the live feed at `rate` operations a second, calling `apply` with
 * one frame every FRAME_MS. Exposed to the benchmark as window.__feed.
 */
export function installLiveFeed(
  initial: readonly Case[],
  apply: (frame: Frame) => void,
) {
  const feed = createFeed(initial);
  let timer: ReturnType<typeof setInterval> | null = null;
  let owed = 0;
  const stats = { frames: 0, ops: 0, applyMs: 0 };
  const control = {
    start(rate: number) {
      control.stop();
      timer = setInterval(() => {
        owed += (rate * FRAME_MS) / 1000;
        const ops = Math.floor(owed);
        if (ops === 0) return;
        owed -= ops;
        const frame = feed.frame(ops);
        const t0 = performance.now();
        apply(frame);
        stats.applyMs += performance.now() - t0;
        stats.frames++;
        stats.ops += ops;
      }, FRAME_MS);
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      owed = 0;
    },
    stats,
  };
  (globalThis as { __feed?: unknown }).__feed = control;
  return control;
}
