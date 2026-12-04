// Browser bundle of each SDK with its three calls (make + demo), minified.

import { mkdirSync, writeFileSync } from "node:fs";
import { bundle } from "./bundle.ts";

mkdirSync("dist/client", { recursive: true });
for (const name of ["orpc", "heyapi", "ofetch", "effect"]) {
  const entry = `dist/client/${name}.entry.ts`;
  writeFileSync(entry, `import { make, demo } from "../../client/${name}.ts";\nexport const run = () => demo(make("https://api.preprocess.com/v1", "pp_x") as never);\n`);
  const size = await bundle(entry, `dist/client/${name}.js`, "browser");
  console.log(`${name.padEnd(8)} client  ${(size.bytes / 1024).toFixed(1)} KiB min, ${(size.gzip / 1024).toFixed(1)} KiB gzip`);
}
