// Computer mode's tools (PRE-211): Computer's read, ls, find, grep, write,
// edit, delete and exec over the case's workspace, as pi-durable tools.
// Each call is captured like a sandbox tool's, an image by its type only,
// since the model request beside it holds its bytes.

import type { Workspace } from "@cloudflare/computer";
import {
  createPiTools,
  type CreatePiToolsOptions,
} from "@cloudflare/computer/tools/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";

import { WORKSPACE_DIR } from "./case-files.ts";

// Workspace's optional assets are typed without undefined, which this
// repository's exactOptionalPropertyTypes refuses.
const piTools = (workspace: Workspace) =>
  createPiTools({
    workspace: workspace as CreatePiToolsOptions["workspace"],
    root: WORKSPACE_DIR,
  });

// Running one of these again after a crash ends where the first run would
// have; edit applies its replacements to whatever the file holds by then.
const REPLAY_SAFE = new Set(["read", "ls", "find", "grep", "write", "delete"]);

// The workspace is asked for on each call, so a call after files were added
// sees them.
export const fileTools = (
  workspace: () => Workspace,
  record: (
    kind: "tool.call" | "tool.result",
    data: Record<string, unknown>,
  ) => void,
) =>
  piTools(workspace()).tools.map((tool) =>
    defineTool({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      replay: REPLAY_SAFE.has(tool.name) ? "safe" : "unsafe",
      execute: async (input: Record<string, unknown>, api) => {
        const callId = String(api.taskId);
        record("tool.call", { callId, name: tool.name, input });
        const started = Date.now();
        // The case's files are copied in before the first call; a failed
        // copy fails this call.
        const result = await (async () => {
          const current = workspace();
          await current.ready();
          return piTools(current).execute({
            id: callId,
            name: tool.name,
            arguments: input,
          });
        })().catch((error: unknown) => ({
          content: [
            {
              type: "text" as const,
              text: `${tool.name} failed: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        }));
        record("tool.result", {
          callId,
          name: tool.name,
          ms: Date.now() - started,
          output: result.content
            .map((part) =>
              part.type === "text" ? part.text : `[image: ${part.mimeType}]`,
            )
            .join("\n"),
          isError: result.isError,
        });
        return { output: result.content, isError: result.isError };
      },
    }),
  );
