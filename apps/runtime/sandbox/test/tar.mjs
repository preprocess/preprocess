// Writes files as the runtime's tar stream (src/case-files.ts tarStream) to
// stdout, for files.sh. Usage: node tar.mjs <name> <path> [<name> <path> ...]
import { readFileSync } from "node:fs";

import { tarStream } from "../../src/case-files.ts";

const args = process.argv.slice(2);
async function* files() {
  for (let i = 0; i < args.length; i += 2) {
    const bytes = readFileSync(args[i + 1]);
    yield {
      name: args[i],
      size: bytes.length,
      body: new Blob([bytes]).stream(),
    };
  }
}
for await (const chunk of tarStream(files())) process.stdout.write(chunk);
