import * as AI from "@alchemy.run/ai";
import * as Effect from "effect/Effect";

/**
 * A MOCK of an E2B-backed AI.Sandboxes: the same three operations
 * (open, suspend, remove) over a key, with files in memory. It stands in
 * because this spike has no E2B key (no sign-up was allowed). The real Layer
 * is in e2b.ts; swapping is providing that Layer instead.
 *
 * The handle runs only the two shell scripts the workspace tools send.
 */
const boxes = new Map<string, { state: "running" | "paused"; files: Map<string, string> }>();

const handle = (key: string): AI.SandboxHandle => ({
  exec: (command) =>
    Effect.sync(() => {
      const box = boxes.get(key)!;
      const [, , script, path, data] = command as ReadonlyArray<string>;
      if (script === "write") {
        box.files.set(path!, atob(data!));
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (script === "read") {
        const text = box.files.get(path!);
        return text === undefined
          ? { exitCode: 1, stdout: "", stderr: `no such file: ${path}` }
          : { exitCode: 0, stdout: text, stderr: "" };
      }
      return { exitCode: 127, stdout: "", stderr: "mock sandbox: unsupported command" };
    }),
  start: () => Effect.die(new Error("mock sandbox: no background processes")) as never,
});

export const MockSandboxes: AI.Sandboxes["Service"] = {
  open: (key) =>
    Effect.sync(() => {
      const box = boxes.get(key);
      console.log(`MockSandboxes: open ${key} (${box === undefined ? "create" : box.state === "paused" ? "resume" : "running"})`);
      if (box === undefined) boxes.set(key, { state: "running", files: new Map() });
      else box.state = "running";
      return handle(key);
    }),
  suspend: (key) =>
    Effect.sync(() => {
      const box = boxes.get(key);
      if (box) box.state = "paused";
      console.log(`MockSandboxes: suspend ${key}`);
    }),
  remove: (key) => Effect.sync(() => void boxes.delete(key)),
};

/** The commands the workspace tools send. A real sandbox runs them as shell. */
export const writeCommand = (path: string, content: string) =>
  ["sh", "-c", "write", path, btoa(content)] as const;
export const readCommand = (path: string) => ["sh", "-c", "read", path] as const;
