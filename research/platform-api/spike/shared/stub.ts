// Stub behaviour shared by every proof (SAMPLE.md). Handlers get validated
// input and return plain objects; each stack only adds its own routing,
// validation and serialization around these.

export type Caller =
  | { type: "person"; userId: string }
  | { type: "api_key"; scopes: string[] };

export const callerFrom = (authorization: string | null | undefined): Caller | null => {
  const token = authorization?.replace(/^Bearer /, "");
  if (!token) return null;
  if (token.startsWith("pp_"))
    return { type: "api_key", scopes: token.slice(3).split(",").filter(Boolean) };
  return { type: "person", userId: token };
};

export const SCOPES = {
  listCases: "cases:read",
  getCase: "cases:read",
  createCase: "cases:write",
  editAnswers: "cases:write",
  approveApproval: "approvals:decide",
  cancelCase: "cases:write",
  deleteCase: "cases:delete",
  runEvalSuite: "evals:run",
  getEvalRun: "evals:read",
  promoteDeployment: "deployments:write",
} as const;
export type OperationId = keyof typeof SCOPES;
export const PERSON_ONLY: ReadonlySet<OperationId> = new Set(["approveApproval"]);

// null = allowed; otherwise the 403 message.
export const deny = (caller: Caller, op: OperationId): string | null => {
  if (PERSON_ONLY.has(op) && caller.type !== "person")
    return "Only a person decides approvals.";
  if (caller.type === "api_key" && !caller.scopes.includes(SCOPES[op]))
    return `This key lacks the ${SCOPES[op]} scope.`;
  return null;
};

const NOW = "2026-12-04T00:00:00.000Z";
const STATUSES = ["queued", "running", "needs_review", "needs_group", "completed", "failed", "cancelled"] as const;

export const summary = (id: string, i = 0) => ({
  id,
  agent: "invoice-triage",
  status: STATUSES[i % STATUSES.length]!,
  title: `Invoice ${id}`,
  assignees: i % 3 ? ["user_1"] : [],
  waitingOn: i % 7 === 3 ? "finance" : null,
  createdAt: NOW,
  updatedAt: NOW,
});

export const listCases = (q: { limit?: number | undefined; cursor?: string | undefined }) => {
  const limit = q.limit ?? 50;
  const start = q.cursor ? Number(q.cursor) : 0;
  return {
    items: Array.from({ length: limit }, (_, i) => summary(`case_${start + i}`, start + i)),
    nextCursor: String(start + limit),
  };
};

export const getCase = (id: string) => ({
  ...summary(id),
  answers: Array.from({ length: 200 }, (_, i) => ({
    path: `invoice.lines[${i}].amount`,
    value: i * 10,
    source: i % 5 ? ("agent" as const) : ("human" as const),
    confirmed: i % 5 === 0,
    stale: false,
  })),
  approvals: [
    { id: "appr_1", level: "completion" as const, target: null, group: "finance", status: "pending" as const },
  ],
  files: [{ id: "file_1", name: "invoice.pdf", size: 120_000 }],
});

let counter = 0;
export const createCase = (_body: { agent: string }) => {
  const id = `case_new_${++counter}`;
  return { id, status: "queued" as const, statusUrl: `/v1/orgs/org_1/cases/${id}` };
};

export const editAnswers = (body: { readonly changes: readonly { readonly path: string }[] }) => ({
  stale: body.changes.slice(0, 10).map((c) => c.path),
});

export const approve = (approval: string) => ({
  id: approval, level: "completion" as const, target: null, group: "finance", status: "approved" as const,
});

export const cancelCase = (id: string) => ({ ...summary(id), status: "cancelled" as const });

export const runEvalSuite = (suite: string) => ({
  id: `run_${suite}`, status: "queued" as const, statusUrl: `/v1/orgs/org_1/eval-runs/run_${suite}`,
});

export const getEvalRun = (run: string) => ({
  id: run, suite: "suite_1", status: "running" as const, passed: 3, failed: 1, total: 10,
});

export const promote = (agent: string, deployment: string) => ({ agent, deployment, production: true });
