import type { Env } from "./case.ts";

export { CaseObject } from "./case.ts";

export default {
  fetch: () => new Response("platform runtime spike"),
} satisfies ExportedHandler<Env>;
