// Push builds (docs/design/08-github-app.md). A push to a linked repository
// queues one build per link; a BuildQueue per organization, agent and branch
// runs them one at a time, and a newer push replaces a queued build and
// stops a running one. A build mints a token for the one repository,
// fetches the commit's tarball with it, revokes it, and hands only the
// tarball to the sandbox builder. Its bundle deploys through deploy(), the
// path `preprocess deploy` takes.

import { DurableObject } from "cloudflare:workers";
import { orgId, withOrg } from "@preprocess/db/client";
import { agents } from "@preprocess/db/schema/access";
import {
  githubBuilds,
  githubInstallations,
  githubLinks,
  githubRepositories,
} from "@preprocess/db/schema/github";
import { eq } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";

import type { BuildResult, Env } from "./env.ts";
import { commitArchive, withRepositoryToken } from "./github.ts";
import { pokeSync } from "./sync/publish.ts";

export type BuildRef = { organizationId: string; buildId: string };

const LOG_LIMIT = 64 * 1024;
const DEFAULT_TIMEOUT_SECONDS = 600;

export const queueName = (
  organizationId: string,
  agent: string,
  branch: string,
) => `${organizationId}:${agent}:${branch}`;

const finish = async (
  env: Env,
  ref: BuildRef,
  fields: Partial<typeof githubBuilds.$inferInsert>,
) => {
  await withOrg(env, orgId(ref.organizationId), (tx) =>
    tx
      .update(githubBuilds)
      .set({ ...fields, finishedAt: new Date() })
      .where(eq(githubBuilds.id, ref.buildId)),
  );
  await announce(env, ref);
};

// The build's agent's deployments page shows its status (change notices,
// design doc 11). An agent's first build has no agent until it deploys.
const announce = async (env: Env, ref: BuildRef) => {
  const [agent] = await withOrg(env, orgId(ref.organizationId), (tx) =>
    tx
      .select({ id: agents.id })
      .from(githubBuilds)
      .innerJoin(agents, eq(agents.slug, githubBuilds.agentSlug))
      .where(eq(githubBuilds.id, ref.buildId)),
  );
  if (agent)
    await pokeSync(env, ref.organizationId, [
      `deployments:${agent.id}`,
      `agents:${agent.id}`,
    ]);
};

// A push build that ended without a deployment, after its row says so.
const buildFailed = async (
  env: Env,
  ref: BuildRef,
  failure: "build_failed" | "build_timed_out" | "rejected",
) => {
  const { trackEvent } = await import("./analytics.ts");
  return trackEvent(env, "deployment_failed", ref.organizationId, null, {
    agent_id: null,
    deployment_id: null,
    source: "github",
    failure,
  });
};

type Outcome =
  BuildResult | { status: "superseded" | "timed_out"; log: string };

