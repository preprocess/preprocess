// Computer mode (PRE-211): an agent without a sandbox works on its case's
// files in a workspace in the case's own object. The case's files are there
// read-only, asked for only by this case's ids, and a file added later
// appears; the file tools are captured like any other tool.

import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { Workspace } from "@cloudflare/computer";
import { describe, expect, it } from "vitest";

import { caseFilesMount } from "../src/case-files.ts";
import type { CaseView } from "../src/case-runtime.ts";
import type { CaseFile, CaseKey, StartCase } from "../src/env.ts";
import { deploy } from "./deploy.ts";
// Bundled by vitest.config.ts, as the deploy command uploads it.
import sampleAgent from "./dist/sample-agent.js?raw";

const runtime = (exports as unknown as { default: unknown }).default as {
  startCase(start: StartCase): Promise<CaseView>;
  getCase(c: CaseKey): Promise<CaseView>;
};
const platform = env.PLATFORM as unknown as {
  caseFileReads(): Promise<
    { organizationId: string; caseId: string; fileIds: string[] }[]
  >;
};

const file = (id: string, name: string): CaseFile => ({
  id,
  name,
  contentType: "text/plain",
  size: `contents of ${id}`.length,
});

const settle = async (key: CaseKey) => {
  for (let i = 0; i < 100; i++) {
    const view = await runtime.getCase(key);
    if (view.status !== "running") return view;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("case did not settle");
};

describe("Computer mode file tools", () => {
  it("reads the case's files, refuses writes to them and keeps its own", async () => {
    const key = {
      organizationId: "org_cmp",
      agentId: "agt_cmp",
      caseId: "case_notes",
    };
    const { bundleHash } = await deploy(
      { ...key, deploymentId: "dep_1" },
      sampleAgent,
    );
    await runtime.startCase({
      ...key,
      deploymentId: "dep_1",
      bundleHash,
      network: { allow: [], block: [] },
      input: {
        text: "Summarise the case notes.",
        files: [file("fil_notes", "notes.txt"), file("fil_more", "more.txt")],
      },
    });
    const view = await settle(key);
    expect(view.status).toBe("completed");

    const results = view.capture
      .filter((e) => e.kind === "tool.result")
      .map((e) => e.data as { name: string; output: string; isError: boolean });
    expect(results.map((r) => [r.name, r.isError])).toEqual([
      ["ls", false],
      ["read", false],
      ["write", true],
      ["write", false],
      ["read", false],
    ]);
    expect(results[0]!.output).toContain("notes.txt");
    expect(results[0]!.output).toContain("more.txt");
    expect(results[1]!.output).toContain("contents of fil_notes");
    expect(results[2]!.output).toMatch(/EROFS|read-only/i);
    expect(results[4]!.output).toContain("Two notes, both short.");
    expect(
      view.capture
        .filter((e) => e.kind === "tool.call")
        .map((e) => e.data.name),
    ).toEqual(["ls", "read", "write", "write", "read"]);

    // Storage counts what the case wrote to its workspace; its own files
    // count as documents, not here.
    const status = view.capture
      .filter((e) => e.kind === "case.event" && e.data.type === "status")
      .at(-1);
    expect(status!.data.workspaceBytes).toBe("Two notes, both short.".length);

    // The prompt gave the files' paths in the workspace.
    expect(JSON.stringify(view.capture)).toContain(
      "- notes.txt (text/plain) at /workspace/files/notes.txt",
    );
    // The files were asked for once, by this case and its own ids.
    expect(
      (await platform.caseFileReads()).filter((r) => r.caseId === key.caseId),
    ).toEqual(
      [{ ...key, fileIds: ["fil_notes", "fil_more"] }].map(
        ({ agentId: _, ...r }) => r,
      ),
    );
  });

  it("runs a script on the case's files that calls the agent's tool, without network", async () => {
    const key = {
      organizationId: "org_cmp",
      agentId: "agt_cmp",
      caseId: "case_script",
    };
    const { bundleHash } = await deploy(
      { ...key, deploymentId: "dep_1" },
      sampleAgent,
    );
    await runtime.startCase({
      ...key,
      deploymentId: "dep_1",
      bundleHash,
      network: { allow: [], block: [] },
      input: {
        text: "Check the notes with a script.",
        files: [file("fil_notes", "notes.txt")],
      },
    });
    const view = await settle(key);
    expect(view.status).toBe("completed");

    const events = view.capture.filter(
      (e) => e.kind === "tool.call" || e.kind === "tool.result",
    );
    expect(events.map((e) => [e.kind, e.data.name])).toEqual([
      ["tool.call", "exec"],
      ["tool.call", "lookup_stock"],
      ["tool.result", "lookup_stock"],
      ["tool.result", "exec"],
      ["tool.call", "exec"],
      ["tool.result", "exec"],
      ["tool.call", "read"],
      ["tool.result", "read"],
    ]);
    const results = events
      .filter((e) => e.kind === "tool.result")
      .map((e) => e.data as { output: unknown; isError: boolean });
    expect(results[0]).toMatchObject({
      output: { sku: "A-1", stock: 12 },
      isError: false,
    });
    expect(results[1]!.output).toContain('"exitCode":0');
    expect(results[1]!.output).toContain("contents of fil_notes");
    expect(results[2]!.output).toContain(
      "not permitted to access the internet",
    );
    expect(results[3]!.output).toContain("contents of fil_notes");
    expect(results[3]!.output).toContain('"stock":12');
  });

  it("copies a file added later into the read-only files", async () => {
    const stub = env.CASE_RUNTIME.getByName("org_cmp:agt_cmp:case_mount");
    await runInDurableObject(stub, async (_, state) => {
      const workspace = (files: CaseFile[]) =>
        new Workspace({
          storage: state.storage,
          mounts: {
            "/workspace/files": caseFilesMount(env.PLATFORM, {
              organizationId: "org_cmp",
              caseId: "case_mount",
              files,
            }),
          },
        });
      const first = workspace([file("fil_a", "a.txt")]);
      await first.ready();
      expect(await first.fs.readFile("/workspace/files/a.txt", "utf8")).toBe(
        "contents of fil_a",
      );
      await first.fs.writeFile("/workspace/mine.txt", "kept");
      const write = await first.fs
        .writeFile("/workspace/files/a.txt", "changed")
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(String((write as { code?: string })?.code ?? write)).toMatch(
        /EROFS/,
      );

      const second = workspace([
        file("fil_a", "a.txt"),
        file("fil_b", "a.txt"),
      ]);
      await second.ready();
      expect(
        (await second.fs.readdir("/workspace/files")).map((e) => e.name).sort(),
      ).toEqual(["a-2.txt", "a.txt"]);
      expect(await second.fs.readFile("/workspace/files/a-2.txt", "utf8")).toBe(
        "contents of fil_b",
      );
      expect(await second.fs.readFile("/workspace/mine.txt", "utf8")).toBe(
        "kept",
      );
    });
    expect(
      (await platform.caseFileReads())
        .filter((r) => r.caseId === "case_mount")
        .map((r) => r.fileIds),
    ).toEqual([["fil_a"], ["fil_a", "fil_b"]]);
  });
});
