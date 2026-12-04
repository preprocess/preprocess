/**
 * A fake deployed agent: the code a customer deploys, as the module source
 * the runtime loads into a Dynamic Worker. It serves GET /manifest (its tools,
 * known only at run time) and POST /tools/<name>, like apps/runtime's
 * dispatch.ts expects from real deployments.
 */
const codeA = `
const manifest = {
  instructions: "You reconcile invoices. Look the invoice up, convert its total to USD, and write the answer to /workspace/answer.json.",
  maxTurns: 100,
  tools: [
    {
      name: "lookup_invoice",
      description: "Look up an invoice by its number.",
      inputSchema: {
        type: "object",
        properties: { number: { type: "string", description: "Invoice number, e.g. INV-7" } },
        required: ["number"],
        additionalProperties: false,
      },
      sideEffects: false,
    },
    {
      name: "convert_currency",
      description: "Convert an amount between currencies.",
      inputSchema: {
        type: "object",
        properties: {
          amount: { type: "number" },
          from: { type: "string" },
          to: { type: "string" },
        },
        required: ["amount", "from", "to"],
        additionalProperties: false,
      },
      sideEffects: false,
    },
  ],
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/manifest") return Response.json(manifest);
    const name = url.pathname.replace("/tools/", "");
    const input = await request.json();
    if (name === "lookup_invoice") {
      if (input.number.startsWith("SLOW")) await new Promise((resolve) => setTimeout(resolve, 4000));
      return Response.json({ text: JSON.stringify({ number: input.number, total: 1200, currency: "EUR" }) });
    }
    if (name === "convert_currency")
      return Response.json({ text: JSON.stringify({ amount: Math.round(input.amount * 1.08 * 100) / 100, currency: input.to }) });
    return Response.json({ text: "no such tool: " + name, isError: true }, { status: 404 });
  },
};
`;

/**
 * A second deployment with a different tool set: lookup_invoice, and tax_rate
 * in place of convert_currency. Two cases of the same Durable Object class
 * then run with different tools.
 */
const codeB = codeA
  .replace('name: "convert_currency"', 'name: "tax_rate"')
  .replace('"Convert an amount between currencies."', '"The VAT rate of a country."')
  .replace('if (name === "convert_currency")', 'if (name === "tax_rate")');

export const deploymentCode = (variant: string | undefined) => (variant === "b" ? codeB : codeA);
