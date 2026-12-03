// Case sandboxes (spec 3): one Linux container per case, started on the
// agent's first sandbox call and destroyed when the case closes. A sandbox is
// a Durable Object named like its case runtime, "<org>:<agent>:<case>", in the
// class for its size; each class starts one Cloudflare instance type. The
// image is a platform preset from the Worker's images map, never anything a
// case supplies. Every HTTP and HTTPS request the container makes goes through
// the Outbound entrypoint with the deployment's network rules, the same
// gateway agent code uses; nothing else leaves it.
//
// The case's uploaded files are copied in read-only at /workspace/files on
// the first call after each start (PRE-211). Files go through the Sandbox
// SDK's Files, which runs the image's sandbox-shim. Everything else in
// /workspace is saved to BUNDLES under the organization's prefix by the
// Sandbox SDK's DirectoryBackup after each command or write that changed it,
// and restored at the next start, so it outlives the container; it is kept
// until the case or the organization is deleted. The container's awake time is reported through SandboxMeter
// (@preprocess/sandbox) to the API, which times and bills it.

import {
  DirectoryBackup,
  Files,
  SandboxBackupError,
  type DirectoryBackupGatewayBinding,
  type DirectoryBackupRecord,
} from "@cloudflare/sandbox";
import { initLogs, wideEvent } from "@preprocess/logs";
import {
  CHECK_MS,
  SandboxMeter,
  type SandboxEvent,
  type SandboxOwner,
} from "@preprocess/sandbox";
import {
  SANDBOX_IDLE_MINUTES,
  type SandboxManifest,
  type SandboxPreset,
  type SandboxSize,
} from "@preprocess/sdk/protocol";
import { DurableObject } from "cloudflare:workers";

import { FILES_DIR, tarStream } from "./case-files.ts";
import type { DeploymentRef, Env, NetworkRules } from "./env.ts";
import {
  LAYER_BUILD_SECONDS,
  LAYER_INSTANCE,
  LAYER_LOG_CHARS,
  layerBuilderName,
  layerKey,
  ownsLayer,
  parseLayerSizes,
  type Layer,
  type LayerJob,
  type LayerResult,
  type QueuedLayer,
} from "./layers.ts";
import type { OutboundProps } from "./outbound.ts";

// Each size's Cloudflare instance type (PRE-87; developers.cloudflare.com/
// containers/pricing, 2026-11-26).
export const SANDBOX_INSTANCE = {
  small: "standard-1",
  medium: "standard-2",
  large: "standard-4",
} as const satisfies Record<SandboxSize, string>;

// Each preset's key in ctx.container.images: the Container ids in
// infra/alchemy.run.ts.
export const SANDBOX_IMAGE = {
  standard: "SandboxStandard",
  node: "SandboxNode",
  python: "SandboxPython",
  "python-data": "SandboxPythonData",
} as const satisfies Record<SandboxPreset, string>;

export const SANDBOX_BINDING = {
  small: "SANDBOX_SMALL",
  medium: "SANDBOX_MEDIUM",
  large: "SANDBOX_LARGE",
} as const satisfies Record<SandboxSize, string>;

export const WORKSPACE = "/workspace";
const USER = "sandbox";
const UID = "1000:1000";
const CA = "/etc/cloudflare/certs/cloudflare-containers-ca.crt";
const BUNDLE = "/etc/ssl/certs/ca-certificates.crt";
const COPY = "/opt/preprocess/files/copy.sh";
const BACKUP = "workspace:backup";
// Root-owned, outside /workspace: when /workspace was last saved.
const SAVED = "/.workspace-saved";
// Prints the directory that holds /workspace's changes, readied for a backup.
const GATHER = "/opt/preprocess/layer/save.sh";
// Where a save of a layered /workspace's own changes is restored, for
// mount.sh to put under the overlay.
const RESTORED = "/.preprocess/restore/workspace";

// exec() passes no image environment but PATH, so every process gets these.
const PROCESS_ENV = {
  HOME: WORKSPACE,
  LANG: "C.UTF-8",
  SSL_CERT_FILE: BUNDLE,
  REQUESTS_CA_BUNDLE: BUNDLE,
  PIP_CERT: BUNDLE,
  NODE_EXTRA_CA_CERTS: CA,
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  DEBIAN_FRONTEND: "noninteractive",
};