const runBuild = async (env: Env, ref: BuildRef, signal: AbortSignal) => {
  const job = await withOrg(env, orgId(ref.organizationId), async (tx) => {
    const [row] = await tx
      .select({
        build: githubBuilds,
        link: githubLinks,
        repository: githubRepositories,
        installation: githubInstallations,
      })
      .from(githubBuilds)
      .innerJoin(githubLinks, eq(githubLinks.id, githubBuilds.linkId))
      .innerJoin(
        githubRepositories,
        eq(githubRepositories.id, githubLinks.repositoryId),
      )
      .innerJoin(
        githubInstallations,
        eq(githubInstallations.id, githubRepositories.installationId),
      )
      .where(eq(githubBuilds.id, ref.buildId));
    if (row?.build.status !== "queued") return null;
    await tx
      .update(githubBuilds)
      .set({ status: "running", startedAt: new Date() })
      .where(eq(githubBuilds.id, ref.buildId));
    return row;
  });
  if (!job) return;
  await announce(env, ref);
  const builder = env.BUILDER;
  const timeoutSeconds = Number(
    env.GITHUB_BUILD_TIMEOUT_SECONDS ?? DEFAULT_TIMEOUT_SECONDS,
  );

  let outcome: Outcome;
  try {
    if (!builder) throw new Error("no build sandbox is configured");
    if (job.installation.suspendedAt)
      throw new Error("the GitHub App installation is suspended");
    outcome = await withRepositoryToken(
      env,
      job.installation.installationId,
      job.repository.repositoryId,
      async (token) => {
        const archive = await commitArchive(
          env,
          token,
          job.repository.fullName,
          job.build.commit,
        );
        // The sandbox's own limit is timeoutSeconds; this one catches a
        // sandbox that never answers.
        const result = await new Promise<Outcome>((resolve, reject) => {
          const timer = setTimeout(
            () => resolve({ status: "timed_out", log: "" }),
            (timeoutSeconds + 30) * 1000,
          );
          signal.addEventListener("abort", () =>
            resolve({ status: "superseded", log: "" }),
          );
          builder
            .build({
              id: ref.buildId,
              archive,
              directory: job.link.directory,
              entry: job.link.entry,
              timeoutSeconds,
              owner: {
                organizationId: ref.organizationId,
                agent: job.link.agentSlug,
              },
            })
            .then(resolve, reject)
            .finally(() => clearTimeout(timer));
        });
        if (signal.aborted || result.status !== "succeeded")
          await builder.cancel(ref.buildId).catch(() => undefined);
        // Defence in depth: the sandbox never saw the token.
        return { ...result, log: result.log.replaceAll(token, "[redacted]") };
      },
    );
  } catch (error) {
    await finish(env, ref, {
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
    await buildFailed(env, ref, "build_failed");
    return;
  }

  const log = outcome.log.slice(-LOG_LIMIT);
  if (signal.aborted) outcome = { status: "superseded", log };
  if (outcome.status !== "succeeded") {
    await finish(env, ref, {
      status: outcome.status,
      log,
      error:
        outcome.status === "timed_out"
          ? `the build ran longer than ${timeoutSeconds} seconds`
          : outcome.status === "superseded"
            ? "a newer push replaced this build"
            : "the build failed; see its log",
    });
    if (outcome.status !== "superseded")
      await buildFailed(
        env,
        ref,
        outcome.status === "timed_out" ? "build_timed_out" : "build_failed",
      );
    return;
  }
  try {
    const { deploy } = await import("./deploy.ts");
    const deployment = await deploy(
      env,
      orgId(ref.organizationId),
      job.link.agentSlug,
      {
        bundle: outcome.bundle,
        git: { branch: job.build.branch, commit: job.build.commit },
        entry: [job.link.directory, job.link.entry]
          .flatMap((p) => p.split("/"))
          .filter((s) => s && s !== ".")
          .join("/"),
        source: "github",
      },
      { actorType: "platform", actorId: `github:${ref.buildId}` },
    );
    await finish(env, ref, {
      status: "succeeded",
      deploymentId: deployment.id,
      log,
    });
  } catch (error) {
    await finish(env, ref, {
      status: "failed",
      log,
      error:
        error instanceof HTTPException || error instanceof Error
          ? error.message
          : String(error),
    });
    await buildFailed(
      env,
      ref,
      error instanceof HTTPException && error.status < 500
        ? "rejected"
        : "build_failed",
    );
  }
};

// One per organization, agent and branch (queueName).
export class BuildQueue extends DurableObject<Env> {
  private running: { buildId: string; stop: AbortController } | undefined;

  async push(build: BuildRef) {
    const replaced = await this.ctx.storage.get<BuildRef>("next");
    await this.ctx.storage.put("next", build);
    if (this.running && this.running.buildId !== build.buildId)
      this.running.stop.abort();
    if (replaced)
      await finish(this.env, replaced, {
        status: "superseded",
        error: "a newer push replaced this build",
      });
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now());
  }

  // Deleting the organization (purge.ts): the queued build and any running.
  async wipe() {
    this.running?.stop.abort();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  override async alarm() {
    for (;;) {
      const next = await this.ctx.storage.get<BuildRef>("next");
      if (!next) return;
      await this.ctx.storage.delete("next");
      const stop = new AbortController();
      this.running = { buildId: next.buildId, stop };
      try {
        await runBuild(this.env, next, stop.signal);
      } finally {
        this.running = undefined;
      }
    }
  }
}
