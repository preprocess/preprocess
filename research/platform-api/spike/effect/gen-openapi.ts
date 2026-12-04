import { mkdirSync, writeFileSync } from "node:fs";
import { OpenApi } from "effect/http-api";
import { Api } from "./contract.ts";

mkdirSync(new URL("./out", import.meta.url), { recursive: true });
writeFileSync(new URL("./out/openapi.json", import.meta.url), JSON.stringify(OpenApi.fromApi(Api), null, 2) + "\n");
console.log("wrote effect/out/openapi.json");
