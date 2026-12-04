import { mkdirSync, writeFileSync } from "node:fs";
import { document } from "./worker.ts";

mkdirSync(new URL("./out", import.meta.url), { recursive: true });
writeFileSync(new URL("./out/openapi.json", import.meta.url), JSON.stringify(document(), null, 2) + "\n");
console.log("wrote hono/out/openapi.json");
