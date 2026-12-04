// Each line must fail to typecheck: `tsc` fails on an unused @ts-expect-error,
// so a clean `tsc -p .` proves every SDK rejects every mistake below.

import * as orpc from "./orpc.ts";
import * as heyapi from "./heyapi.ts";
import * as ofetch from "./ofetch.ts";
import * as effect from "./effect.ts";
import { createCase, listCases } from "./heyapi-gen/sdk.gen.ts";

export async function checks() {
  const o = orpc.make("", "");
  // @ts-expect-error status outside the enum
  await o.cases.list({ params: { org: "o" }, query: { status: "done" } });
  // @ts-expect-error agent is required
  await o.cases.create({ params: { org: "o" }, body: {} });
  // @ts-expect-error no such response field
  (await o.cases.get({ params: { org: "o", id: "c" } })).answer;
  // @ts-expect-error approveApproval has no body field "approved"
  await o.cases.approve({ params: { org: "o", id: "c", approval: "a" }, body: { approved: true } });

  const h = heyapi.make("", "");
  // @ts-expect-error status outside the enum
  await listCases({ client: h, path: { org: "o" }, query: { status: "done" } });
  // @ts-expect-error agent is required
  await createCase({ client: h, path: { org: "o" }, body: {} });
  const l = await listCases({ client: h, path: { org: "o" }, throwOnError: true });
  // @ts-expect-error no such response field
  l.data.item;

  const f = ofetch.make("", "");
  // @ts-expect-error status outside the enum
  await f.GET("/orgs/{org}/cases", { params: { path: { org: "o" }, query: { status: "done" } } });
  // @ts-expect-error agent is required
  await f.POST("/orgs/{org}/cases", { params: { path: { org: "o" } }, body: {} });
  // @ts-expect-error no such path
  await f.GET("/orgs/{org}/case", { params: { path: { org: "o" } } });

  const e = effect.make("", "");
  // @ts-expect-error status outside the enum
  await e.listCases("o", { status: "done" });
  // @ts-expect-error no such response field
  (await e.getCase("o", "c")).answer;
}
