// Writes files as the runtime's tar stream (src/case-files.ts tarStream) to
// stdout, for files.sh. Usage: node tar.mjs <name> <path> [<name> <path> ...]
import { readFileSync } from "node:fs";

import { tarStream } from "../../src/case-files.ts";

const args = process.argv.slice(2);
const files = [];
const bytes = [];
for (let i = 0; i < args.length; i += 2) {
  bytes.push(readFileSync(args[i + 1]));
  files.push({ name: args[i], size: bytes.at(-1).length });
}
for await (const chunk of tarStream(files, new Blob(bytes).stream()))
  process.stdout.write(chunk);
