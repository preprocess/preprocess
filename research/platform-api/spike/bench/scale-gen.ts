// Writes scale/<stack>/: the sample's 10 operations copied N times (default
// 18, so 180 endpoints, near the API's 178 routes), each copy with its own
// schemas, handlers and route prefix, plus a typed client that touches every
// copy where the stack has one. Measured with bench/scale-check.ts.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const N = Number(process.argv[2] ?? 18);
const read = (p: string) => readFileSync(p, "utf8");
const range = Array.from({ length: N }, (_, i) => i + 1);
const tsconfig = (files: string[]) => JSON.stringify({ extends: "../../tsconfig.json", include: files, exclude: [] }, null, 2);

rmSync("scale", { recursive: true, force: true });

// Hono + zod-openapi: each copy is a sub-app mounted under its own prefix.
mkdirSync("scale/hono", { recursive: true });
const hono = read("hono/worker.ts").replaceAll("../shared/stub.ts", "../../shared/stub.ts");
for (const n of range) writeFileSync(`scale/hono/g${n}.ts`, hono);
writeFileSync("scale/hono/index.ts", [
  `import { OpenAPIHono } from "@hono/zod-openapi";`,
  ...range.map((n) => `import g${n} from "./g${n}.ts";`),
  `const app = new OpenAPIHono();`,
  ...range.map((n) => `app.route("/g${n}", g${n});`),
  `export default app;`,
].join("\n") + "\n");
writeFileSync("scale/hono/tsconfig.json", tsconfig(["*.ts"]));

// oRPC: N contract modules combined into one contract and one router, and a
// typed client over the combined contract.
mkdirSync("scale/orpc", { recursive: true });
const contract = read("orpc/contract.ts");
const worker = read("orpc/worker.ts");
const routerPart = worker.slice(0, worker.indexOf("const handler = new OpenAPIHandler"))
  .replace(`import { OpenAPIHandler } from "@orpc/openapi/fetch";\n`, "")
  .replace(`import { document } from "./openapi.ts";\n`, "")
  .replaceAll("../shared/stub.ts", "../../shared/stub.ts");
for (const n of range) {
  writeFileSync(`scale/orpc/contract${n}.ts`, contract);
  writeFileSync(`scale/orpc/router${n}.ts`, routerPart.replace(`from "./contract.ts"`, `from "./contract${n}.ts"`));
}
writeFileSync("scale/orpc/index.ts", [
  `import { OpenAPIHandler } from "@orpc/openapi/fetch";`,
  `import type { ContractRouterClient } from "@orpc/contract";`,
  ...range.map((n) => `import { contract as c${n} } from "./contract${n}.ts";\nimport { router as r${n} } from "./router${n}.ts";`),
  `export const contract = { ${range.map((n) => `g${n}: c${n}`).join(", ")} };`,
  `export const handler = new OpenAPIHandler({ ${range.map((n) => `g${n}: r${n}`).join(", ")} });`,
  `export async function useClient(c: ContractRouterClient<typeof contract>) {`,
  ...range.map((n) => `  (await c.g${n}.cases.get({ params: { org: "o", id: "c" } })).answers;\n  await c.g${n}.cases.create({ params: { org: "o" }, headers: {}, body: { agent: "a" } });`),
  `}`,
].join("\n") + "\n");
writeFileSync("scale/orpc/tsconfig.json", tsconfig(["*.ts"]));

// Effect: N copies of the three groups, renamed, in one HttpApi; handlers per
// copy; a typed HttpApiClient over the whole Api.
mkdirSync("scale/effect", { recursive: true });
const effectContract = read("effect/contract.ts");
const groupsOnly = effectContract.slice(0, effectContract.indexOf("export class Api"))
  .replace("const cases = HttpApiGroup", "export const cases = HttpApiGroup")
  .replace("const evals = HttpApiGroup", "export const evals = HttpApiGroup")
  .replace("const deployments = HttpApiGroup", "export const deployments = HttpApiGroup");
const effectWorker = read("effect/worker.ts");
const handlersOnly = effectWorker.slice(0, effectWorker.indexOf("// HttpApi answers"));
for (const n of range) {
  writeFileSync(`scale/effect/contract${n}.ts`, groupsOnly
    .replace(`HttpApiGroup.make("cases")`, `HttpApiGroup.make("cases${n}")`)
    .replace(`HttpApiGroup.make("evals")`, `HttpApiGroup.make("evals${n}")`)
    .replace(`HttpApiGroup.make("deployments")`, `HttpApiGroup.make("deployments${n}")`));
  writeFileSync(`scale/effect/handlers${n}.ts`, handlersOnly
    .replace(`import { Api, Forbidden } from "./contract.ts";`, `import { Forbidden } from "./contract${n}.ts";\nimport { Api } from "./api.ts";`)
    .replaceAll("../shared/stub.ts", "../../shared/stub.ts")
    .replace(`HttpApiBuilder.group(Api, "cases"`, `HttpApiBuilder.group(Api, "cases${n}"`)
    .replace(`HttpApiBuilder.group(Api, "evals"`, `HttpApiBuilder.group(Api, "evals${n}"`)
    .replace(`HttpApiBuilder.group(Api, "deployments"`, `HttpApiBuilder.group(Api, "deployments${n}"`)
    .replace("const CasesLive", "export const CasesLive").replace("const EvalsLive", "export const EvalsLive").replace("const DeploymentsLive", "export const DeploymentsLive"));
}
writeFileSync("scale/effect/api.ts", [
  `import { HttpApi } from "effect/http-api";`,
  ...range.map((n) => `import * as c${n} from "./contract${n}.ts";`),
  `export class Api extends HttpApi.make("preprocess")`,
  ...range.map((n) => `  .add(c${n}.cases).add(c${n}.evals).add(c${n}.deployments)`),
  `  .prefix("/v1") {}`,
].join("\n") + "\n");
writeFileSync("scale/effect/index.ts", [
  `import { Effect, Layer } from "effect";`,
  `import { HttpServer } from "effect/http";`,
  `import { HttpApiBuilder, HttpApiClient } from "effect/http-api";`,
  `import { Api } from "./api.ts";`,
  ...range.map((n) => `import * as h${n} from "./handlers${n}.ts";`),
  `export const ApiLive = HttpApiBuilder.layer(Api).pipe(`,
  `  Layer.provide([${range.map((n) => `h${n}.CasesLive, h${n}.EvalsLive, h${n}.DeploymentsLive`).join(", ")}]),`,
  `  Layer.provide(HttpServer.layerServices),`,
  `);`,
  `export const useClient = Effect.gen(function* () {`,
  `  const c = yield* HttpApiClient.make(Api);`,
  ...range.map((n) => `  (yield* c.cases${n}.getCase({ params: { org: "o", id: "c" } })).answers;\n  yield* c.cases${n}.createCase({ params: { org: "o" }, headers: {}, payload: { agent: "a", files: [] } });`),
  `});`,
].join("\n") + "\n");
writeFileSync("scale/effect/tsconfig.json", tsconfig(["*.ts"]));
console.log(`wrote scale/{hono,orpc,effect} with ${N * 10} endpoints each`);
