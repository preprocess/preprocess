import { agent, tool } from "@preprocess/sdk";
import { z } from "zod";

// An agent allowed one tool round per run, for the turn limit.
export default agent({
  instructions: "You check stock for Acme orders. Be brief.",
  model: "deepseek-v4.1-flash",
  maxTurns: 1,
  tools: {
    lookup_stock: tool({
      description: "Look up stock for a SKU in Acme's ERP",
      input: z.object({ sku: z.string() }),
      run: ({ sku }) => ({ sku, stock: 12 }),
    }),
    carrier_status: tool({
      description: "Fetch a carrier tracking page",
      input: z.object({ url: z.string() }),
      run: () => ({ status: "in transit" }),
    }),
  },
});
