import type { FileInfo } from "@earendil-works/pi-durable/env";

import { type RunOptions, type SandboxApi, SandboxError, type SandboxFile } from "./sandbox.ts";

export type MockE2BOptions = {
  /** Network round trip added to every call. */
  rttMs: number;
  /** Extra time a create takes to boot the sandbox. */
  bootMs: number;
  /** Extra time the first call after a pause takes to resume the sandbox. */
  resumeMs: number;
  /** Idle time after which a running sandbox pauses, as E2B's lifecycle onTimeout: "pause" does. */
  idlePauseMs: number;
  /** Every call fails, as during an E2B outage. */
  down: boolean;
};

type Box = {
  readonly caseId: string;
  state: "running" | "paused";
  lastUsed: number;
  readonly files: Map<string, { data: Uint8Array; mtimeMs: number }>;
  readonly dirs: Set<string>;
  readonly readOnly: Set<string>;
};

const sleep = (ms: number) => (ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** An in-memory E2B with the latency of the real one's round trips; nothing here runs a real shell. */
export class MockE2B implements SandboxApi {
  options: MockE2BOptions;
  readonly calls = new Map<string, number>();
  readonly boxes = new Map<string, Box>();
  resumes = 0;

  constructor(options: Partial<MockE2BOptions> = {}) {
    this.options = { rttMs: 0, bootMs: 0, resumeMs: 0, idlePauseMs: Number.POSITIVE_INFINITY, down: false, ...options };
  }

  get totalCalls(): number {
    let total = 0;
    for (const count of this.calls.values()) total += count;
    return total;
  }

  reset(options: Partial<MockE2BOptions> = {}): void {
    this.options = { rttMs: 0, bootMs: 0, resumeMs: 0, idlePauseMs: Number.POSITIVE_INFINITY, down: false, ...options };
    this.calls.clear();
    this.boxes.clear();
    this.resumes = 0;
  }

  pause(id: string): void {
    const box = this.boxes.get(id);
    if (box) box.state = "paused";
  }

  async #trip(method: string): Promise<void> {
    this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
    await sleep(this.options.rttMs);
    if (this.options.down) throw new SandboxError("unknown", `E2B unavailable (${method})`);
  }

  async #box(id: string): Promise<Box> {
    const box = this.boxes.get(id);
    if (!box) throw new SandboxError("not_found", `Sandbox ${id} not found`);
    if (box.state === "running" && Date.now() - box.lastUsed > this.options.idlePauseMs) box.state = "paused";
    if (box.state === "paused") {
      this.resumes++;
      await sleep(this.options.resumeMs);
      box.state = "running";
    }
    box.lastUsed = Date.now();
    return box;
  }

  #info(box: Box, path: string): FileInfo {
    const file = box.files.get(path);
    if (file) return { name: nameOf(path), path, kind: "file", size: file.data.length, mtimeMs: file.mtimeMs };
    if (box.dirs.has(path)) return { name: nameOf(path), path, kind: "directory", size: 0, mtimeMs: 0 };
    throw new SandboxError("not_found", `No such file or directory: ${path}`);
  }

  #writable(box: Box, path: string): void {
    for (const dir of box.readOnly) {
      if (path === dir || path.startsWith(`${dir}/`)) throw new SandboxError("permission_denied", `Permission denied: ${path}`);
    }
  }

  #makeDirs(box: Box, path: string): void {
    for (let dir = path; dir !== "/" && !box.dirs.has(dir); dir = parentOf(dir)) box.dirs.add(dir);
  }

  async find(caseId: string): Promise<string | undefined> {
    await this.#trip("list");
    for (const [id, box] of this.boxes) if (box.caseId === caseId) return id;
    return undefined;
  }

  async create(caseId: string): Promise<string> {
    await this.#trip("create");
    await sleep(this.options.bootMs);
    const id = `sbx_${this.boxes.size + 1}_${caseId}`;
    this.boxes.set(id, {
      caseId,
      state: "running",
      lastUsed: Date.now(),
      files: new Map(),
      dirs: new Set(["/", "/tmp", "/workspace"]),
      readOnly: new Set(),
    });
    return id;
  }

  async connect(id: string): Promise<void> {
    await this.#trip("connect");
    await this.#box(id);
  }

  async write(id: string, files: readonly SandboxFile[]): Promise<void> {
    await this.#trip("files.write");
    const box = await this.#box(id);
    for (const file of files) {
      this.#writable(box, file.path);
      this.#makeDirs(box, parentOf(file.path));
      box.files.set(file.path, { data: file.data, mtimeMs: Date.now() });
    }
  }

  async read(id: string, path: string): Promise<Uint8Array> {
    await this.#trip("files.read");
    const box = await this.#box(id);
    const file = box.files.get(path);
    if (file) return file.data;
    throw new SandboxError(box.dirs.has(path) ? "is_directory" : "not_found", `Cannot read ${path}`);
  }

  async stat(id: string, path: string): Promise<FileInfo> {
    await this.#trip("files.getInfo");
    return this.#info(await this.#box(id), path);
  }

  async list(id: string, path: string): Promise<FileInfo[]> {
    await this.#trip("files.list");
    const box = await this.#box(id);
    if (!box.dirs.has(path)) throw new SandboxError("not_found", `No such directory: ${path}`);
    const children = [...box.dirs, ...box.files.keys()].filter((child) => child !== path && parentOf(child) === path);
    return children.sort().map((child) => this.#info(box, child));
  }

  async makeDir(id: string, path: string): Promise<void> {
    await this.#trip("files.makeDir");
    const box = await this.#box(id);
    this.#writable(box, path);
    this.#makeDirs(box, path);
  }

  async remove(id: string, path: string): Promise<void> {
    await this.#trip("files.remove");
    const box = await this.#box(id);
    this.#writable(box, path);
    if (!box.files.delete(path) && !box.dirs.delete(path)) throw new SandboxError("not_found", `No such file: ${path}`);
  }

  async rename(id: string, from: string, to: string): Promise<void> {
    await this.#trip("files.rename");
    const box = await this.#box(id);
    this.#writable(box, from);
    this.#writable(box, to);
    const file = box.files.get(from);
    if (!file) throw new SandboxError("not_found", `No such file: ${from}`);
    box.files.delete(from);
    this.#makeDirs(box, parentOf(to));
    box.files.set(to, file);
  }

  async run(id: string, command: string, options: RunOptions): Promise<number> {
    await this.#trip("commands.run");
    const box = await this.#box(id);
    const [name, ...args] = command.trim().split(/\s+/);
    const path = (arg: string) => (arg.startsWith("/") ? arg : `${options.cwd ?? "/workspace"}/${arg}`.replaceAll("//", "/"));
    switch (name) {
      case "true":
        return 0;
      case "false":
        return 1;
      case "echo":
        options.onStdout(`${args.join(" ")}\n`);
        return 0;
      case "sleep":
        await sleep(Number(args[0]) * 1000);
        return 0;
      case "chmod":
        box.readOnly.add(path(args.at(-1)!));
        return 0;
      case "ls": {
        const dir = path(args[0] ?? ".").replace(/\/$/, "");
        if (!box.dirs.has(dir)) {
          options.onStderr(`ls: cannot access '${dir}': No such file or directory\n`);
          return 2;
        }
        const names = [...box.dirs, ...box.files.keys()].filter((child) => child !== dir && parentOf(child) === dir);
        options.onStdout(names.map(nameOf).sort().join("\n") + "\n");
        return 0;
      }
      case "cat":
        for (const arg of args) {
          const file = box.files.get(path(arg));
          if (!file) {
            options.onStderr(`cat: ${arg}: No such file or directory\n`);
            return 1;
          }
          options.onStdout(decoder.decode(file.data));
        }
        return 0;
      case "wc": {
        const file = box.files.get(path(args.at(-1)!));
        if (!file) return 1;
        options.onStdout(`${file.data.length} ${args.at(-1)}\n`);
        return 0;
      }
      case "touch":
        try {
          this.#writable(box, path(args[0]!));
        } catch (error) {
          options.onStderr(`touch: ${(error as Error).message}\n`);
          return 1;
        }
        box.files.set(path(args[0]!), { data: encoder.encode(""), mtimeMs: Date.now() });
        return 0;
      default:
        options.onStderr(`mock-e2b: ${name}: command not found\n`);
        return 127;
    }
  }
}
