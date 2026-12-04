import { OpenAPIGenerator } from "@orpc/openapi";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { z } from "zod";
import * as c from "./contract.ts";

const Error = z.object({ error: z.object({ code: z.string(), message: z.string() }) });

export const document = async () => {
  const generator = new OpenAPIGenerator({ schemaConverters: [new ZodToJsonSchemaConverter()] });
  const converter = new ZodToJsonSchemaConverter();
  const webhooks: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(c.webhooks)) {
    const [, json] = await converter.convert(schema, { strategy: "output" });
    webhooks[name] = {
      post: {
        operationId: `webhook_${name.replace(".", "_")}`,
        summary: `Sent when ${name}`,
        requestBody: { content: { "application/json": { schema: json } } },
        responses: { 200: { description: "Acknowledge with any 2xx" } },
      },
    };
  }
  return generator.generate(c.contract, {
    info: { title: "Preprocess API (sample)", version: "1" },
    servers: [{ url: "/v1" }],
    commonSchemas: {
      CaseStatus: { schema: c.CaseStatus },
      CaseSummary: { schema: c.CaseSummary },
      Case: { schema: c.Case },
      Answer: { schema: c.Answer },
      Approval: { schema: c.Approval },
      Accepted: { schema: c.Accepted },
      EvalRun: { schema: c.EvalRun },
      CreateCase: { strategy: "input", schema: c.CreateCase },
      EditAnswers: { strategy: "input", schema: c.EditAnswers },
      Error: { schema: Error },
    },
    customErrorResponseBodySchema: () => ({
      type: "object",
      required: ["error"],
      properties: { error: { type: "object", required: ["code", "message"], properties: { code: { type: "string" }, message: { type: "string" } } } },
    }),
    webhooks: webhooks as never,
  });
};
