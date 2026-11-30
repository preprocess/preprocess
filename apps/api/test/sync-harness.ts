// Live sync test harness (design doc 11): an organization with agents, groups
// and cases written straight to Postgres, browser tabs that speak the sync
// protocol through the real route and Durable Object, and the truth each tab
// must converge to, read from Postgres through access.ts.

import {
  createExecutionContext,
  runDurableObjectAlarm,
  waitOnExecutionContext,
} from "cloudflare:test";
import { orgId, withOrg } from "@preprocess/db/client";
import { newId } from "@preprocess/db/ids";
import {
  agentGrants,
  agents,
  groupMembers,
  groups,
} from "@preprocess/db/schema/access";
import { member } from "@preprocess/db/schema/auth";
import { cases } from "@preprocess/db/schema/cases";
import { deployments } from "@preprocess/db/schema/deployments";
import { SyncClient } from "@preprocess/sync/client";
import type {
  ChangeKind,
  ClientMessage,
  ServerMessage,
  SyncAgent,
  SyncCase,
  SyncEntity,
  SyncInboxItem,
} from "@preprocess/sync/protocol";
import { and, eq, inArray } from "drizzle-orm";

import { visibleAgents } from "../src/access.ts";
import type { OrgRole } from "../src/caller.ts";
import worker from "../src/index.ts";
import { orgSync } from "../src/sync/org-sync.ts";
import { pokeSync } from "../src/sync/publish.ts";
import type { Client } from "./helpers.ts";
import { addMember, createOrganization, signUp, testEnv } from "./helpers.ts";

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export const waitFor = async (
  check: () => boolean,
  what: string,
  timeoutMs = 5000,
) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs)
      throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
  return Date.now() - started;
};

export type Fixture = Awaited<ReturnType<typeof createFixture>>;

// An Owner, a Member in group "ops" with a viewer grant on agent "alpha"
// only, and two agents with a production deployment each.
export const createFixture = async (name = "Syncco") => {
  const ownerSignUp = await signUp("Olga");
  const owner = ownerSignUp.client;
  const org = await createOrganization(owner, name);
  const memberUser = await addMember(owner, org, "Max");
  const alpha = newId("agent");
  const beta = newId("agent");
  const ops = newId("group");
  const deployment = { alpha: newId("deployment"), beta: newId("deployment") };
  await withOrg(testEnv(), orgId(org), async (tx) => {
    await tx.insert(agents).values([
      { id: alpha, organizationId: org, slug: "alpha" },
      { id: beta, organizationId: org, slug: "beta" },
    ]);
    await tx.insert(deployments).values(
      (["alpha", "beta"] as const).map((slug) => ({
        id: deployment[slug],
        organizationId: org,
        agentId: slug === "alpha" ? alpha : beta,
        environment: "production" as const,
        status: "ready" as const,
        bundleSha256: "00",
        sdkVersion: "0.1.0",
        manifest: {},
        source: "cli" as const,
        createdBy: ownerSignUp.userId,
        gitBranch: "main",
      })),
    );
    await tx
      .insert(groups)
      .values({ id: ops, organizationId: org, slug: "ops", name: "Ops" });
    await tx.insert(groupMembers).values({
      organizationId: org,
      groupId: ops,
      userId: memberUser.userId,
    });
    await tx.insert(agentGrants).values({
      organizationId: org,
      agentId: alpha,
      groupId: ops,
      access: "viewer",
      grantedBy: ownerSignUp.userId,
    });
  });
  return {
    org,
    owner,
    ownerId: ownerSignUp.userId,
    member: memberUser.client,
    memberId: memberUser.userId,
    agents: { alpha, beta },
    deployment,
    ops,
  };
};

export const db = (f: Fixture) => ({
  addCases: async (agent: "alpha" | "beta", n: number, title = "Case") => {
    const ids = Array.from({ length: n }, () => newId("case"));
    await withOrg(testEnv(), orgId(f.org), (tx) =>
      tx.insert(cases).values(
        ids.map((id, i) => ({
          id,
          organizationId: f.org,
          agentId: f.agents[agent],
          deploymentId: f.deployment[agent],
          status: "running" as const,
          source: "api" as const,
          title: `${title} ${i}`,
        })),
      ),
    );
    return ids;
  },
  setStatus: (ids: string[], status: SyncCase["status"]) =>
    withOrg(testEnv(), orgId(f.org), (tx) =>
      tx
        .update(cases)
        .set({
          status,
          ...(status === "halted"
            ? { haltReason: "credit_exhausted" as const }
            : { haltReason: null }),
          updatedAt: new Date(),
        })
        .where(inArray(cases.id, ids)),
    ),
  remove: (ids: string[]) =>
    withOrg(testEnv(), orgId(f.org), (tx) =>
      tx.delete(cases).where(inArray(cases.id, ids)),
    ),
  grant: (agent: "alpha" | "beta") =>
    withOrg(testEnv(), orgId(f.org), (tx) =>
      tx
        .insert(agentGrants)
        .values({
          organizationId: f.org,
          agentId: f.agents[agent],
          groupId: f.ops,
          access: "viewer",
          grantedBy: f.ownerId,
        })
        .onConflictDoNothing(),
    ),
  revoke: (agent: "alpha" | "beta") =>
    withOrg(testEnv(), orgId(f.org), (tx) =>
      tx
        .delete(agentGrants)
        .where(
          and(
            eq(agentGrants.agentId, f.agents[agent]),
            eq(agentGrants.groupId, f.ops),
          ),
        ),
    ),
});

