import type { Context } from "@earendil-works/chord/context";
import {
  type BinaryReader,
  type DirReader,
  err,
  ExecutionError,
  type ExecutionEnv,
  FileError,
  type FileErrorCode,
  type FileInfo,
  type FileWatcher,
  LineScanner,
  ok,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLine,
  type TextLineReader,
} from "@earendil-works/pi-durable/env";

export type SandboxFile = { readonly path: string; readonly data: Uint8Array };

export type RunOptions = {
  readonly cwd?: string;
  readonly envs?: Record<string, string>;
  readonly timeoutMs?: number;
  readonly onStdout: (text: string) => void;
  readonly onStderr: (text: string) => void;
};

/**
 * The E2B calls a case makes. Each method is one round trip of the e2b SDK
 * (named beside it); src/mock-e2b.ts implements them with configurable latency.
 */
export interface SandboxApi {
  /** Sandbox.list({ query: { metadata: { caseId } } }) */
  find(caseId: string): Promise<string | undefined>;
  /** Sandbox.create(template, { metadata: { caseId }, lifecycle: { onTimeout: "pause", autoResume: true } }) */
  create(caseId: string): Promise<string>;
  /** Sandbox.connect(id), which resumes a paused sandbox */
  connect(id: string): Promise<void>;
  /** sandbox.files.write(entries) */
  write(id: string, files: readonly SandboxFile[]): Promise<void>;
  /** sandbox.files.read(path, { format: "bytes" }) */
  read(id: string, path: string): Promise<Uint8Array>;
  /** sandbox.files.getInfo(path) */
  stat(id: string, path: string): Promise<FileInfo>;
  /** sandbox.files.list(path) */
  list(id: string, path: string): Promise<FileInfo[]>;
  /** sandbox.files.makeDir(path) */
  makeDir(id: string, path: string): Promise<void>;
  /** sandbox.files.remove(path) */
  remove(id: string, path: string): Promise<void>;
  /** sandbox.files.rename(from, to) */
  rename(id: string, from: string, to: string): Promise<void>;
  /** sandbox.commands.run(command, options): the exit code */
  run(id: string, command: string, options: RunOptions): Promise<number>;
}