// The longest timeout a command can ask for: setTimeout's, as in Pi's bash tool.
export const TIMEOUT_MAX_SECONDS = Math.floor(2_147_483_647 / 1000);

export type SandboxConfig = {
  organizationId: string;
  agentId: string;
  deploymentId: string;
  caseId: string;
  network: NetworkRules;
  sandbox: SandboxManifest;
  // The case's uploaded files and their paths under /workspace/files.
  files: { id: string; path: string }[];
};

export type ExecResult = {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut?: true;
  truncated?: true;
};

// The end of a stream within the tool's output window, which the harness
// gives a tool that keeps the end of its output; all of it without one.
const end = (bytes: ArrayBuffer, maxBytes: number | undefined) =>
  maxBytes !== undefined && bytes.byteLength > maxBytes
    ? { text: decoder.decode(bytes.slice(-maxBytes)), cut: true }
    : { text: decoder.decode(bytes), cut: false };

const decoder = new TextDecoder();

// What every process gets: the platform's variables, then the setup's.
const processEnv = (sandbox: SandboxManifest) => ({
  ...PROCESS_ENV,
  ...sandbox.setup?.env,
});

// exec() needs the instance up, and start() returns before it is.
const execWhenUp = async (
  container: Container,
  cmd: string[],
  options: ContainerExecOptions,
) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await container.exec(cmd, options);
    } catch (error) {
      if (attempt >= 60 || !container.running) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
};

const textStream = (text: string) =>
  new Response(text).body as ReadableStream<Uint8Array>;

export const sandboxName = (c: {
  organizationId: string;
  agentId: string;
  caseId: string;
}) => `${c.organizationId}:${c.agentId}:${c.caseId}`;

// The case whose /workspace a sandbox keeps.
type CaseRef = { organizationId: string; agentId: string; caseId: string };

// A case sandbox's idle time: when a sandbox call last ended, and how long
// it may sit after one before it saves /workspace and sleeps.
type Idle = { case: CaseRef; ms: number; at: number };

// Where a case's saved /workspace lives in BUNDLES.
const workspacePrefix = (c: CaseRef) =>
  `${c.organizationId}/workspaces/${c.agentId}/${c.caseId}/`;

type Exports = {
  Outbound(options: { props: OutboundProps }): Fetcher;
  DirectoryBackupGateway: DirectoryBackupGatewayBinding;
};

