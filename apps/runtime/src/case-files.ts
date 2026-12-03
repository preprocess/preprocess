// A case's uploaded files for its agent (PRE-211). A sandbox gets read-only
// copies at /workspace/files/<name> on its first command, again after each
// wake, and when files are added; a Computer-mode workspace gets them at the
// same paths. The bytes come from the API, which reads them in the organization's scope and only for the case
// they belong to, so no agent reaches another case's files.

import type { EagerMount } from "@cloudflare/computer";

import type { CaseFile, Env } from "./env.ts";

export const WORKSPACE_DIR = "/workspace";
export const FILES_DIR = `${WORKSPACE_DIR}/files`;

// Each file's path in a sandbox: its name made safe for one path segment,
// numbered when two of the case's files share a name. Files only join the end
// of a case's list, so a file's path never changes.
export const filePaths = (files: CaseFile[]) => {
  const paths = new Map<string, string>();
  const taken = new Set<string>();
  for (const file of files) {
    const base =
      Array.from(file.name, (c) =>
        c < " " || c === "/" || c === "\\" ? "_" : c,
      )
        .join("")
        .trim()
        .replace(/^\.+$/, "") || "file";
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    const ext = dot > 0 ? base.slice(dot) : "";
    let name = base;
    for (let n = 2; taken.has(name); n++) name = `${stem}-${n}${ext}`;
    taken.add(name);
    paths.set(file.id, `${FILES_DIR}/${name}`);
  }
  return paths;
};

// A Computer-mode case's files (PRE-211): read-only at their filePaths in the
// case's workspace, copied in on the workspace's first use through the same
// case-scoped read as a sandbox's. The version is the case's file list, so a
// file added later copies the files in again.
export const caseFilesMount = (
  platform: Env["PLATFORM"],
  c: { organizationId: string; caseId: string; files: CaseFile[] },
): EagerMount => ({
  kind: "case-files",
  strategy: "eager",
  mode: "read-only",
  version: c.files.map((f) => f.id).join(","),
  async materialize(api) {
    if (c.files.length === 0) return;
    if (!platform) throw new Error("case files need the platform");
    const paths = filePaths(c.files);
    const found = await platform.caseFiles({
      organizationId: c.organizationId,
      caseId: c.caseId,
      fileIds: c.files.map((f) => f.id),
    });
    const reader = found.body.getReader();
    let held: Uint8Array = new Uint8Array(0);
    try {
      for (const file of found.files) {
        let left = file.size;
        await api.writeFile(
          paths.get(file.id)!,
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              if (left === 0) return controller.close();
              if (held.byteLength === 0) {
                const { value, done } = await reader.read();
                if (done)
                  throw new Error(`file ${file.id} ended ${left} bytes early`);
                held = value;
              }
              const chunk = held.subarray(0, left);
              held = held.subarray(chunk.byteLength);
              left -= chunk.byteLength;
              controller.enqueue(chunk);
            },
          }),
        );
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  },
});

const encoder = new TextEncoder();

const tarHeader = (type: "x" | "0", size: number) => {
  const block = new Uint8Array(512);
  const put = (offset: number, text: string) =>
    block.set(encoder.encode(text), offset);
  put(0, type === "x" ? "PaxHeader" : "file");
  put(100, "0000444\0");
  put(108, "0000000\0");
  put(116, "0000000\0");
  put(124, `${size.toString(8).padStart(11, "0")}\0`);
  put(136, "00000000000\0");
  block.fill(32, 148, 156);
  put(156, type);
  put(257, "ustar\0");
  put(263, "00");
  put(
    148,
    `${block
      .reduce((sum, byte) => sum + byte, 0)
      .toString(8)
      .padStart(6, "0")}\0 `,
  );
  return block;
};

// The stream hands copy.sh pieces of about this size, not each header, path
// record and padding on its own, since every write to the sandbox costs a trip.
const PIECE = 1 << 20;

const padding = (size: number) => new Uint8Array((512 - (size % 512)) % 512);

// The files as one tar stream for copy.sh, their bytes read from one body
// that holds them one after another: a pax path record names each file (one
// path segment, as filePaths makes it), so long and non-ASCII names survive,
// and every file is read-only (0444). A body that is not the files' sizes
// added up fails the stream.
export const tarStream = (
  files: { name: string; size: number }[],
  body: ReadableStream<Uint8Array>,
) => {
  const reader = body.getReader();
  let held: Uint8Array = new Uint8Array(0);
  const blocks = (async function* () {
    for (const file of files) {
      if (/^\.{0,2}$|\//.test(file.name))
        throw new Error(`${JSON.stringify(file.name)} is not a file name`);
      const field = encoder.encode(` path=${file.name}\n`).length;
      let length = field;
      while (length !== field + String(length).length)
        length = field + String(length).length;
      yield tarHeader("x", length);
      yield encoder.encode(`${length} path=${file.name}\n`);
      yield padding(length);
      yield tarHeader("0", file.size);
      for (let left = file.size; left > 0;) {
        if (held.byteLength === 0) {
          const { value, done } = await reader.read();
          if (done)
            throw new Error(
              `${file.name} was ${file.size - left} bytes, not ${file.size}`,
            );
          held = value;
        }
        const whole = held.byteLength <= left;
        const chunk = whole ? held : held.slice(0, left);
        held = whole ? new Uint8Array(0) : held.subarray(left);
        left -= chunk.byteLength;
        yield chunk;
      }
      yield padding(file.size);
    }
    if (held.byteLength > 0 || !(await reader.read()).done)
      throw new Error("the files' bytes ran past their sizes");
    yield new Uint8Array(1024);
  })();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const parts: Uint8Array[] = [];
        let size = 0;
        let done = false;
        while (size < PIECE && !done) {
          const next = await blocks.next();
          done = next.done === true;
          if (next.value) {
            parts.push(next.value);
            size += next.value.byteLength;
          }
        }
        if (parts.length === 1) controller.enqueue(parts[0]);
        else if (size > 0) {
          const piece = new Uint8Array(size);
          let at = 0;
          for (const part of parts) {
            piece.set(part, at);
            at += part.byteLength;
          }
          controller.enqueue(piece);
        }
        if (done) controller.close();
      } catch (error) {
        void reader.cancel(error).catch(() => {});
        throw error;
      }
    },
    async cancel(reason) {
      await blocks.return(undefined);
      await reader.cancel(reason);
    },
  });
};