export class SandboxError extends Error {
  constructor(
    readonly code: FileErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export type CaseSandboxOptions = {
  readonly api: SandboxApi;
  readonly caseId: string;
  readonly known: string | null;
  readonly files: () => readonly SandboxFile[];
  readonly remember: (id: string) => Promise<void>;
};

export const FILES_DIR = "/workspace/files";

const decoder = new TextDecoder();
const encoder = new TextEncoder();

const normalize = (path: string): string => {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return (path.startsWith("/") ? "/" : "") + parts.join("/");
};

const fileError = (error: unknown, path: string): FileError =>
  error instanceof SandboxError
    ? new FileError(error.code, error.message, path)
    : new FileError("unknown", error instanceof Error ? error.message : String(error), path);

const quote = (arg: string) => (/^[\w./=:-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", "'\\''")}'`);

const splitLines = (text: string): TextLine[] => {
  const parts = text.split("\n");
  const last = parts.pop()!;
  const lines = parts.map((line) => ({ text: line, terminated: true }));
  if (last !== "") lines.push({ text: last, terminated: false });
  return lines;
};

/**
 * Pi's execution environment for one case, in its E2B sandbox. Nothing touches
 * E2B until a tool first needs the sandbox; then it creates the sandbox once
 * (uploading the case's files read-only) or connects to the one it remembered.
 */
export class CaseSandbox implements ExecutionEnv {
  readonly id: string;
  cwd = "/workspace";
  #known: string | null;
  #ready: Promise<string> | undefined;

  constructor(readonly options: CaseSandboxOptions) {
    this.id = `e2b:${options.caseId}`;
    this.#known = options.known;
  }

  sandbox(): Promise<string> {
    this.#ready ??= this.#open().catch((error: unknown) => {
      this.#ready = undefined;
      throw error;
    });
    return this.#ready;
  }

  async #open(): Promise<string> {
    const { api, caseId } = this.options;
    const known = this.#known ?? (await api.find(caseId));
    if (known !== undefined) {
      try {
        await api.connect(known);
        this.#known = known;
        return known;
      } catch (error) {
        if (!(error instanceof SandboxError && error.code === "not_found")) throw error;
      }
    }
    const id = await api.create(caseId);
    await api.write(
      id,
      this.options.files().map((file) => ({ path: `${FILES_DIR}/${file.path}`, data: file.data })),
    );
    await api.run(id, `chmod -R a-w ${FILES_DIR}`, { onStdout() {}, onStderr() {} });
    await this.options.remember(id);
    this.#known = id;
    return id;
  }

  #absolute(path: string): string {
    return normalize(path.startsWith("/") ? path : `${this.cwd}/${path}`);
  }

  async #fs<T>(path: string, op: (id: string, path: string) => Promise<T>): Promise<Result<T, FileError>> {
    const absolute = this.#absolute(path);
    try {
      return ok(await op(await this.sandbox(), absolute));
    } catch (error) {
      return err(fileError(error, absolute));
    }
  }

  async absolutePath(path: string): Promise<Result<string, FileError>> {
    return ok(this.#absolute(path));
  }

  async joinPath(parts: string[]): Promise<Result<string, FileError>> {
    return ok(normalize(parts.join("/")));
  }

  canonicalPath(path: string): Promise<Result<string, FileError>> {
    return this.#fs(path, async (id, absolute) => (await this.options.api.stat(id, absolute)).path);
  }

  readTextFile(path: string): Promise<Result<string, FileError>> {
    return this.#fs(path, async (id, absolute) => decoder.decode(await this.options.api.read(id, absolute)));
  }

  openTextLineReader(path: string): Promise<Result<TextLineReader, FileError>> {
    return this.#fs(path, async (id, absolute) => {
      const lines = splitLines(decoder.decode(await this.options.api.read(id, absolute)));
      let next = 0;
      return {
        readLine: async () => ok(lines[next++]),
        close: async () => {},
      };
    });
  }

  readTextLines(path: string, options: { maxLines?: number } | undefined): Promise<Result<string[], FileError>> {
    return this.#fs(path, async (id, absolute) =>
      splitLines(decoder.decode(await this.options.api.read(id, absolute)))
        .slice(0, options?.maxLines)
        .map((line) => line.text),
    );
  }

  readBinaryFile(path: string): Promise<Result<Uint8Array, FileError>> {
    return this.#fs(path, (id, absolute) => this.options.api.read(id, absolute));
  }

  openBinaryReader(path: string): Promise<Result<BinaryReader, FileError>> {
    return this.#fs(path, async (id, absolute) => {
      const [bytes, info] = await Promise.all([this.options.api.read(id, absolute), this.options.api.stat(id, absolute)]);
      return {
        info: async () => ok(info),
        read: async (offset: number, length: number) => ok(bytes.subarray(offset, offset + length)),
        scanLines: async ({ startLine, endLine }: { startLine: number; endLine?: number }) => {
          const scanner = new LineScanner(startLine, endLine);
          scanner.push(bytes);
          return ok(scanner.finish());
        },
        close: async () => {},
      };
    });
  }

  writeFile(path: string, content: string | Uint8Array): Promise<Result<void, FileError>> {
    const data = typeof content === "string" ? encoder.encode(content) : content;
    return this.#fs(path, (id, absolute) => this.options.api.write(id, [{ path: absolute, data }]));
  }

  appendFile(path: string, content: string | Uint8Array): Promise<Result<void, FileError>> {
    const data = typeof content === "string" ? encoder.encode(content) : content;
    return this.#fs(path, async (id, absolute) => {
      const before = await this.options.api.read(id, absolute).catch((error: unknown) => {
        if (error instanceof SandboxError && error.code === "not_found") return new Uint8Array();
        throw error;
      });
      const joined = new Uint8Array(before.length + data.length);
      joined.set(before);
      joined.set(data, before.length);
      await this.options.api.write(id, [{ path: absolute, data: joined }]);
    });
  }

  truncateFile(path: string, size: number): Promise<Result<void, FileError>> {
    return this.#fs(path, async (id, absolute) => {
      const before = await this.options.api.read(id, absolute);
      const after = new Uint8Array(size);
      after.set(before.subarray(0, size));
      await this.options.api.write(id, [{ path: absolute, data: after }]);
    });
  }

  async flushFile(): Promise<Result<void, FileError>> {
    return ok(undefined);
  }

  async flushDir(): Promise<Result<void, FileError>> {
    return ok(undefined);
  }

  renameFile(sourcePath: string, destinationPath: string): Promise<Result<void, FileError>> {
    return this.#fs(sourcePath, (id, absolute) =>
      this.options.api.rename(id, absolute, this.#absolute(destinationPath)),
    );
  }

  fileInfo(path: string): Promise<Result<FileInfo, FileError>> {
    return this.#fs(path, (id, absolute) => this.options.api.stat(id, absolute));
  }

  listDir(path: string): Promise<Result<FileInfo[], FileError>> {
    return this.#fs(path, (id, absolute) => this.options.api.list(id, absolute));
  }

  openDirReader(path: string): Promise<Result<DirReader, FileError>> {
    return this.#fs(path, async (id, absolute) => {
      const entries = await this.options.api.list(id, absolute);
      let next = 0;
      return {
        next: async (maxEntries: number) => {
          const page = entries.slice(next, next + maxEntries);
          next += page.length;
          return ok({ entries: page, done: next >= entries.length });
        },
        close: async () => {},
      };
    });
  }

  async watch(): Promise<Result<FileWatcher, FileError>> {
    return err(new FileError("not_supported", "Sandboxes are not watched"));
  }

  async exists(path: string): Promise<Result<boolean, FileError>> {
    const info = await this.fileInfo(path);
    if (info.ok) return ok(true);
    return info.error.code === "not_found" ? ok(false) : err(info.error);
  }

  createDir(path: string): Promise<Result<void, FileError>> {
    return this.#fs(path, (id, absolute) => this.options.api.makeDir(id, absolute));
  }

  remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined): Promise<Result<void, FileError>> {
    return this.#fs(path, (id, absolute) =>
      this.options.api.remove(id, absolute).catch((error: unknown) => {
        if (options?.force && error instanceof SandboxError && error.code === "not_found") return;
        throw error;
      }),
    );
  }

  createTempDir(prefix: string | undefined): Promise<Result<string, FileError>> {
    const path = `/tmp/${prefix ?? "pi-"}${crypto.randomUUID()}`;
    return this.#fs(path, async (id, absolute) => {
      await this.options.api.makeDir(id, absolute);
      return absolute;
    });
  }

  createTempFile(options: { prefix?: string; suffix?: string } | undefined): Promise<Result<string, FileError>> {
    const path = `/tmp/${options?.prefix ?? "pi-"}${crypto.randomUUID()}${options?.suffix ?? ""}`;
    return this.#fs(path, async (id, absolute) => {
      await this.options.api.write(id, [{ path: absolute, data: new Uint8Array() }]);
      return absolute;
    });
  }

  async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ): Promise<Result<ShellExecResult, ExecutionError>> {
    const text = typeof command === "string" ? command : command.map(quote).join(" ");
    try {
      const id = await this.sandbox();
      const exitCode = await this.options.api.run(id, text, {
        cwd: options?.cwd ?? this.cwd,
        ...(options?.env === undefined ? {} : { envs: options.env }),
        ...(options?.timeout === undefined ? {} : { timeoutMs: options.timeout * 1000 }),
        onStdout: (chunk) => options?.onOutput?.(chunk, context, { stream: "stdout" }),
        onStderr: (chunk) => options?.onOutput?.(chunk, context, { stream: "stderr" }),
      });
      return ok({ exitCode });
    } catch (error) {
      return err(new ExecutionError("unknown", error instanceof Error ? error.message : String(error)));
    }
  }

  async cleanup(): Promise<void> {}
}