export abstract class CaseSandbox extends DurableObject<Env> {
  protected abstract readonly size: SandboxSize;
  private readonly meter: SandboxMeter;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.meter = new SandboxMeter(ctx, env.PLATFORM);
    // An evicted object that comes back to a running container watches it
    // again and sets its inactivity timeout again, which a restart drops; the
    // heartbeat alarm covers a stop nobody saw.
    const container = ctx.container;
    if (container?.running) {
      void ctx.blockConcurrencyWhile(async () => {
        const idle = await ctx.storage.get<Idle>("sandbox:idle");
        if (idle) await container.setInactivityTimeout(idle.ms);
      });
      this.watch();
    }
  }

  private container() {
    const container = this.ctx.container;
    if (!container)
      throw new Error(
        "Sandboxes are not available here: this runtime has no container binding.",
      );
    return container;
  }

  private backups(config: CaseRef) {
    return new DirectoryBackup(
      this.container(),
      (this.ctx.exports as unknown as Exports).DirectoryBackupGateway,
      { binding: "BUNDLES", prefix: workspacePrefix(config) },
    );
  }

  // Saves /workspace after a command or write that changed something in it,
  // which is anything newer than SAVED, touched as each save starts. One save
  // runs at a time; calls during it ask for one more check when it finishes.
  // The case's files are left out, since they are copied in at every start.
  // Under a custom environment only the case's own changes are saved (its
  // overlay's upper dir, gathered by save.sh): the image and the layer
  // provide the rest.
  private saving: Promise<void> | null = null;
  private saveAgain = false;

  private save(config: CaseRef) {
    if (this.saving) return void (this.saveAgain = true);
    const container = this.container();
    const backups = this.backups(config);
    const run = async () => {
      do {
        this.saveAgain = false;
        const changed = await container.exec([
          "sh",
          "-c",
          `[ ! -e ${SAVED} ] || [ -n "$(find ${WORKSPACE} -path ${FILES_DIR} -prune -o -newer ${SAVED} -print -quit)" ]`,
        ]);
        if ((await changed.output()).exitCode !== 0) continue;
        await (await container.exec(["touch", SAVED])).output();
        const previous =
          await this.ctx.storage.get<DirectoryBackupRecord>(BACKUP);
        let record: DirectoryBackupRecord;
        try {
          const gathered = await (
            await container.exec([GATHER, "workspace"])
          ).output();
          if (gathered.exitCode !== 0)
            throw new Error(
              `the sandbox's changes were not gathered: ${decoder.decode(gathered.stderr)}`,
            );
          const dir = decoder.decode(gathered.stdout).trim();
          record = await backups.backup({
            dir,
            exclude: [`/${FILES_DIR.slice(WORKSPACE.length + 1)}/`],
          });
          if (dir !== WORKSPACE)
            await (await container.exec(["rm", "-rf", dir])).output();
        } catch (error) {
          await (await container.exec(["rm", "-f", SAVED])).output();
          throw error;
        }
        await this.ctx.storage.put(BACKUP, record);
        if (previous) await backups.delete(previous);
        await this.env.PLATFORM?.workspaceSaved({
          organizationId: config.organizationId,
          agentId: config.agentId,
          caseId: config.caseId,
          bytes: record.size,
        }).catch((error: unknown) =>
          console.error("the sandbox's saved size was not recorded", error),
        );
      } while (this.saveAgain);
    };
    this.saving = run()
      .catch((error: unknown) =>
        console.error("the sandbox's files were not saved", error),
      )
      .finally(() => {
        this.saving = null;
      });
    this.ctx.waitUntil(this.saving);
  }

  // Puts the last saved /workspace back in a container that just started,
  // then marks it saved. A save of a layered /workspace's own changes goes
  // where mount.sh lays it under the overlay; a save of the whole directory
  // replaces the image's. A save that is gone leaves /workspace as the image
  // has it.
  private async restore(container: Container, config: SandboxConfig) {
    const saved = await this.ctx.storage.get<DirectoryBackupRecord>(BACKUP);
    if (saved) {
      const dir = saved.dir === WORKSPACE ? WORKSPACE : RESTORED;
      await (
        await execWhenUp(
          container,
          ["mkdir", "-p", dir.slice(0, dir.lastIndexOf("/"))],
          {},
        )
      ).output();
      try {
        await this.backups(config).restore(saved, { dir });
      } catch (error) {
        if (
          !SandboxBackupError.is(error) ||
          error.code !== "BACKUP_NOT_FOUND"
        ) {
          await this.destroy();
          throw new Error(
            `the sandbox's files were not restored: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        await this.ctx.storage.delete(BACKUP);
      }
    }
    await (await execWhenUp(container, ["touch", SAVED], {})).output();
  }

  private watch() {
    const container = this.container();
    this.ctx.waitUntil(
      container.monitor().then(
        () => this.stopped("sleep"),
        () => this.stopped("crash"),
      ),
    );
  }

  // Set while destroy() runs: destroying the container also settles
  // monitor(), and that stop is the destroy, not a crash. Each stop closes the
  // interval at the moment it was seen.
  private destroying = false;

  private async stopped(type: "sleep" | "crash") {
    if (this.destroying) return;
    await this.ctx.storage.delete("sandbox:idle");
    const at = new Date();
    const owner = await this.ctx.storage.get<SandboxOwner>("sandbox:open");
    await this.meter.end(type, at);
    if (owner) this.log(owner, "sandbox.stop", at, type);
  }

  // The container's start and stop as this object saw them, in the case's run
  // log beside the interval the API timed, and how long a custom environment
  // took to mount; the staging smoke test reads both.
  private log(
    owner: SandboxOwner,
    kind: "sandbox.start" | "sandbox.stop" | "sandbox.mount",
    at: Date,
    reason: string,
    fields: {
      mountMs?: number;
      layerBytes?: number;
      mountMode?: string;
      mountLog?: string;
    } = {},
  ) {
    initLogs(
      "runtime",
      (records) =>
        this.env.PLATFORM ? this.env.PLATFORM.logs(records) : Promise.resolve(),
      this.env,
    );
    const log = wideEvent(
      kind,
      {
        organizationId: owner.organizationId,
        ...(owner.agent && { agentId: owner.agent }),
        ...(owner.caseId && { caseId: owner.caseId }),
      },
      (promise) => this.ctx.waitUntil(promise),
    );
    log.set({
      message:
        kind === "sandbox.start"
          ? `Sandbox ${reason === "wake" ? "woke" : "started"} (${this.size})`
          : kind === "sandbox.stop"
            ? `Sandbox stopped (${reason})`
            : `Custom environment mounted in ${fields.mountMs ?? 0} ms`,
      size: this.size,
      reason,
      containerAt: at.toISOString(),
      ...fields,
    });
    log.emit();
  }

  // Starts or wakes the container when it is not running, and returns what
  // installing the agent's packages printed when that failed.
  private async ensure(config: SandboxConfig): Promise<string | null> {
    if (config.sandbox.size !== this.size)
      throw new Error(
        `a ${config.sandbox.size} sandbox asked a ${this.size} one`,
      );
    const container = this.container();
    if (container.running) return null;
    const image = container.images[SANDBOX_IMAGE[config.sandbox.preset]];
    if (!image)
      throw new Error(`no image for the ${config.sandbox.preset} preset`);
    const layer = config.sandbox.setup
      ? await this.layerFor(config, image)
      : null;
    const outbound = (this.ctx.exports as unknown as Exports).Outbound({
      props: { organizationId: config.organizationId, network: config.network },
    });
    const woken =
      (await this.ctx.storage.get<number>("sandbox:seq")) !== undefined;
    let startedAt = new Date();
    try {
      // Before the catch-all, which takes every host registered after it.
      await this.backups(config).intercept();
      await container.interceptAllOutboundHttp(outbound);
      await container.interceptOutboundHttps("*", outbound);
      startedAt = new Date();
      container.start({
        image,
        instance: SANDBOX_INSTANCE[this.size],
        enableInternet: false,
        entrypoint: ["sleep", "infinity"],
        labels: {
          org: config.organizationId,
          agent: config.agentId,
          case: config.caseId,
          kind: "sandbox",
          size: this.size,
        },
      });
    } catch (error) {
      if (container.running) await container.destroy();
      throw error;
    }
    // The interval opens when the container was asked to start, the same
    // instant the run log records as its start.
    const owner = {
      organizationId: config.organizationId,
      agent: config.agentId,
      caseId: config.caseId,
    };
    await this.meter.begin(
      owner,
      "case",
      this.size,
      woken ? "wake" : "start",
      startedAt,
    );
    await this.ctx.storage.put<Idle>("sandbox:idle", {
      case: {
        organizationId: config.organizationId,
        agentId: config.agentId,
        caseId: config.caseId,
      },
      ms: config.sandbox.idleTimeoutMinutes * 60_000,
      at: Date.now(),
    });
    // A started container's disk is new: no case file is in it yet.
    await this.ctx.storage.delete("files:copied");
    this.log(owner, "sandbox.start", startedAt, woken ? "wake" : "start");
    this.watch();
    try {
      // The backstop for the alarm's idle check: it stops the container once
      // this object has left memory.
      await container.setInactivityTimeout(
        config.sandbox.idleTimeoutMinutes * 60_000,
      );
    } catch (error) {
      await this.destroy();
      throw error;
    }
    // Before the layer mounts over /workspace, which takes in what it
    // restored.
    await this.restore(container, config);
    if (layer) {
      const mounting = Date.now();
      const printed = await this.mount(container, layer);
      this.log(owner, "sandbox.mount", new Date(), "mount", {
        mountMs: Date.now() - mounting,
        layerBytes: layer.bytes,
        mountMode: /^MOUNT=(\w+)$/m.exec(printed)?.[1] ?? "unknown",
        mountLog: printed.slice(-LAYER_LOG_CHARS),
      });
    }
    return this.install(container, config.sandbox);
  }

  // The deployment's custom environment for this image: the one its row
  // names, or, when that was built on an older preset image or collected,
  // built now and recorded on the row before the first command runs.
  private async layerFor(config: SandboxConfig, image: string): Promise<Layer> {
    const platform = this.env.PLATFORM;
    if (!platform) throw new Error("custom environments need the platform");
    const deployment: DeploymentRef = {
      organizationId: config.organizationId,
      agentId: config.agentId,
      deploymentId: config.deploymentId,
    };
    const named = await platform.sandboxLayer(deployment);
    if (
      named &&
      named.image === image &&
      ownsLayer(config.organizationId, named.key) &&
      (await this.env.BUNDLES.head(named.key))
    )
      return named;
    const job: LayerJob = {
      organizationId: config.organizationId,
      agentId: config.agentId,
      preset: config.sandbox.preset,
      setup: config.sandbox.setup!,
      network: config.network,
    };
    const result = await this.env.SANDBOX_LARGE.getByName(
      await layerBuilderName(job),
    ).buildLayer(job);
    const recorded = await platform.sandboxLayerBuilt({ deployment, result });
    if ("error" in recorded)
      throw new Error(
        `the custom environment is not available: ${recorded.error}`,
      );
    if ("error" in result) throw new Error(result.error);
    return result;
  }

  // Streams the layer from R2 into mount.sh, which mounts it over the preset;
  // no command runs before it is in place. Returns what mount.sh printed.
  private async mount(container: Container, layer: Layer): Promise<string> {
    const object = await this.env.BUNDLES.get(layer.key);
    if (!object) throw new Error("the custom environment's layer is missing");
    const process = await execWhenUp(
      container,
      ["/opt/preprocess/layer/mount.sh"],
      { stdin: object.body, stderr: "combined" },
    );
    const output = await process.output();
    const printed = decoder.decode(output.stdout);
    if (output.exitCode === 0) return printed;
    await this.destroy();
    throw new Error(`the custom environment did not mount: ${printed}`);
  }

  // A deploy's build (spec 3): queued here and run on the alarm, which
  // reports the result for every deployment waiting on it.
  async queueLayer(queued: QueuedLayer) {
    const current = await this.ctx.storage.get<QueuedLayer>("layer:queued");
    const waiting = [...(current?.waiting ?? []), ...queued.waiting].filter(
      (d, i, all) =>
        all.findIndex((o) => o.deploymentId === d.deploymentId) === i,
    );
    await this.ctx.storage.put("layer:queued", { job: queued.job, waiting });
    await this.ctx.storage.setAlarm(Date.now());
  }

  private building: Promise<LayerResult> | undefined;

  // Builds the layer for a setup, or finds it already built. Callers at the
  // same time share one build.
  buildLayer(job: LayerJob): Promise<LayerResult> {
    this.building ??= this.runBuild(job).finally(() => {
      this.building = undefined;
    });
    return this.building;
  }

  private async runBuild(job: LayerJob): Promise<LayerResult> {
    const container = this.container();
    const image = container.images[SANDBOX_IMAGE[job.preset]];
    if (!image) return { error: `no image for the ${job.preset} preset` };
    const key = await layerKey(job.organizationId, image, job.setup);
    const found = await this.env.BUNDLES.head(key);
    if (found)
      return {
        key,
        image,
        bytes: found.size,
        unpackedBytes: Number(
          found.customMetadata?.unpackedBytes ?? found.size,
        ),
      };
    if (container.running) await container.destroy();
    const outbound = (this.ctx.exports as unknown as Exports).Outbound({
      props: { organizationId: job.organizationId, network: job.network },
    });
    await container.interceptAllOutboundHttp(outbound);
    await container.interceptOutboundHttps("*", outbound);
    container.start({
      image,
      instance: LAYER_INSTANCE,
      enableInternet: false,
      entrypoint: ["sleep", "infinity"],
      labels: { org: job.organizationId, agent: job.agentId, kind: "layer" },
    });
    await container.setInactivityTimeout(LAYER_BUILD_SECONDS * 1000);
    await this.meter.begin(
      { organizationId: job.organizationId, agent: job.agentId },
      "build",
      LAYER_INSTANCE,
    );
    // The alarm that would heartbeat is busy running this build.
    const heartbeat = setInterval(() => {
      void this.meter.check(true);
    }, CHECK_MS);
    try {
      const process = await execWhenUp(
        container,
        ["/opt/preprocess/layer/build.sh"],
        {
          stdin: textStream(JSON.stringify(job.setup)),
          stderr: "combined",
          cwd: WORKSPACE,
          env: PROCESS_ENV,
        },
      );
      const timer = setTimeout(
        () => process.kill(9),
        LAYER_BUILD_SECONDS * 1000,
      );
      const output = await process.output().finally(() => clearTimeout(timer));
      const text = decoder.decode(output.stdout);
      const log = text.slice(-LAYER_LOG_CHARS);
      const sizes = parseLayerSizes(text);
      if (output.exitCode !== 0 || !sizes)
        return {
          error:
            output.exitCode === 137
              ? `the setup ran past ${LAYER_BUILD_SECONDS / 60} minutes`
              : "a setup step failed",
          log,
        };
      const cat = await container.exec(["cat", "/.preprocess/layer.sqfs"], {
        stderr: "ignore",
      });
      const { readable, writable } = new FixedLengthStream(sizes.bytes);
      const [, put] = await Promise.all([
        cat.stdout!.pipeTo(writable),
        this.env.BUNDLES.put(key, readable, {
          customMetadata: {
            image,
            unpackedBytes: String(sizes.unpackedBytes),
          },
        }),
      ]);
      if (!put) return { error: "the layer could not be stored", log };
      return { key, image, ...sizes };
    } finally {
      clearInterval(heartbeat);
      if (container.running) await container.destroy();
      await this.meter.end("destroy");
    }
  }

  // Trusts the outbound gateway's certificate, then installs the agent's
  // packages over the preset. Names were checked at deploy and go as argv.
  private async install(container: Container, sandbox: SandboxManifest) {
    const steps: { cmd: string[]; user?: string; cwd?: string }[] = [
      { cmd: ["sh", "-c", `cat ${CA} >> ${BUNDLE}`] },
    ];
    const { apt, pip, npm } = sandbox.packages;
    if (apt.length)
      steps.push(
        { cmd: ["apt-get", "update", "-qq"] },
        {
          cmd: [
            "apt-get",
            "install",
            "-y",
            "-qq",
            "--no-install-recommends",
            ...apt,
          ],
        },
      );
    if (pip.length)
      steps.push({
        cmd: ["pip", "install", "--quiet", "--no-input", ...pip],
        user: USER,
      });
    if (npm.length)
      steps.push({
        cmd: ["npm", "install", "--no-audit", "--no-fund", "--silent", ...npm],
        user: USER,
        cwd: WORKSPACE,
      });
    for (const step of steps) {
      const process = await container.exec(step.cmd, {
        env: processEnv(sandbox),
        stderr: "combined",
        ...(step.user && { user: step.user }),
        ...(step.cwd && { cwd: step.cwd }),
      });
      const output = await process.output();
      if (output.exitCode !== 0)
        return `${step.cmd.join(" ")} exited ${output.exitCode}:\n${decoder.decode(output.stdout)}`;
    }
    return null;
  }

  // Copies in the case's files this container does not have yet (PRE-211):
  // all of them after a start or wake, and those added to the case since.
  // They go in as one tar through one copy.sh run, which makes each one
  // read-only, from one API read that starts while the container boots. A
  // file no longer in the case is left out. Calls at the same time copy one
  // after another.
  private copying: Promise<void> = Promise.resolve();

  private copyFiles(config: SandboxConfig) {
    const run = this.copying.then(() => this.copyMissing(config));
    this.copying = run.catch(() => {});
    return run;
  }

  private async copyMissing(config: SandboxConfig) {
    const copied = new Set(
      (await this.ctx.storage.get<string[]>("files:copied")) ?? [],
    );
    const missing = config.files.filter((f) => !copied.has(f.id));
    if (missing.length === 0) return;
    const platform = this.env.PLATFORM;
    if (!platform) throw new Error("case files need the platform");
    const found = await platform.caseFiles({
      organizationId: config.organizationId,
      caseId: config.caseId,
      fileIds: missing.map((f) => f.id),
    });
    if (found.files.length === 0) return void (await found.body.cancel());
    const paths = new Map(missing.map((f) => [f.id, f.path]));
    const stdin = tarStream(
      found.files.map((f) => ({
        name: paths.get(f.id)!.slice(FILES_DIR.length + 1),
        size: f.size,
      })),
      found.body,
    );
    const process = await execWhenUp(this.container(), [COPY], {
      stdin,
      stderr: "combined",
    }).catch(async (error: unknown) => {
      await stdin.cancel(error).catch(() => {});
      throw error;
    });
    const output = await process.output();
    if (output.exitCode !== 0)
      throw new Error(
        `The case's files were not copied in: ${decoder.decode(output.stdout)}`,
      );
    for (const f of found.files) copied.add(f.id);
    await this.ctx.storage.put("files:copied", [...copied]);
  }

  // Runs a command with no timeout unless it asks for one, like Pi's bash
  // tool. Each stream comes back whole, or its end within maxBytes.
  async exec(
    config: SandboxConfig,
    input: { command: string; cwd?: string; timeoutSeconds?: number },
    maxBytes?: number,
  ): Promise<ExecResult & { installFailed?: string }> {
    return this.using(async () => {
      const installFailed = await this.ensure(config);
      await this.copyFiles(config);
      const container = this.container();
      const process = await container.exec(["bash", "-lc", input.command], {
        env: processEnv(config.sandbox),
        user: USER,
        cwd: input.cwd ?? WORKSPACE,
      });
      const killed = { timedOut: false };
      const timer =
        input.timeoutSeconds === undefined
          ? undefined
          : setTimeout(() => {
              killed.timedOut = true;
              process.kill(9);
            }, input.timeoutSeconds * 1000);
      try {
        const output = await process.output();
        const { timedOut } = killed;
        const stdout = end(output.stdout, maxBytes);
        const stderr = end(output.stderr, maxBytes);
        return {
          stdout: stdout.text,
          stderr: stderr.text,
          exitCode: timedOut ? null : output.exitCode,
          ...(timedOut && { timedOut: true as const }),
          ...((stdout.cut || stderr.cut) && { truncated: true as const }),
          ...(installFailed !== null && { installFailed }),
        };
      } finally {
        clearTimeout(timer);
        this.save(config);
      }
    });
  }

  async readFile(config: SandboxConfig, path: string) {
    return this.using(async () => {
      await this.ensure(config);
      await this.copyFiles(config);
      const response = await new Files(this.container()).readFile(path, {
        cwd: WORKSPACE,
        user: UID,
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { bytes: bytes.byteLength, content: decoder.decode(bytes) };
    });
  }

  async writeFile(config: SandboxConfig, path: string, content: string) {
    return this.using(async () => {
      await this.ensure(config);
      await this.copyFiles(config);
      await new Files(this.container()).writeFile(path, content, {
        cwd: WORKSPACE,
        user: UID,
      });
      this.save(config);
      return { bytes: new TextEncoder().encode(content).byteLength };
    });
  }

  // The case closed: the sandbox stops for good. The saved /workspace stays
  // for the case's next run. Without the case, as when a start failed,
  // nothing new is saved.
  async destroy(closed?: CaseRef) {
    return this.stop("destroy", closed);
  }

  // Sandbox calls running now. A call in progress keeps this object in
  // memory, so the count needs no storage.
  private busy = 0;
  // The container's destroy while it runs: a call that comes in then waits
  // for it, and starts a new container.
  private stopping: Promise<void> | null = null;

  // One sandbox call: the sandbox does not sleep while it runs, and its idle
  // time starts again when it ends.
  private async using<T>(run: () => Promise<T>): Promise<T> {
    this.busy++;
    try {
      await this.stopping;
      return await run();
    } finally {
      this.busy--;
      const idle = await this.ctx.storage.get<Idle>("sandbox:idle");
      if (idle)
        await this.ctx.storage.put<Idle>("sandbox:idle", {
          ...idle,
          at: Date.now(),
        });
    }
  }

  // Stops the container to sleep or for good. With the case, /workspace is
  // saved once more first, for what changed since the last save (a
  // background job's output), and the container goes once that save is
  // done; its interval closes now. A call that came in during the save keeps
  // a sleeping sandbox awake.
  private async stop(type: "sleep" | "destroy", closed?: CaseRef) {
    if (closed && this.ctx.container?.running) this.save(closed);
    await this.saving;
    if (type === "sleep" && this.busy) return;
    await this.ctx.storage.delete("sandbox:idle");
    if (!this.ctx.container?.running) return this.meter.end("crash");
    const owner = await this.ctx.storage.get<SandboxOwner>("sandbox:open");
    this.destroying = true;
    try {
      await (this.stopping = this.ctx.container.destroy());
      const at = new Date();
      await this.meter.end(type, at);
      if (owner) this.log(owner, "sandbox.stop", at, type);
    } finally {
      this.destroying = false;
      this.stopping = null;
    }
  }

  // The case was deleted: the container and every save of its /workspace go.
  async forget(c: CaseRef) {
    await this.destroy();
    await this.ctx.storage.delete(BACKUP);
    const prefix = workspacePrefix(c);
    for (let cursor: string | undefined; ;) {
      const page = await this.env.BUNDLES.list({
        prefix,
        ...(cursor && { cursor }),
      });
      if (page.objects.length)
        await this.env.BUNDLES.delete(page.objects.map((o) => o.key));
      if (!page.truncated) return;
      cursor = page.cursor;
    }
  }

  // Every check: a case sandbox idle for its idle time, with no call
  // running, saves /workspace and sleeps (Cloudflare's alarm-enforced idle
  // stop: the inactivity timeout cannot start while this object is in
  // memory, and gives no time to save when it fires). Then the meter
  // heartbeats, or closes a container found gone at its last heartbeat.
  override async alarm() {
    const queued = await this.ctx.storage.get<QueuedLayer>("layer:queued");
    if (queued) {
      const result = await this.buildLayer(queued.job).catch(
        (error: unknown): LayerResult => ({ error: String(error) }),
      );
      // Deploys that queued while it ran share the result.
      const waiting =
        (await this.ctx.storage.get<QueuedLayer>("layer:queued"))?.waiting ??
        queued.waiting;
      await this.ctx.storage.delete("layer:queued");
      for (const deployment of waiting)
        await this.env.PLATFORM?.sandboxLayerBuilt({ deployment, result });
      return;
    }
    let idle = await this.ctx.storage.get<Idle>("sandbox:idle");
    // A case container started before idle sleep shipped has no record, nor
    // its agent's idle minutes: its idle time starts now, at the default.
    const open = idle
      ? undefined
      : await this.ctx.storage.get<Omit<SandboxEvent, "type" | "at">>(
          "sandbox:open",
        );
    if (open?.kind === "case" && open.agent && open.caseId) {
      idle = {
        case: {
          organizationId: open.organizationId,
          agentId: open.agent,
          caseId: open.caseId,
        },
        ms: SANDBOX_IDLE_MINUTES.default * 60_000,
        at: Date.now(),
      };
      await this.ctx.storage.put<Idle>("sandbox:idle", idle);
    }
    if (idle && !this.busy && Date.now() - idle.at >= idle.ms)
      await this.stop("sleep", idle.case);
    await this.meter.check(this.ctx.container?.running ?? false);
  }
}

export class SandboxSmall extends CaseSandbox {
  protected readonly size = "small";
}

export class SandboxMedium extends CaseSandbox {
  protected readonly size = "medium";
}

export class SandboxLarge extends CaseSandbox {
  protected readonly size = "large";
}
