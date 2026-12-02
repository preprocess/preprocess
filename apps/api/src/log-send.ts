import type { LogRecord } from "@preprocess/logs";

import type { Env } from "./env.ts";

// Queue messages are at most 100 per batch. This lives apart from logs.ts so
// a session read can ship its wide event without evaluating the log store.
export const sendLogs = async (env: Env, records: LogRecord[]) => {
  for (let i = 0; i < records.length; i += 100)
    await env.LOGS.sendBatch(
      records.slice(i, i + 100).map((body) => ({ body })),
    );
};
