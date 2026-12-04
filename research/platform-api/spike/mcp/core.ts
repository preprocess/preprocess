// What every stack's MCP derivation produces: one tool per operation, with
// the contract's metadata deciding annotations, scope filtering and whether a
// tool exists at all. Shared so the stacks differ only in how they get here.

import type { Caller } from "../shared/stub.ts";

export type McpHint = { readOnly?: true; destructive?: true; idempotent?: true; longRunning?: string } | false;

export type ToolSource = {
  operationId: string;
  method: string;
  summary: string;
  description?: string | undefined;
  scope: string;
  actor?: "person" | undefined;
  mcp: McpHint;
  inputSchema: Record<string, unknown>;
};

export type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: false };
  _meta: { "preprocess/scope": string; "preprocess/operationId": string };
};

const snake = (s: string) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());

// The tool list for one operation set. Person-only operations and those marked
// mcp: false never become tools, whoever asks.
export const buildTools = (ops: ToolSource[]): Tool[] =>
  ops
    .filter((op) => op.mcp !== false && op.actor !== "person")
    .map((op) => {
      const hint = op.mcp || {};
      const readOnly = hint.readOnly === true || op.method.toUpperCase() === "GET";
      const description = [
        op.summary,
        op.description,
        hint.longRunning && `Returns at once with an id; poll ${snake(hint.longRunning)} until it settles.`,
      ].filter(Boolean).join(". ");
      return {
        name: snake(op.operationId),
        title: op.summary,
        description,
        inputSchema: op.inputSchema,
        annotations: {
          title: op.summary,
          readOnlyHint: readOnly,
          destructiveHint: !readOnly && hint.destructive === true,
          idempotentHint: readOnly || hint.idempotent === true,
          openWorldHint: false,
        },
        _meta: { "preprocess/scope": op.scope, "preprocess/operationId": op.operationId },
      };
    });

// tools/list for one caller: an API key sees only what its scopes allow.
// A person's token sees every tool (the API still checks agent access).
export const toolsFor = (tools: Tool[], caller: Caller) =>
  caller.type === "api_key"
    ? tools.filter((t) => caller.scopes.includes(t._meta["preprocess/scope"]))
    : tools;