// The cases a person may see, straight from Postgres through access.ts.
export const truth = (f: Fixture, userId: string) =>
  withOrg(testEnv(), orgId(f.org), async (tx) => {
    const [m] = await tx
      .select({ role: member.role })
      .from(member)
      .where(eq(member.userId, userId));
    if (!m) return new Map<string, SyncCase["status"]>();
    const visible = await visibleAgents(tx, {
      type: "person",
      userId,
      role: m.role as OrgRole,
    });
    const rows = await tx
      .select({ id: cases.id, status: cases.status })
      .from(cases)
      .where(
        visible
          ? inArray(cases.agentId, visible.length ? visible : [""])
          : undefined,
      );
    return new Map(rows.map((r) => [r.id, r.status]));
  });

export const poke = (f: Fixture) => pokeSync(testEnv(), f.org);

// Runs the organization's sync alarm now: the backstop for lost pokes.
export const alarm = (f: Fixture) =>
  runDurableObjectAlarm(orgSync(testEnv(), f.org));

// A browser tab: the protocol client over a real WebSocket to the route, with
// its rows in a Map per entity (`rows` holds cases). `drop` decides which
// server frames get lost. Without `entities` it keeps cases only, as clients
// before agents and the inbox were synced.
export class Tab {
  rows = new Map<string, SyncCase>();
  agents = new Map<string, SyncAgent>();
  inbox = new Map<string, SyncInboxItem>();
  readyCount = 0;
  closed: { code: number; reason: string } | null = null;
  frames: ServerMessage[] = [];
  /** Change notices heard, in order. */
  notices: ChangeKind[] = [];
  drop: (message: ServerMessage) => boolean = () => false;
  /** Hellos sent, as the client wrote them. */
  sent: ClientMessage[] = [];
  /** What goes on the wire instead: a client of an older protocol. */
  outgoing: (message: ClientMessage) => ClientMessage = (message) => message;
  sync: SyncClient;
  ws: WebSocket | null = null;

  constructor(
    readonly who: Client,
    readonly org: string,
    entities?: readonly SyncEntity[],
  ) {
    this.sync = new SyncClient(
      {
        apply: (upserts, deletes, reset) => {
          if (reset) {
            this.rows.clear();
            this.agents.clear();
            this.inbox.clear();
          }
          for (const row of upserts)
            if (row.entity === "case") this.rows.set(row.id, row.data);
            else if (row.entity === "agent") this.agents.set(row.id, row.data);
            else this.inbox.set(row.id, row.data);
          for (const row of deletes)
            if (row.entity === "case") this.rows.delete(row.id);
            else if (row.entity === "agent") this.agents.delete(row.id);
            else this.inbox.delete(row.id);
        },
        ready: () => {
          this.readyCount += 1;
        },
        changed: (kinds) => {
          this.notices.push(...kinds);
        },
      },
      (message: ClientMessage) => {
        this.sent.push(message);
        this.ws?.send(JSON.stringify(this.outgoing(message)));
      },
      entities,
    );
  }

  async connect() {
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request(`${testEnv().APP_URL}/v1/orgs/${this.org}/sync`, {
        headers: { upgrade: "websocket", cookie: this.who.cookie },
      }),
      testEnv(),
      ctx,
    );
    await waitOnExecutionContext(ctx);
    const ws = response.webSocket;
    if (!ws) return response.status;
    ws.accept();
    this.closed = null;
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data as string) as ServerMessage;
      this.frames.push(message);
      if (this.drop(message)) return;
      this.sync.receive(message);
    });
    ws.addEventListener("close", (event) => {
      this.closed = { code: event.code, reason: event.reason };
    });
    this.ws = ws;
    const before = this.readyCount;
    this.sync.open();
    await waitFor(
      () => this.readyCount > before || this.closed !== null,
      "ready",
    );
    return 101;
  }

  disconnect() {
    this.ws?.close(1000, "bye");
    this.ws = null;
  }

  statuses() {
    return new Map([...this.rows].map(([id, c]) => [id, c.status]));
  }
}
