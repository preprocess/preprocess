// A case's uploaded files for its agent (PRE-211). A sandbox gets read-only
// copies at /workspace/files/<name> on its first command, again after each
// wake, and when files are added, and small text files go straight into the prompt. The bytes come from
// the API, which reads them in the organization's scope and only for the case
// they belong to, so no agent reaches another case's files.

import type { CaseFile } from "./env.ts";

export const FILES_DIR = "/workspace/files";

// Text files up to this size go into the prompt whole.
export const INLINE_BYTES = 16_000;

const TEXT =
  /^text\/|^application\/(json|xml|yaml|x-yaml|toml|csv|sql|x-ndjson|javascript|x-sh)\b|\+(json|xml)\b/i;

export const inlined = (file: CaseFile) =>
  file.size !== undefined &&
  file.size <= INLINE_BYTES &&
  TEXT.test(file.contentType);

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

const padding = (size: number) => new Uint8Array((512 - (size % 512)) % 512);

// The files as one tar stream for copy.sh: a pax path record names each file
// (one path segment, as filePaths makes it),
// so long and non-ASCII names survive, and every file is read-only (0444).
// A body that is not the size it was announced as fails the stream.
export const tarStream = (
  files: AsyncIterable<{
    name: string;
    size: number;
    body: ReadableStream<Uint8Array>;
  }>,
) => {
  const blocks = (async function* () {
    for await (const file of files) {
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
      let sent = 0;
      for await (const chunk of file.body) {
        sent += chunk.byteLength;
        yield chunk;
      }
      if (sent !== file.size)
        throw new Error(`${file.name} was ${sent} bytes, not ${file.size}`);
      yield padding(file.size);
    }
    yield new Uint8Array(1024);
  })();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await blocks.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await blocks.return(undefined);
    },
  });
};
