import { mkdirSync, writeFileSync } from "node:fs";
import { document } from "./openapi.ts";

mkdirSync(new URL("./out", import.meta.url), { recursive: true });
writeFileSync(new URL("./out/openapi.json", import.meta.url), JSON.stringify(await document(), null, 2) + "\n");
console.log("wrote orpc/out/openapi.json");
