// A case's uploaded files for its agent (PRE-211). A sandbox gets read-only
// copies at /workspace/files/<name> on its first command and again after each
// wake, and small text files go straight into the prompt. The bytes come from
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
